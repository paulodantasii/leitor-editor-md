import { useAppStore } from '../store/useAppStore';
import { getCloudProvider } from './cloud/cloudRegistry';
import { CloudRef, getCloudProviderLabel, getCloudRef } from './cloud/cloudRef';
import { isCloudError } from './cloud/cloudTypes';
import { areCloudETagsEqual } from './cloud/cloudUtils';
import { flushPendingEditorContent, hasPendingBridgeChanges } from './editorContentBridge';
import { downloadMarkdownFile } from './exportService';
import { saveRecentDocument } from './recentDocumentsService';
import { CloudItem, CloudProviderId, DocumentState, SaveResult } from '../types';

export interface SaveOptions {
  /**
   * Se true (padrão): caso o documento não tenha fonte (nuvem ou arquivo local conectado),
   * exibe diálogo para salvar arquivo no disco / download.
   * Se false (ex.: autosave em segundo plano): rascunhos sem fonte são gravados apenas
   * no cache local (draftRevision), sem abrir popup de seleção de arquivo na tela.
   */
  interactive?: boolean;
}

const RECENT_TAG_TTL_MS = 15_000;
const MAX_RECENT_TAGS_PER_ITEM = 5;

class SaveCoordinator {
  private inFlightPromise: Promise<SaveResult> | null = null;
  private queuedRequest: {
    interactive: boolean;
    resolvers: Array<(res: SaveResult) => void>;
    rejecters: Array<(err: any) => void>;
  } | null = null;
  private syncEpoch = 0;
  private recentLocalETags = new Map<string, Array<{ eTag: string; at: number }>>();
  private recentSupersededETags = new Map<string, Array<{ eTag: string; at: number }>>();

  /**
   * Retorna true se há salvamento em andamento na rede ou no disco.
   */
  public isSaving(): boolean {
    return this.inFlightPromise !== null;
  }

  /**
   * Retorna o contador monotônico de sincronizações na nuvem para detectar corridas com polling.
   */
  public getSyncEpoch(): number {
    return this.syncEpoch;
  }

  /**
   * Indica se um eTag foi gravado recentemente por este próprio dispositivo (janela curta de 15s).
   */
  public isRecentLocalETag(cloudRef: CloudRef, eTag?: string | null): boolean {
    return this.hasRecentTag(this.recentLocalETags, cloudRef.provider, cloudRef.itemId, eTag);
  }

  /**
   * Limpa o rastreamento em memória (usado para isolamento em testes automatizados).
   */
  public resetTrackingForTests(): void {
    this.recentLocalETags.clear();
    this.recentSupersededETags.clear();
  }

  private getTrackingKey(provider: CloudProviderId, itemId: string): string {
    return `${provider}:${itemId}`;
  }

  private recordTag(
    map: Map<string, Array<{ eTag: string; at: number }>>,
    provider: CloudProviderId,
    itemId: string,
    eTag?: string | null
  ): void {
    if (!eTag) return;
    const now = Date.now();
    const key = this.getTrackingKey(provider, itemId);
    const existing = (map.get(key) || []).filter(
      (entry) => now - entry.at <= RECENT_TAG_TTL_MS && entry.eTag !== eTag
    );
    const next = [{ eTag, at: now }, ...existing].slice(0, MAX_RECENT_TAGS_PER_ITEM);
    map.set(key, next);
  }

  private hasRecentTag(
    map: Map<string, Array<{ eTag: string; at: number }>>,
    provider: CloudProviderId,
    itemId: string,
    eTag?: string | null
  ): boolean {
    if (!eTag) return false;
    const now = Date.now();
    const key = this.getTrackingKey(provider, itemId);
    const entries = map.get(key);
    if (!entries || entries.length === 0) return false;

    const fresh = entries.filter((entry) => now - entry.at <= RECENT_TAG_TTL_MS);
    if (fresh.length !== entries.length) {
      if (fresh.length === 0) {
        map.delete(key);
      } else {
        map.set(key, fresh);
      }
    }

    return fresh.some((entry) => areCloudETagsEqual(provider, entry.eTag, eTag));
  }

