import { useEffect, useRef } from 'react';
import { useAppStore } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { getCloudProvider } from '../services/cloud/cloudRegistry';
import { getCloudProviderLabel, getCloudRef } from '../services/cloud/cloudRef';
import { isCloudError } from '../services/cloud/cloudTypes';
import { areCloudETagsEqual } from '../services/cloud/cloudUtils';
import { saveRecentDocument } from '../services/recentDocumentsService';
import { saveCoordinator } from '../services/saveCoordinator';
import { hasPendingBridgeChanges, flushPendingEditorContent } from '../services/editorContentBridge';

const AUTOSAVE_IDLE_DELAY_MS = 3000; // 3 segundos de pausa após digitação em modo edição
const AUTOSAVE_HIGHLIGHT_DELAY_MS = 1500; // 1.5 segundo após grifo em modo leitura
const DRAFT_SYNC_DELAY_MS = 1200; // 1.2 segundo para confirmar rascunho salvo no cache
const AUTOSAVE_MAX_WAIT_MS = 30000; // 30 segundos de max-wait durante digitação contínua
const CLOUD_POLL_INTERVAL_MS = 10000; // Polling ativo a cada 10 segundos enquanto aberto na tela
const MAX_POLL_INTERVAL_MS = 60000; // Teto de backoff para polling em erros transitórios
const RETRY_BACKOFF_DELAYS = [5000, 15000, 60000]; // 5s -> 15s -> 60s

export type CloudFreshnessOutcome =
  | 'skipped'
  | 'aborted'
  | 'anchored'
  | 'unchanged'
  | 'updated'
  | 'conflict';

/**
 * Verifica se há uma versão mais recente do documento ativo na nuvem,
 * com revalidação pós-rede contra corridas com saveCoordinator e falsos conflitos.
 */
