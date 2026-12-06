import { useEffect, useRef } from 'react';
import { useAppStore } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { getCloudProvider } from '../services/cloud/cloudRegistry';
import { getCloudProviderLabel, getCloudRef } from '../services/cloud/cloudRef';
import { isCloudError } from '../services/cloud/cloudTypes';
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

  // Mantém refs sincronizadas para evitar closures antigas
  useEffect(() => {
    currentDocRef.current = currentDoc;
  }, [currentDoc]);

  useEffect(() => {
    autoSyncRef.current = autoSync;
  }, [autoSync]);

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
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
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
      isDirtySinceRef.current = null;
      return;
    }

    if (!isDirtySinceRef.current) {
      isDirtySinceRef.current = Date.now();
    }

    const triggerSave = async () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (hasPendingBridgeChanges()) {
        return;
      }
      if (maxWaitTimerRef.current) {
        clearTimeout(maxWaitTimerRef.current);
        maxWaitTimerRef.current = null;
      }
      isDirtySinceRef.current = null;

      const result = await saveCoordinator.save({ interactive: false });
      if (result.status === 'ok') {
        retryAttemptRef.current = 0;
      } else if (result.status === 'auth') {
        // Sessão expirada: não entra em loop de retentativas em segundo plano; aguarda reconexão manual
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
      } else if (result.status === 'error' || result.status === 'offline') {
        const attempt = retryAttemptRef.current;
        const delay = RETRY_BACKOFF_DELAYS[Math.min(attempt, RETRY_BACKOFF_DELAYS.length - 1)];
        retryAttemptRef.current = attempt + 1;

        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        retryTimerRef.current = setTimeout(() => {
          if (currentDocRef.current?.isDirty) {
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
        triggerSave();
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

      const doc = currentDocRef.current;
      const cloudRef = getCloudRef(doc);
      if (!doc || !cloudRef || !navigator.onLine || saveCoordinator.isSaving()) return;

      const authNow = useAppStore.getState().cloudAuthStatus[cloudRef.provider];
      if (authNow !== 'connected') return;

      if (isCheckingCloudRef.current) return;
      isCheckingCloudRef.current = true;

      const docIdAtStart = doc.docId;
      const docRevAtStart = doc.revision ?? 0;
      const adapter = getCloudProvider(cloudRef.provider);
      const providerLabel = getCloudProviderLabel(cloudRef.provider);

      try {
        const metadata = await adapter.getItemMetadata(cloudRef.itemId, { interactive: false });
        pollFailureCountRef.current = 0;
        nextPollAllowedAtRef.current = 0;

        const cloudModified = metadata.lastModifiedDateTime;
        const cloudETag = metadata.eTag;

        if (!cloudModified) return;

        // Ancoragem inicial se ainda não tiver eTag ou timestamp
        if (!doc.cloudETag && !doc.cloudLastModified) {
          setDocument({
            cloudLastModified: cloudModified,
            cloudETag: cloudETag || null,
          });
          return;
        }

        const isDifferent = doc.cloudETag
          ? Boolean(cloudETag && cloudETag !== doc.cloudETag)
          : new Date(cloudModified).getTime() > new Date(doc.cloudLastModified || 0).getTime() + 1000;

        if (!isDifferent) return;

        const freshContent = await adapter.downloadFile(cloudRef.itemId, { interactive: false });

        // Re-verifica o estado mais atual após o download para evitar race condition caso o usuário
        // tenha digitado ou trocado de aba enquanto o arquivo era baixado
        const latest = useAppStore.getState().document;
        if (!latest || latest.docId !== docIdAtStart) {
          return;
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

          setDocument({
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

          setSyncStatus('saved');
          setSyncNotification(`Documento atualizado com a versão mais recente do ${providerLabel} (${nowFormatted})`);
        } else {
          // Conflito real: usuário tem edições locais não salvas E a nuvem mudou
          setCloudConflict({
            cloudModified,
            cloudContent: freshContent,
          });
        }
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