  /**
   * Ponto central de salvamento da aplicação.
   * Serializa requisições: no máximo 1 gravação simultânea; chamadas concorrentes
   * são coalescidas em uma única próxima execução com o estado mais recente.
   */
  public async save(options: SaveOptions = { interactive: true }): Promise<SaveResult> {
    // 1. Sempre descarrega texto pendente do editor ProseMirror para a store antes de qualquer decisão
    flushPendingEditorContent();

    // 2. Se já existe gravação em andamento, enfileira e coalese
    if (this.inFlightPromise) {
      return new Promise<SaveResult>((resolve, reject) => {
        if (!this.queuedRequest) {
          this.queuedRequest = {
            interactive: !!options.interactive,
            resolvers: [resolve],
            rejecters: [reject],
          };
        } else {
          if (options.interactive) {
            this.queuedRequest.interactive = true;
          }
          this.queuedRequest.resolvers.push(resolve);
          this.queuedRequest.rejecters.push(reject);
        }
      });
    }

    // 3. Executa a gravação atual
    this.inFlightPromise = this.executeSave(options).finally(() => {
      this.inFlightPromise = null;
      this.processQueue();
    });

    return this.inFlightPromise;
  }

  /**
   * Processa requisições que chegaram enquanto a gravação anterior estava em voo.
   */
  private async processQueue(): Promise<void> {
    if (!this.queuedRequest) return;

    const queued = this.queuedRequest;
    this.queuedRequest = null;

    flushPendingEditorContent();

    const state = useAppStore.getState();
    const doc = state.document;
    if (!doc) {
      const okResult: SaveResult = {
        status: 'ok',
        message: 'Nenhum documento aberto.',
      };
      queued.resolvers.forEach((res) => res(okResult));
      return;
    }

    // Se o documento já estiver limpo em relação à fonte (nenhuma nova edição durante o voo anterior)
    const hasUnsavedChanges = (doc.revision ?? 0) > (doc.sourceRevision ?? 0);
    if (!hasUnsavedChanges && !doc.isDirty) {
      const okResult: SaveResult = {
        status: 'ok',
        message: 'Já sincronizado.',
        sourceRevision: doc.sourceRevision,
      };
      queued.resolvers.forEach((res) => res(okResult));
      return;
    }

    // Executa a próxima gravação coalescida
    this.inFlightPromise = this.executeSave({ interactive: queued.interactive }).finally(() => {
      this.inFlightPromise = null;
      this.processQueue();
    });

    try {
      const result = await this.inFlightPromise;
      queued.resolvers.forEach((res) => res(result));
    } catch (err) {
      queued.rejecters.forEach((rej) => rej(err));
    }
  }

  /**
   * Grava apenas o rascunho local (IndexedDB + localStorage) e atualiza draftRevision.
   */
  public async saveDraft(): Promise<void> {
    flushPendingEditorContent();
    const state = useAppStore.getState();
    const doc = state.document;
    if (!doc) return;
    const currentRev = doc.revision ?? 0;

    useAppStore.getState().setDocument({
      draftRevision: currentRev,
      lastModifiedAt: doc.lastModifiedAt ?? Date.now(),
    });

    const updatedDoc = useAppStore.getState().document;
    if (updatedDoc) {
      await saveRecentDocument({ ...updatedDoc });
    }
  }