export async function checkCloudDocumentFreshness(): Promise<CloudFreshnessOutcome> {
  const initialState = useAppStore.getState();
  if (
    typeof navigator !== 'undefined' &&
    !navigator.onLine
  ) {
    return 'skipped';
  }
  if (saveCoordinator.isSaving() || initialState.cloudConflict) {
    return 'skipped';
  }

  const initialDoc = initialState.document;
  const cloudRef = getCloudRef(initialDoc);
  if (!initialDoc || !cloudRef) {
    return 'skipped';
  }

  if (initialState.cloudAuthStatus[cloudRef.provider] !== 'connected') {
    return 'skipped';
  }

  const docIdAtStart = initialDoc.docId;
  const docRevAtStart = initialDoc.revision ?? 0;
  const epochAtStart = saveCoordinator.getSyncEpoch();
  const adapter = getCloudProvider(cloudRef.provider);
  const providerLabel = getCloudProviderLabel(cloudRef.provider);

  const metadata = await adapter.getItemMetadata(cloudRef.itemId, { interactive: false });

  // Revalidação crítica pós-metadata: aborta se um salvamento ocorreu ou iniciou durante a chamada
  if (saveCoordinator.isSaving() || saveCoordinator.getSyncEpoch() !== epochAtStart) {
    return 'aborted';
  }

  const stateAfterMeta = useAppStore.getState();
  const currentDoc = stateAfterMeta.document;
  if (!currentDoc || currentDoc.docId !== docIdAtStart || stateAfterMeta.cloudConflict) {
    return 'aborted';
  }

  const cloudModified = metadata.lastModifiedDateTime;
  const cloudETag = metadata.eTag;
  if (!cloudModified) {
    return 'unchanged';
  }

  // Ancoragem inicial se ainda não tiver eTag ou timestamp
  if (!currentDoc.cloudETag && !currentDoc.cloudLastModified) {
    stateAfterMeta.setDocument({
      cloudLastModified: cloudModified,
      cloudETag: cloudETag || null,
    });
    return 'anchored';
  }

  // Ignora eco do próprio upload recém-concluído por este dispositivo
  if (cloudETag && saveCoordinator.isRecentLocalETag(cloudRef, cloudETag)) {
    return 'unchanged';
  }

  const isDifferent =
    currentDoc.cloudETag && cloudETag
      ? !areCloudETagsEqual(cloudRef.provider, currentDoc.cloudETag, cloudETag)
      : new Date(cloudModified).getTime() > new Date(currentDoc.cloudLastModified || 0).getTime() + 1000;

  if (!isDifferent) {
    // Migra silenciosamente formato legado (`gdv:...`) para o formato estável (`gdmd5:...`)
    if (currentDoc.cloudETag && cloudETag && currentDoc.cloudETag !== cloudETag) {
      stateAfterMeta.setDocument({ cloudETag });
    }
    return 'unchanged';
  }

  const freshContent = await adapter.downloadFile(cloudRef.itemId, { interactive: false });

  // Revalidação crítica pós-download: evita race condition caso um save ou edição tenha ocorrido
  if (saveCoordinator.isSaving() || saveCoordinator.getSyncEpoch() !== epochAtStart) {
    return 'aborted';
  }

  const stateAfterDownload = useAppStore.getState();
  const latest = stateAfterDownload.document;
  if (!latest || latest.docId !== docIdAtStart || stateAfterDownload.cloudConflict) {
    return 'aborted';
  }

  if (latest.cloudETag && cloudETag && areCloudETagsEqual(cloudRef.provider, latest.cloudETag, cloudETag)) {
    return 'unchanged';
  }

  // Defesa contra falso conflito quando o conteúdo remoto é idêntico ao local
  if (freshContent === latest.content) {
    stateAfterDownload.setDocument({
      cloudLastModified: cloudModified,
      cloudETag: cloudETag || null,
    });
    return 'unchanged';
  }

  const userEditedDuringFetch =
    latest.isDirty ||
    (latest.revision ?? 0) > docRevAtStart ||
    hasPendingBridgeChanges();

  if (!userEditedDuringFetch) {
    if (latest.content && latest.content !== freshContent) {
      await saveRecentDocument(latest, 'sync');
    }

    const nowFormatted = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const updatedTitle = metadata.name || latest.title;
    const nextRev = (latest.revision ?? 0) + 1;

    stateAfterDownload.setDocument({
      title: updatedTitle,
      content: freshContent,
      cloudLastModified: cloudModified,
      cloudETag: cloudETag || null,
      lastSavedAt: nowFormatted,
      isDirty: false,
      revision: nextRev,
      sourceRevision: nextRev,
      draftRevision: Math.max(latest.draftRevision ?? 0, nextRev),
    });

    await saveRecentDocument(
      {
        ...latest,
        title: updatedTitle,
        content: freshContent,
        cloudLastModified: cloudModified,
        cloudETag: cloudETag || null,
        lastSavedAt: nowFormatted,
        isDirty: false,
        revision: nextRev,
        sourceRevision: nextRev,
        draftRevision: Math.max(latest.draftRevision ?? 0, nextRev),
      },
      'sync'
    );

    stateAfterDownload.setSyncStatus('saved');
    stateAfterDownload.setSyncNotification(
      `Documento atualizado com a versão mais recente do ${providerLabel} (${nowFormatted})`
    );
    return 'updated';
  }

  // Conflito real: usuário tem edições locais não salvas E a nuvem mudou com conteúdo diferente
  stateAfterDownload.setCloudConflict({
    cloudModified,
    cloudContent: freshContent,
    cloudETag: cloudETag || null,
  });
  return 'conflict';
}