  private async executeSave(options: SaveOptions): Promise<SaveResult> {
    const state = useAppStore.getState();
    const doc = state.document;
    if (!doc) {
      return { status: 'ok', message: 'Nenhum documento aberto.' };
    }

    // Trava Anti-Apagão: nunca sobrescreve um documento com stub vazio aguardando hidratação
    if (doc.storedInDb && (!doc.content || doc.content.length === 0)) {
      return {
        status: 'error',
        message: 'Documento ainda está sendo carregado do cache local.',
      };
    }

    const docIdAtStart = doc.docId;
    const revisionAtStart = doc.revision ?? 0;
    const contentToSave = doc.content;
    const titleToSave = doc.title;
    const nowFormatted = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const hasLocalChanges = Boolean(doc.isDirty || (doc.revision ?? 0) > (doc.sourceRevision ?? 0));
    const interactive = Boolean(options.interactive);

    // Destino 1: Nuvem (Google Drive ou OneDrive — Bidirecional: Pull se limpo, Push se alterado)
    const cloudRef = getCloudRef(doc);
    if (cloudRef) {
      if (!navigator.onLine) {
        state.setSyncStatus('offline-pending');
        return {
          status: 'offline',
          message: 'Sem conexão. As alterações continuam seguras no navegador.',
        };
      }

      if (!hasLocalChanges) {
        return await this.pullFromCloud(
          doc,
          cloudRef,
          interactive,
          docIdAtStart,
          revisionAtStart,
          contentToSave,
          titleToSave,
          nowFormatted
        );
      }

      return await this.pushToCloud(
        doc,
        cloudRef,
        interactive,
        docIdAtStart,
        revisionAtStart,
        contentToSave,
        titleToSave,
        nowFormatted
      );
    }

    // Destino 2: Arquivo local com Handle (Bidirecional: Pull se limpo, Push se alterado)
    const handle = state.fileHandle || doc.fileHandle;
    if (handle && typeof handle.createWritable === 'function') {
      if (!hasLocalChanges) {
        return await this.pullFromLocalHandle(
          doc,
          handle,
          docIdAtStart,
          revisionAtStart,
          contentToSave,
          titleToSave,
          nowFormatted
        );
      }

      return await this.pushToLocalHandle(
        doc,
        handle,
        docIdAtStart,
        revisionAtStart,
        contentToSave,
        nowFormatted
      );
    }

    // Destino 3: Sem fonte vinculada
    if (!options.interactive) {
      await this.saveDraft();
      return {
        status: 'ok',
        message: 'Rascunho salvo localmente.',
        sourceRevision: doc.sourceRevision,
      };
    }

    // Salvar interativo para documento sem fonte: File Picker ou Download
    try {
      if ('showSaveFilePicker' in window) {
        const newHandle = await (window as any).showSaveFilePicker({
          suggestedName: doc.title || 'documento_grifado.md',
          types: [{ description: 'Arquivo Markdown', accept: { 'text/markdown': ['.md'] } }],
        });

        const writable = await newHandle.createWritable();
        await writable.write(contentToSave);
        await writable.close();

        const file = await newHandle.getFile();
        useAppStore.getState().setFileHandle(newHandle);

        const latest = useAppStore.getState().document;
        if (latest) {
          const isStillDirty = (latest.revision ?? 0) > revisionAtStart || hasPendingBridgeChanges();
          useAppStore.getState().setDocument({
            title: file.name,
            sourceRevision: revisionAtStart,
            draftRevision: Math.max(latest.draftRevision ?? 0, revisionAtStart),
            isDirty: isStillDirty,
            lastSavedAt: nowFormatted,
            localLastModified: file.lastModified,
            lastModifiedAt: file.lastModified,
            fileHandle: newHandle,
          });

          const afterUpdate = useAppStore.getState().document;
          if (afterUpdate) {
            const updatedList = await saveRecentDocument({ ...afterUpdate, fileHandle: newHandle }, 'sync');
            useAppStore.setState({ recentDocuments: updatedList });
          }
        }

        return {
          status: 'ok',
          message: 'Arquivo salvo!',
          sourceRevision: revisionAtStart,
        };
      }

      // Fallback: download no dispositivo (iOS Safari / navegadores legados)
      downloadMarkdownFile(contentToSave, doc.title || 'documento.md');
      const latest = useAppStore.getState().document;
      if (latest) {
        const isStillDirty = (latest.revision ?? 0) > revisionAtStart || hasPendingBridgeChanges();
        useAppStore.getState().setDocument({
          sourceRevision: revisionAtStart,
          draftRevision: Math.max(latest.draftRevision ?? 0, revisionAtStart),
          isDirty: isStillDirty,
          lastSavedAt: nowFormatted,
        });

        const afterUpdate = useAppStore.getState().document;
        if (afterUpdate) {
          const updatedList = await saveRecentDocument({ ...afterUpdate }, 'sync');
          useAppStore.setState({ recentDocuments: updatedList });
        }
      }

      return {
        status: 'ok',
        message: 'Salvo no dispositivo!',
        sourceRevision: revisionAtStart,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { status: 'cancelled' };
      }
      try {
        downloadMarkdownFile(contentToSave, doc.title || 'documento.md');
        const latest = useAppStore.getState().document;
        if (latest) {
          const isStillDirty = (latest.revision ?? 0) > revisionAtStart || hasPendingBridgeChanges();
          useAppStore.getState().setDocument({
            sourceRevision: revisionAtStart,
            draftRevision: Math.max(latest.draftRevision ?? 0, revisionAtStart),
            isDirty: isStillDirty,
            lastSavedAt: nowFormatted,
          });

          const afterUpdate = useAppStore.getState().document;
          if (afterUpdate) {
            const updatedList = await saveRecentDocument({ ...afterUpdate }, 'sync');
            useAppStore.setState({ recentDocuments: updatedList });
          }
        }

        return {
          status: 'ok',
          message: 'Salvo no dispositivo!',
          sourceRevision: revisionAtStart,
        };
      } catch (fallbackErr: any) {
        return {
          status: 'error',
          message: fallbackErr?.message || 'Erro ao salvar arquivo.',
        };
      }
    }
  }

  private async pullFromCloud(
    doc: DocumentState,
    cloudRef: CloudRef,
    interactive: boolean,
    docIdAtStart: string | undefined,
    revisionAtStart: number,
    contentToSave: string,
    titleToSave: string,
    nowFormatted: string
  ): Promise<SaveResult> {
    const adapter = getCloudProvider(cloudRef.provider);
    const providerLabel = getCloudProviderLabel(cloudRef.provider);
    const reqOpts = interactive ? undefined : { interactive: false };

    this.syncEpoch += 1;
    useAppStore.getState().setSyncStatus('saving');
    try {
      const [metadata, freshContent] = await Promise.all([
        Promise.resolve()
          .then(() => adapter.getItemMetadata(cloudRef.itemId, reqOpts))
          .catch(() => null),
        adapter.downloadFile(cloudRef.itemId, reqOpts),
      ]);

      useAppStore.getState().setCloudAuthStatus(cloudRef.provider, 'connected');

      if (doc.content && doc.content !== freshContent) {
        await saveRecentDocument({ ...doc }, 'sync');
      }

      const latest = useAppStore.getState().document;
      if (latest && latest.docId === docIdAtStart) {
        if (
          ((latest.revision ?? 0) > revisionAtStart || hasPendingBridgeChanges()) &&
          freshContent !== contentToSave
        ) {
          await saveRecentDocument({ ...latest }, 'conflict');
          useAppStore.getState().setCloudConflict({
            cloudModified: metadata?.lastModifiedDateTime || new Date().toISOString(),
            cloudContent: freshContent,
            cloudETag: metadata?.eTag ?? null,
          });
          useAppStore.getState().setSyncStatus('idle');
          return {
            status: 'conflict',
            message: 'Conflito: o arquivo foi editado localmente enquanto sincronizava.',
          };
        }

        const resolvedTitle = metadata?.name || latest.title;
        const hadChanges = freshContent !== contentToSave || resolvedTitle !== titleToSave;
        const targetRev = hadChanges ? (latest.revision ?? 0) + 1 : (latest.revision ?? 0);

        const resolvedCloudModified = metadata?.lastModifiedDateTime ?? latest.cloudLastModified ?? null;
        const resolvedCloudETag = metadata?.eTag ?? latest.cloudETag ?? null;
        const parsedCloudMs = resolvedCloudModified ? Date.parse(resolvedCloudModified) : NaN;

        this.recordTag(this.recentLocalETags, cloudRef.provider, cloudRef.itemId, resolvedCloudETag);

        useAppStore.getState().setDocument({
          title: resolvedTitle,
          content: freshContent,
          revision: targetRev,
          sourceRevision: targetRev,
          draftRevision: Math.max(latest.draftRevision ?? 0, targetRev),
          isDirty: false,
          lastSavedAt: nowFormatted,
          cloudLastModified: resolvedCloudModified,
          cloudETag: resolvedCloudETag,
          lastModifiedAt: Number.isFinite(parsedCloudMs) ? parsedCloudMs : Date.now(),
        });
        useAppStore.getState().setSyncStatus('saved');

        const afterUpdate = useAppStore.getState().document;
        if (afterUpdate) {
          const updatedList = await saveRecentDocument({ ...afterUpdate }, 'sync');
          useAppStore.setState({ recentDocuments: updatedList });
        }

        return {
          status: 'ok',
          message: hadChanges
            ? `Sincronizado: alterações mais recentes carregadas do ${providerLabel}!`
            : `Já sincronizado com o ${providerLabel}!`,
          sourceRevision: targetRev,
        };
      }

      return {
        status: 'ok',
        message: `Sincronizado com o ${providerLabel}!`,
        sourceRevision: revisionAtStart,
      };
    } catch (err: any) {
      return this.handleCloudError(err, cloudRef, providerLabel, `Erro ao sincronizar com o ${providerLabel}.`);
    } finally {
      this.syncEpoch += 1;
    }
  }