export function useAutoSaveAndSync() {
  const {
    document: currentDoc,
    setDocument,
    setSyncStatus,
    setSyncNotification,
    setCloudConflict,
    setCloudAuthStatus,
    cloudAuthStatus,
    fileHandle,
    isEditable,
    autoSync,
  } = useAppStore(
    useShallow((state) => ({
      document: state.document,
      setDocument: state.setDocument,
      setSyncStatus: state.setSyncStatus,
      setSyncNotification: state.setSyncNotification,
      setCloudConflict: state.setCloudConflict,
      setCloudAuthStatus: state.setCloudAuthStatus,
      cloudAuthStatus: state.cloudAuthStatus,
      fileHandle: state.fileHandle,
      isEditable: state.isEditable,
      autoSync: state.preferences.autoSync !== false,
    }))
  );

  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const maxWaitTimerRef = useRef<NodeJS.Timeout | null>(null);
  const retryTimerRef = useRef<NodeJS.Timeout | null>(null);
  const retryAttemptRef = useRef<number>(0);
  const pollFailureCountRef = useRef<number>(0);
  const nextPollAllowedAtRef = useRef<number>(0);
  const isCheckingCloudRef = useRef(false);
  const currentDocRef = useRef(currentDoc);
  const autoSyncRef = useRef(autoSync);
  const isDirtySinceRef = useRef<number | null>(null);

  const activeCloudRef = getCloudRef(currentDoc);
  const activeCloudKey = activeCloudRef ? `${activeCloudRef.provider}:${activeCloudRef.itemId}` : null;
  const activeCloudAuthStatus = activeCloudRef ? cloudAuthStatus[activeCloudRef.provider] : 'disconnected';

  const clearRetryTimer = () => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  };

  // Mantém refs sincronizadas para evitar closures antigas
  useEffect(() => {
    currentDocRef.current = currentDoc;
  }, [currentDoc]);

  useEffect(() => {
    autoSyncRef.current = autoSync;
  }, [autoSync]);

  // Limpa retentativas pendentes ao trocar de documento ou provedor
  useEffect(() => {
    clearRetryTimer();
    retryAttemptRef.current = 0;
  }, [activeCloudKey, currentDoc?.docId]);

  // 1. Proteção contra fechamento acidental da página quando houver edições não salvas em qualquer aba aberta
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasPendingBridgeChanges()) {
        flushPendingEditorContent();
      }
      const state = useAppStore.getState();
      const hasAnyDirty = state.tabs.some((t) => t.isDirty) || Boolean(state.document?.isDirty);
      if (hasAnyDirty) {
        e.preventDefault();
        e.returnValue = '';
        return '';
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  // 2. Política Inteligente de Autosave (Google Drive, OneDrive e Arquivo Local com Handle)
  useEffect(() => {
    if (!currentDoc) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (maxWaitTimerRef.current) {
        clearTimeout(maxWaitTimerRef.current);
        maxWaitTimerRef.current = null;
      }
      isDirtySinceRef.current = null;
      return;
    }

    if (hasPendingBridgeChanges()) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      return;
    }

    const cloudRef = getCloudRef(currentDoc);
    const hasWritableSource = Boolean(cloudRef || fileHandle || currentDoc.fileHandle);
    const hasPendingDraft = !hasWritableSource && (currentDoc.revision ?? 0) > (currentDoc.draftRevision ?? 0);

    // Se for rascunho local com edições já consolidadas na store, confirma no cache após breve pausa
    if (hasPendingDraft) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        if (!hasPendingBridgeChanges()) {
          saveCoordinator.saveDraft();
        }
      }, DRAFT_SYNC_DELAY_MS);

      return () => {
        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
        }
      };
    }

    // Se a sincronização automática estiver desativada globalmente, não grava em arquivo local nem nuvem
    if (!autoSync) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (maxWaitTimerRef.current) {
        clearTimeout(maxWaitTimerRef.current);
        maxWaitTimerRef.current = null;
      }
      clearRetryTimer();
      isDirtySinceRef.current = null;
      return;
    }

    // Se não tiver alterações ou não tiver fonte gravável, limpa timers
    if (!currentDoc.isDirty || !hasWritableSource) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (maxWaitTimerRef.current) {
        clearTimeout(maxWaitTimerRef.current);
        maxWaitTimerRef.current = null;
      }
      clearRetryTimer();
      isDirtySinceRef.current = null;
      return;
    }

    if (!isDirtySinceRef.current) {
      isDirtySinceRef.current = Date.now();
    }

    const triggerSave = async (opts?: { forceFlush?: boolean }) => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (!opts?.forceFlush && hasPendingBridgeChanges()) {
        return;
      }
      if (maxWaitTimerRef.current) {
        clearTimeout(maxWaitTimerRef.current);
        maxWaitTimerRef.current = null;
      }
      isDirtySinceRef.current = null;

      const result = await saveCoordinator.save({ interactive: false });
      if (result.status === 'ok' || result.status === 'auth' || result.status === 'conflict') {
        retryAttemptRef.current = 0;
        clearRetryTimer();
      } else if (result.status === 'error' || result.status === 'offline') {
        const attempt = retryAttemptRef.current;
        const delay = RETRY_BACKOFF_DELAYS[Math.min(attempt, RETRY_BACKOFF_DELAYS.length - 1)];
        retryAttemptRef.current = attempt + 1;

        clearRetryTimer();
        retryTimerRef.current = setTimeout(() => {
          retryTimerRef.current = null;
          if (currentDocRef.current?.isDirty && !useAppStore.getState().cloudConflict) {
            triggerSave();
          }
        }, delay);
      }
    };

    // A. Idle Debounce (1.5s para grifos em modo leitura; 3s para digitação em modo edição)
    const idleDelay = isEditable ? AUTOSAVE_IDLE_DELAY_MS : AUTOSAVE_HIGHLIGHT_DELAY_MS;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      triggerSave();
    }, idleDelay);

    // B. Max-Wait de 30s (garante salvamento mesmo se o usuário digitar sem parar)
    if (!maxWaitTimerRef.current) {
      maxWaitTimerRef.current = setTimeout(() => {
        maxWaitTimerRef.current = null;
        triggerSave({ forceFlush: true });
      }, AUTOSAVE_MAX_WAIT_MS);
    }

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [
    currentDoc?.content,
    currentDoc?.title,
    currentDoc?.revision,
    currentDoc?.draftRevision,
    currentDoc?.isDirty,
    activeCloudKey,
    fileHandle,
    currentDoc?.fileHandle,
    isEditable,
    autoSync,
  ]);

  // 3. Gatilhos Imediatos: Perda de Foco, Aba Oculta, Voltar Online
  useEffect(() => {
    const handleImmediateSaveIfDirty = () => {
      if (useAppStore.getState().preferences.autoSync === false) return;
      const doc = currentDocRef.current;
      if (!doc) return;
      const state = useAppStore.getState();
      const hasSource = Boolean(getCloudRef(doc) || state.fileHandle || doc.fileHandle);

      if (doc.isDirty && hasSource) {
        saveCoordinator.save({ interactive: false });
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        handleImmediateSaveIfDirty();
      }
    };

    const handlePageHide = () => {
      handleImmediateSaveIfDirty();
    };

    const handleOnline = () => {
      retryAttemptRef.current = 0;
      pollFailureCountRef.current = 0;
      nextPollAllowedAtRef.current = 0;
      handleImmediateSaveIfDirty();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('online', handleOnline);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('online', handleOnline);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  // 4. Polling Ativo Multi-Nuvem (Google Drive e OneDrive) com detecção de conflitos e proteção contra race conditions
  useEffect(() => {
    if (!autoSync || !activeCloudRef) return;
    if (activeCloudAuthStatus !== 'connected') return;

    pollFailureCountRef.current = 0;
    nextPollAllowedAtRef.current = 0;

    const checkCloudFreshness = async () => {
      if (!autoSyncRef.current) return;
      if (Date.now() < nextPollAllowedAtRef.current) return;

      const state = useAppStore.getState();
      const doc = currentDocRef.current;
      const cloudRef = getCloudRef(doc);
      if (!doc || !cloudRef || !navigator.onLine || saveCoordinator.isSaving() || state.cloudConflict) {
        return;
      }

      if (state.cloudAuthStatus[cloudRef.provider] !== 'connected') return;

      if (isCheckingCloudRef.current) return;
      isCheckingCloudRef.current = true;

      try {
        await checkCloudDocumentFreshness();
        pollFailureCountRef.current = 0;
        nextPollAllowedAtRef.current = 0;
      } catch (err: any) {
        if (isCloudError(err) && (err.code === 'AUTH_REQUIRED' || err.code === 'CLIENT_ID_REQUIRED')) {
          setCloudAuthStatus(cloudRef.provider, 'expired');
          setSyncStatus('auth-expired');
          return;
        }
        // Backoff progressivo no polling em erros transitórios (10s -> 20s -> 40s -> 60s)
        pollFailureCountRef.current += 1;
        const backoff = Math.min(
          CLOUD_POLL_INTERVAL_MS * Math.pow(2, pollFailureCountRef.current - 1),
          MAX_POLL_INTERVAL_MS
        );
        nextPollAllowedAtRef.current = Date.now() + backoff;
      } finally {
        isCheckingCloudRef.current = false;
      }
    };

    // A: Primeira checagem 2s após montar
    const initialTimer = setTimeout(() => {
      checkCloudFreshness();
    }, 2000);

    // B: Polling ativo periódico a cada 10s enquanto visível
    const pollInterval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        checkCloudFreshness();
      }
    }, CLOUD_POLL_INTERVAL_MS);

    // C: Checagem imediata ao focar na janela / desbloquear tela
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        checkCloudFreshness();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(pollInterval);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [
    activeCloudKey,
    activeCloudAuthStatus,
    autoSync,
    setDocument,
    setSyncStatus,
    setSyncNotification,
    setCloudConflict,
    setCloudAuthStatus,
  ]);
}