  private async finalizeCloudPushSuccess(
    cloudRef: CloudRef,
    providerLabel: string,
    docIdAtStart: string | undefined,
    revisionAtStart: number,
    titleToSave: string,
    nowFormatted: string,
    expectedETagAtStart: string | null,
    updatedItem: CloudItem
  ): Promise<SaveResult> {
    const newETag = updatedItem.eTag || null;
    if (newETag) {
      this.recordTag(this.recentLocalETags, cloudRef.provider, cloudRef.itemId, newETag);
    }
    if (
      expectedETagAtStart &&
      (!newETag || !areCloudETagsEqual(cloudRef.provider, expectedETagAtStart, newETag))
    ) {
      this.recordTag(this.recentSupersededETags, cloudRef.provider, cloudRef.itemId, expectedETagAtStart);
    }

    useAppStore.getState().setCloudAuthStatus(cloudRef.provider, 'connected');

    const parsedCloudMs = updatedItem.lastModifiedDateTime
      ? Date.parse(updatedItem.lastModifiedDateTime)
      : NaN;

    // Verifica se o usuário não trocou de documento enquanto o upload/rename viajava
    const latest = useAppStore.getState().document;
    if (latest && latest.docId === docIdAtStart) {
      const isStillDirty = (latest.revision ?? 0) > revisionAtStart || hasPendingBridgeChanges();
      const resolvedTitle =
        updatedItem.name && latest.title === titleToSave ? updatedItem.name : latest.title;

      useAppStore.getState().setDocument({
        title: resolvedTitle,
        sourceRevision: revisionAtStart,
        draftRevision: Math.max(latest.draftRevision ?? 0, revisionAtStart),
        isDirty: isStillDirty,
        lastSavedAt: nowFormatted,
        cloudLastModified: updatedItem.lastModifiedDateTime,
        cloudETag: newETag,
        lastModifiedAt: Number.isFinite(parsedCloudMs) ? parsedCloudMs : Date.now(),
      });
      useAppStore.getState().setSyncStatus(isStillDirty ? 'idle' : 'saved');

      const afterUpdate = useAppStore.getState().document;
      if (afterUpdate) {
        const updatedList = await saveRecentDocument({ ...afterUpdate }, 'sync');
        useAppStore.setState({ recentDocuments: updatedList });
      }
    } else if (docIdAtStart) {
      // Usuário trocou de aba durante o upload: atualiza o snapshot da aba original imutavelmente
      const currentState = useAppStore.getState();
      const targetTab = currentState.tabs.find(
        (t) => t.docId === docIdAtStart || t.snapshot?.docId === docIdAtStart
      );
      if (targetTab) {
        const updatedTabs = currentState.tabs.map((t) => {
          if (t.id !== targetTab.id) return t;
          const snap = t.snapshot;
          const tabStillDirty = snap ? (snap.revision ?? 0) > revisionAtStart : false;
          const updatedTitle =
            updatedItem.name && t.title === titleToSave ? updatedItem.name : t.title;
          const updatedSnapshot = snap
            ? {
                ...snap,
                title: updatedTitle,
                sourceRevision: revisionAtStart,
                draftRevision: Math.max(snap.draftRevision ?? 0, revisionAtStart),
                isDirty: tabStillDirty,
                lastSavedAt: nowFormatted,
                cloudLastModified: updatedItem.lastModifiedDateTime,
                cloudETag: newETag,
                lastModifiedAt: Number.isFinite(parsedCloudMs) ? parsedCloudMs : Date.now(),
              }
            : undefined;
          return {
            ...t,
            title: updatedTitle,
            isDirty: tabStillDirty,
            snapshot: updatedSnapshot,
          };
        });
        useAppStore.setState({ tabs: updatedTabs });
        const savedSnap = updatedTabs.find((t) => t.id === targetTab.id)?.snapshot;
        if (savedSnap) {
          const updatedList = await saveRecentDocument({ ...savedSnap }, 'sync');
          useAppStore.setState({ recentDocuments: updatedList });
        }
      }
    }

    return {
      status: 'ok',
      message: `Sincronizado com o ${providerLabel}!`,
      sourceRevision: revisionAtStart,
    };
  }

  private async pushToCloud(
    doc: DocumentState,
    cloudRef: CloudRef,
    interactive: boolean,
    docIdAtStart: string | undefined,
    revisionAtStart: number,
    contentToSave: string,
    titleToSave: string,
    nowFormatted: string
  ): Promise<SaveResult> {
    const adapter = getCloudProvider(cloudRef.provider);
    const providerLabel = getCloudProviderLabel(cloudRef.provider);
    const reqOpts = interactive ? undefined : { interactive: false };
    const expectedETagAtStart = doc.cloudETag ?? null;

    this.syncEpoch += 1;
    useAppStore.getState().setSyncStatus('saving');
    const preSyncSnapshot = saveRecentDocument({ ...doc }, 'sync').catch(() => []);
    let savedContentItem: CloudItem | null = null;

    const performPushAndOptionalRename = async (): Promise<CloudItem> => {
      const saved = await adapter.saveFile(cloudRef.itemId, contentToSave, expectedETagAtStart, reqOpts);
      savedContentItem = saved;

      if (
        titleToSave &&
        saved.name &&
        saved.name !== titleToSave &&
        typeof adapter.renameFile === 'function'
      ) {
        try {
          return await adapter.renameFile(cloudRef.itemId, titleToSave, reqOpts);
        } catch (renameErr) {
          // Preserva o novo eTag/lastModified já gravados pelo saveFile para evitar falso conflito 412
          const latestOnRenameErr = useAppStore.getState().document;
          if (latestOnRenameErr && latestOnRenameErr.docId === docIdAtStart) {
            useAppStore.getState().setDocument({
              sourceRevision: revisionAtStart,
              draftRevision: Math.max(latestOnRenameErr.draftRevision ?? 0, revisionAtStart),
              cloudLastModified: saved.lastModifiedDateTime ?? latestOnRenameErr.cloudLastModified,
              cloudETag: saved.eTag || latestOnRenameErr.cloudETag || null,
            });
          }
          throw renameErr;
        }
      }

      return saved;
    };

    try {
      const updatedItem = await performPushAndOptionalRename();
      await preSyncSnapshot;

      return await this.finalizeCloudPushSuccess(
        cloudRef,
        providerLabel,
        docIdAtStart,
        revisionAtStart,
        titleToSave,
        nowFormatted,
        expectedETagAtStart,
        updatedItem
      );
    } catch (err: any) {
      await preSyncSnapshot;

      const msg = String(err?.message || '');
      const isConflict =
        (isCloudError(err) && err.code === 'CONFLICT') ||
        msg.includes('412') ||
        err?.status === 412;

      if (isConflict) {
        const remoteMeta = await Promise.resolve()
          .then(() => adapter.getItemMetadata(cloudRef.itemId, reqOpts))
          .catch(() => null);

        // Proteção contra consistência eventual do Google Drive logo após um upload do próprio cliente
        if (
          cloudRef.provider === 'googledrive' &&
          remoteMeta?.eTag &&
          this.hasRecentTag(this.recentSupersededETags, cloudRef.provider, cloudRef.itemId, remoteMeta.eTag)
        ) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          const retriedMeta = await Promise.resolve()
            .then(() => adapter.getItemMetadata(cloudRef.itemId, reqOpts))
            .catch(() => null);

          if (
            retriedMeta?.eTag &&
            expectedETagAtStart &&
            areCloudETagsEqual('googledrive', expectedETagAtStart, retriedMeta.eTag)
          ) {
            try {
              const retriedItem = await performPushAndOptionalRename();
              return await this.finalizeCloudPushSuccess(
                cloudRef,
                providerLabel,
                docIdAtStart,
                revisionAtStart,
                titleToSave,
                nowFormatted,
                expectedETagAtStart,
                retriedItem
              );
            } catch (retryErr: any) {
              const retryMsg = String(retryErr?.message || '');
              const retryIsConflict =
                (isCloudError(retryErr) && retryErr.code === 'CONFLICT') ||
                retryMsg.includes('412') ||
                retryErr?.status === 412;
              if (!retryIsConflict) {
                return this.handleCloudError(
                  retryErr,
                  cloudRef,
                  providerLabel,
                  `Erro ao sincronizar com o ${providerLabel}.`
                );
              }
            }
          }
        }

        try {
          const freshContent = await adapter.downloadFile(cloudRef.itemId, reqOpts);
          const latestNow = useAppStore.getState().document;

          // Se o conteúdo remoto já é idêntico ao local, resolve silenciosamente sem modal de conflito
          if (latestNow && latestNow.docId === docIdAtStart && freshContent === latestNow.content) {
            const stillDirty = (latestNow.revision ?? 0) > revisionAtStart || hasPendingBridgeChanges();
            const resolvedETag = remoteMeta?.eTag ?? latestNow.cloudETag ?? null;
            this.recordTag(this.recentLocalETags, cloudRef.provider, cloudRef.itemId, resolvedETag);

            useAppStore.getState().setDocument({
              sourceRevision: revisionAtStart,
              draftRevision: Math.max(latestNow.draftRevision ?? 0, revisionAtStart),
              isDirty: stillDirty,
              lastSavedAt: nowFormatted,
              cloudLastModified: remoteMeta?.lastModifiedDateTime ?? latestNow.cloudLastModified ?? null,
              cloudETag: resolvedETag,
            });
            useAppStore.getState().setSyncStatus(stillDirty ? 'idle' : 'saved');

            return {
              status: 'ok',
              message: `Sincronizado com o ${providerLabel}!`,
              sourceRevision: revisionAtStart,
            };
          }

          await saveRecentDocument({ ...doc }, 'conflict');
          useAppStore.getState().setSyncStatus('idle');
          useAppStore.getState().setCloudConflict({
            cloudModified: remoteMeta?.lastModifiedDateTime || new Date().toISOString(),
            cloudContent: freshContent,
            cloudETag: remoteMeta?.eTag ?? null,
          });
        } catch {
          await saveRecentDocument({ ...doc }, 'conflict');
          useAppStore.getState().setSyncStatus('error');
        }

        return {
          status: 'conflict',
          message: `Conflito: o arquivo foi alterado no ${providerLabel} em outro dispositivo.`,
        };
      }

      return this.handleCloudError(err, cloudRef, providerLabel, `Erro ao sincronizar com o ${providerLabel}.`);
    } finally {
      this.syncEpoch += 1;
    }
  }

  private handleCloudError(
    err: any,
    cloudRef: CloudRef,
    providerLabel: string,
    fallbackMessage: string
  ): SaveResult {
    const msg = String(err?.message || '');
    const isAuthError =
      (isCloudError(err) && (err.code === 'AUTH_REQUIRED' || err.code === 'CLIENT_ID_REQUIRED')) ||
      msg.includes('401') ||
      msg.includes('login') ||
      msg.includes('token') ||
      msg === 'NOT_LOGGED_IN';

    if (isAuthError) {
      useAppStore.getState().setCloudAuthStatus(cloudRef.provider, 'expired');
      useAppStore.getState().setSyncStatus('auth-expired');
      return {
        status: 'auth',
        message: `Sessão expirada no ${providerLabel}. Clique para reconectar.`,
      };
    }

    if (isCloudError(err) && err.code === 'CANCELLED') {
      useAppStore.getState().setSyncStatus('idle');
      return { status: 'cancelled' };
    }

    useAppStore.getState().setSyncStatus('error');

    if (isCloudError(err) && err.code === 'NOT_FOUND') {
      return {
        status: 'error',
        message: `Arquivo não encontrado ou excluído no ${providerLabel}.`,
      };
    }

    return {
      status: 'error',
      message: err?.message || fallbackMessage,
    };
  }

  private async pullFromLocalHandle(
    doc: DocumentState,
    handle: any,
    docIdAtStart: string | undefined,
    revisionAtStart: number,
    contentToSave: string,
    titleToSave: string,
    nowFormatted: string
  ): Promise<SaveResult> {
    if (typeof handle.getFile !== 'function') {
      useAppStore.getState().setSyncStatus('saved');
      return {
        status: 'ok',
        message: 'Arquivo local já está sincronizado!',
        sourceRevision: doc.sourceRevision,
      };
    }

    useAppStore.getState().setSyncStatus('saving');
    try {
      const diskFile = await handle.getFile();
      const diskText = await diskFile.text();

      if (doc.content && doc.content !== diskText) {
        await saveRecentDocument({ ...doc, fileHandle: handle }, 'sync');
      }

      const latest = useAppStore.getState().document;
      if (latest && latest.docId === docIdAtStart) {
        if ((latest.revision ?? 0) > revisionAtStart && diskText !== contentToSave) {
          await saveRecentDocument({ ...latest, fileHandle: handle }, 'conflict');
          useAppStore.getState().setCloudConflict({
            cloudModified: new Date(diskFile.lastModified).toISOString(),
            cloudContent: diskText,
          });
          useAppStore.getState().setSyncStatus('idle');
          return {
            status: 'conflict',
            message: 'Conflito: o arquivo foi alterado externamente enquanto sincronizava.',
          };
        }

        const resolvedTitle = diskFile.name || latest.title;
        const hadChanges = diskText !== contentToSave || resolvedTitle !== titleToSave;
        const targetRev = hadChanges ? (latest.revision ?? 0) + 1 : (latest.revision ?? 0);

        useAppStore.getState().setDocument({
          title: resolvedTitle,
          content: diskText,
          revision: targetRev,
          sourceRevision: targetRev,
          draftRevision: Math.max(latest.draftRevision ?? 0, targetRev),
          isDirty: false,
          lastSavedAt: nowFormatted,
          localLastModified: diskFile.lastModified,
          lastModifiedAt: diskFile.lastModified,
          fileHandle: handle,
        });
        useAppStore.getState().setSyncStatus('saved');

        const afterUpdate = useAppStore.getState().document;
        if (afterUpdate) {
          const updatedList = await saveRecentDocument({ ...afterUpdate, fileHandle: handle }, 'sync');
          useAppStore.setState({ recentDocuments: updatedList });
        }

        return {
          status: 'ok',
          message: hadChanges
            ? 'Sincronizado: alterações externas carregadas do arquivo local!'
            : 'Arquivo local já está sincronizado!',
          sourceRevision: targetRev,
        };
      }

      return {
        status: 'ok',
        message: 'Arquivo local sincronizado!',
        sourceRevision: revisionAtStart,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        useAppStore.getState().setSyncStatus('idle');
        return { status: 'cancelled' };
      }
      useAppStore.getState().setSyncStatus('error');
      return {
        status: 'error',
        message: err?.message || 'Não foi possível ler o arquivo local.',
      };
    }
  }

  private async pushToLocalHandle(
    doc: DocumentState,
    handle: any,
    docIdAtStart: string | undefined,
    revisionAtStart: number,
    contentToSave: string,
    nowFormatted: string
  ): Promise<SaveResult> {
    try {
      // Detecção de alteração externa antes de gravar
      if (typeof handle.getFile === 'function') {
        try {
          const existingFile = await handle.getFile();
          if (doc.localLastModified && existingFile && existingFile.lastModified > doc.localLastModified + 1000) {
            const freshExternalContent = await existingFile.text();
            await saveRecentDocument({ ...doc, fileHandle: handle }, 'conflict');
            useAppStore.getState().setCloudConflict({
              cloudModified: new Date(existingFile.lastModified).toISOString(),
              cloudContent: freshExternalContent,
            });
            return {
              status: 'conflict',
              message: 'Conflito: o arquivo foi alterado fora do navegador por outro aplicativo.',
            };
          }
        } catch {
          // Se falhou ao inspecionar o arquivo antes de gravar, prossegue com createWritable
        }
      }

      useAppStore.getState().setSyncStatus('saving');
      const preSyncSnapshot = saveRecentDocument({ ...doc, fileHandle: handle }, 'sync').catch(() => []);

      const writable = await handle.createWritable();
      await writable.write(contentToSave);
      await writable.close();

      await preSyncSnapshot;

      let newLocalModified = Date.now();
      if (typeof handle.getFile === 'function') {
        try {
          const latestFile = await handle.getFile();
          if (latestFile) newLocalModified = latestFile.lastModified;
        } catch {
          // ignore
        }
      }

      const latest = useAppStore.getState().document;
      if (latest && latest.docId === docIdAtStart) {
        const isStillDirty = (latest.revision ?? 0) > revisionAtStart || hasPendingBridgeChanges();
        useAppStore.getState().setDocument({
          sourceRevision: revisionAtStart,
          draftRevision: Math.max(latest.draftRevision ?? 0, revisionAtStart),
          isDirty: isStillDirty,
          lastSavedAt: nowFormatted,
          localLastModified: newLocalModified,
          lastModifiedAt: newLocalModified,
          fileHandle: handle,
        });
        useAppStore.getState().setSyncStatus(isStillDirty ? 'idle' : 'saved');

        const afterUpdate = useAppStore.getState().document;
        if (afterUpdate) {
          const updatedList = await saveRecentDocument({ ...afterUpdate, fileHandle: handle }, 'sync');
          useAppStore.setState({ recentDocuments: updatedList });
        }
      }

      return {
        status: 'ok',
        message: 'Sincronizado com o arquivo local!',
        sourceRevision: revisionAtStart,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        useAppStore.getState().setSyncStatus('idle');
        return { status: 'cancelled' };
      }
      useAppStore.getState().setSyncStatus('error');
      return {
        status: 'error',
        message: err?.message || 'Não foi possível gravar no arquivo local.',
      };
    }
  }
}

export const saveCoordinator = new SaveCoordinator();
