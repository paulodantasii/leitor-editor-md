import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { getCloudProvider } from '../../services/cloud/cloudRegistry';
import { getCloudDocId, getCloudProviderLabel, getCloudRef, isCloudProviderEnabled, withCloudRef } from '../../services/cloud/cloudRef';
import { isCloudError } from '../../services/cloud/cloudTypes';
import { computeNextAvailableFileName, normalizeMarkdownFileName } from '../../services/cloud/cloudUtils';
import { saveActiveDocument } from '../../services/documentSaveService';
import { saveRecentDocument, deleteRecentDocument } from '../../services/recentDocumentsService';
import { CloudItem, CloudProviderId, DocumentState } from '../../types';
import { UnsavedChangesModal } from './UnsavedChangesModal';
import { CloudItemRow } from './CloudItemRow';
import {
  CloudBrowserToolbar,
  CloudClipboardState,
  CloudSortOption,
} from './CloudBrowserToolbar';
import { ModalBackButton, ModalCloseButton } from '../ui/ModalNavButtons';
import {
  X,
  Cloud,
  HardDrive,
  LogIn,
  RefreshCw,
  UploadCloud,
  Settings,
  Save,
  AlertCircle,
} from 'lucide-react';

type FolderCrumb = { id?: string; name: string };

export const CloudBrowserModal: React.FC = () => {
  const {
    isOneDriveModalOpen,
    isGoogleDriveModalOpen,
    cloudModalProvider,
    oneDriveModalMode,
    oneDriveSuccessAction,
    setOneDriveSuccessAction,
    setIsCloudModalOpen,
    closeDocument,
    cloudAccounts,
    cloudAuthStatus,
    preferences,
    setCloudAccount,
    setCloudAuthStatus,
    currentDoc,
    setDocument,
    tabs,
    openTab,
    setSyncStatus,
    setSyncNotification,
    setFileHandle,
    syncCloudFileRenamed,
    detachDeletedCloudItems,
    modalHistory,
    navigateToModal,
    goBackModal,
    closeAllModals,
  } = useAppStore(
    useShallow((state) => ({
      isOneDriveModalOpen: state.isOneDriveModalOpen,
      isGoogleDriveModalOpen: state.isGoogleDriveModalOpen,
      cloudModalProvider: state.cloudModalProvider,
      oneDriveModalMode: state.oneDriveModalMode,
      oneDriveSuccessAction: state.oneDriveSuccessAction,
      setOneDriveSuccessAction: state.setOneDriveSuccessAction,
      setIsCloudModalOpen: state.setIsCloudModalOpen,
      closeDocument: state.closeDocument,
      cloudAccounts: state.cloudAccounts,
      cloudAuthStatus: state.cloudAuthStatus,
      preferences: state.preferences,
      setCloudAccount: state.setCloudAccount,
      setCloudAuthStatus: state.setCloudAuthStatus,
      currentDoc: state.document,
      setDocument: state.setDocument,
      tabs: state.tabs,
      openTab: state.openTab,
      setSyncStatus: state.setSyncStatus,
      setSyncNotification: state.setSyncNotification,
      setFileHandle: state.setFileHandle,
      syncCloudFileRenamed: state.syncCloudFileRenamed,
      detachDeletedCloudItems: state.detachDeletedCloudItems,
      modalHistory: state.modalHistory,
      navigateToModal: state.navigateToModal,
      goBackModal: state.goBackModal,
      closeAllModals: state.closeAllModals,
    }))
  );

  const isOpen = isOneDriveModalOpen || isGoogleDriveModalOpen;
  const activeProvider: CloudProviderId = isGoogleDriveModalOpen
    ? 'googledrive'
    : isOneDriveModalOpen
    ? 'onedrive'
    : cloudModalProvider;

  const adapter = getCloudProvider(activeProvider);
  const providerLabel = getCloudProviderLabel(activeProvider);
  const activeAccount = cloudAccounts[activeProvider];
  const activeAuthStatus = cloudAuthStatus[activeProvider];
  const isConnected = Boolean(activeAccount && activeAuthStatus === 'connected');
  const isExpired = Boolean(activeAccount && activeAuthStatus === 'expired');

  const [items, setItems] = useState<CloudItem[]>([]);
  const [folderHistoryByProvider, setFolderHistoryByProvider] = useState<
    Record<CloudProviderId, FolderCrumb[]>
  >({
    googledrive: [{ name: 'Meu Drive' }],
    onedrive: [{ name: 'Raiz' }],
  });
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pendingFileToOpen, setPendingFileToOpen] = useState<CloudItem | null>(null);
  const [isUnsavedGuardOpen, setIsUnsavedGuardOpen] = useState(false);
  const [saveFileName, setSaveFileName] = useState('');

  const [sortOption, setSortOption] = useState<CloudSortOption>('name_asc');
  const [searchQuery, setSearchQuery] = useState('');
  const [globalSearchResults, setGlobalSearchResults] = useState<CloudItem[] | null>(null);
  const [isSearchingGlobal, setIsSearchingGlobal] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingItemId, setRenamingItemId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isBatchDeletingConfirm, setIsBatchDeletingConfirm] = useState(false);
  const [clipboardState, setClipboardState] = useState<CloudClipboardState | null>(null);

  const newFolderInputRef = useRef<HTMLInputElement>(null);

  const folderHistory = folderHistoryByProvider[activeProvider];
  const currentFolderId = folderHistory[folderHistory.length - 1]?.id;

  // Reset transiente ao abrir modal ou trocar de provedor
  useEffect(() => {
    if (!isOpen) return;
    if (oneDriveModalMode === 'save_as') {
      setSaveFileName(currentDoc?.title || 'Sem Título.md');
    }
    setErrorMsg(null);
    setSelectedIds(new Set());
    setRenamingItemId(null);
    setConfirmDeleteId(null);
    setIsBatchDeletingConfirm(false);
    setIsCreatingFolder(false);
    setNewFolderName('');
    setClipboardState(null);
    setSearchQuery('');
    setGlobalSearchResults(null);
  }, [isOpen, activeProvider, oneDriveModalMode, currentDoc?.title]);

  useEffect(() => {
    if (isCreatingFolder) {
      setTimeout(() => newFolderInputRef.current?.focus(), 50);
    }
  }, [isCreatingFolder]);

  // Atalho Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isCreatingFolder) {
          setIsCreatingFolder(false);
        } else if (renamingItemId) {
          setRenamingItemId(null);
        } else if (confirmDeleteId) {
          setConfirmDeleteId(null);
        } else if (isBatchDeletingConfirm) {
          setIsBatchDeletingConfirm(false);
        } else if (clipboardState) {
          setClipboardState(null);
        } else if (globalSearchResults !== null) {
          setGlobalSearchResults(null);
          setSearchQuery('');
        } else if (modalHistory.length > 0) {
          goBackModal();
        } else {
          closeAllModals();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isOpen,
    isCreatingFolder,
    renamingItemId,
    confirmDeleteId,
    isBatchDeletingConfirm,
    clipboardState,
    globalSearchResults,
    modalHistory.length,
    goBackModal,
    closeAllModals,
  ]);

  const handleProviderError = useCallback(
    (err: any, fallback: string) => {
      if (err?.message === 'CLIENT_ID_REQUIRED' || (isCloudError(err) && err.code === 'CLIENT_ID_REQUIRED')) {
        setErrorMsg(
          activeProvider === 'googledrive'
            ? 'Configure o Client ID do Google Cloud nas Configurações para conectar ao Google Drive.'
            : 'Configure o Client ID do Microsoft Azure nas Configurações para conectar ao OneDrive.'
        );
        return;
      }
      if (isCloudError(err) && err.code === 'AUTH_REQUIRED') {
        setCloudAuthStatus(activeProvider, 'expired');
        setErrorMsg(err.message || `Sessão expirada no ${providerLabel}. Clique em Reconectar.`);
        return;
      }
      if (isCloudError(err) && err.code === 'CANCELLED') {
        return;
      }
      setErrorMsg(err?.message || fallback);
    },
    [activeProvider, providerLabel, setCloudAuthStatus]
  );

  const loadFolder = useCallback(
    async (folderId?: string) => {
      setIsLoading(true);
      setErrorMsg(null);
      setSelectedIds(new Set());
      setRenamingItemId(null);
      setConfirmDeleteId(null);
      try {
        const folderItems = await adapter.listItems(folderId);
        setItems(folderItems);
        setCloudAuthStatus(activeProvider, 'connected');
      } catch (err: any) {
        handleProviderError(err, `Erro ao carregar pasta do ${providerLabel}.`);
      } finally {
        setIsLoading(false);
      }
    },
    [adapter, activeProvider, providerLabel, handleProviderError, setCloudAuthStatus]
  );

  useEffect(() => {
    if (isOpen && isConnected && globalSearchResults === null) {
      loadFolder(currentFolderId);
    } else if (isOpen && !isConnected) {
      setItems([]);
    }
  }, [isOpen, isConnected, activeProvider, currentFolderId, globalSearchResults, loadFolder]);

  const openItemIds = useMemo(() => {
    const ids = new Set<string>();
    const activeRef = getCloudRef(currentDoc);
    if (activeRef && activeRef.provider === activeProvider) {
      ids.add(activeRef.itemId);
    }
    tabs.forEach((t) => {
      const ref = getCloudRef(t);
      if (ref && ref.provider === activeProvider) {
        ids.add(ref.itemId);
      }
    });
    return ids;
  }, [currentDoc, tabs, activeProvider]);

  const { isNameCollision, previewResolvedName } = useMemo(() => {
    if (oneDriveModalMode !== 'save_as' || !saveFileName.trim()) {
      return { isNameCollision: false, previewResolvedName: '' };
    }
    const normalized = normalizeMarkdownFileName(saveFileName);
    const existingNames = items.filter((i) => !i.folder).map((i) => i.name);
    const hasCollision = existingNames.some((n) => n.toLowerCase() === normalized.toLowerCase());
    const resolved = hasCollision ? computeNextAvailableFileName(normalized, existingNames) : normalized;
    return { isNameCollision: hasCollision, previewResolvedName: resolved };
  }, [oneDriveModalMode, saveFileName, items]);

  const displayedItems = useMemo(() => {
    let source = globalSearchResults !== null ? globalSearchResults : items;
    if (globalSearchResults === null && searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      source = source.filter((i) => i.name.toLowerCase().includes(q));
    }

    const folders = source.filter((i) => Boolean(i.folder));
    const files = source.filter((i) => !i.folder);

    const sortFn = (a: CloudItem, b: CloudItem) => {
      if (sortOption === 'name_asc') {
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      }
      if (sortOption === 'name_desc') {
        return b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' });
      }
      return new Date(b.lastModifiedDateTime).getTime() - new Date(a.lastModifiedDateTime).getTime();
    };

    folders.sort(sortFn);
    files.sort(sortFn);
    return [...folders, ...files];
  }, [items, globalSearchResults, searchQuery, sortOption]);

  if (!isOpen) return null;

  const isGoogleEnabled = isCloudProviderEnabled(preferences, cloudAccounts, 'googledrive');
  const isOneDriveEnabled = isCloudProviderEnabled(preferences, cloudAccounts, 'onedrive');
  const showProviderSwitch = isGoogleEnabled && isOneDriveEnabled;

  const handleSwitchProvider = (nextProvider: CloudProviderId) => {
    if (nextProvider === activeProvider) return;
    if (!isCloudProviderEnabled(preferences, cloudAccounts, nextProvider)) return;
    setIsCloudModalOpen(true, nextProvider, oneDriveModalMode, oneDriveSuccessAction);
  };

  const handleLoginOrReconnect = async (isReconnectFlow: boolean) => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const profile = isReconnectFlow ? await adapter.reconnect() : await adapter.login();
      if (profile || isReconnectFlow) {
        setCloudAccount(activeProvider, profile || activeAccount, 'connected');
        await loadFolder(currentFolderId);
      }
    } catch (err: any) {
      handleProviderError(err, `Falha na autenticação com ${providerLabel}.`);
    } finally {
      setIsLoading(false);
    }
  };

  const handleOpenFolder = (folder: CloudItem) => {
    setGlobalSearchResults(null);
    setSearchQuery('');
    setFolderHistoryByProvider((prev) => ({
      ...prev,
      [activeProvider]: [...prev[activeProvider], { id: folder.id, name: folder.name }],
    }));
  };

  const handleNavigateBreadcrumb = (index: number) => {
    setGlobalSearchResults(null);
    setSearchQuery('');
    setFolderHistoryByProvider((prev) => ({
      ...prev,
      [activeProvider]: prev[activeProvider].slice(0, index + 1),
    }));
  };

  const doOpenFile = async (file: CloudItem) => {
    setIsLoading(true);
    try {
      const [rawText, freshMeta] = await Promise.all([
        adapter.downloadFile(file.id),
        adapter.getItemMetadata(file.id).catch(() => null),
      ]);

      openTab(
        {
          title: freshMeta?.name || file.name,
          content: rawText,
          ...withCloudRef(activeProvider, file.id),
          lastSavedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          isDirty: false,
          cloudLastModified: freshMeta?.lastModifiedDateTime || file.lastModifiedDateTime,
          cloudETag: freshMeta?.eTag ?? file.eTag ?? null,
          docId: getCloudDocId(activeProvider, file.id),
        },
        null
      );

      const openedDoc = useAppStore.getState().document;
      if (openedDoc) {
        void saveRecentDocument(openedDoc, 'open');
      }

      setSyncStatus('saved');
      closeAllModals();
    } catch (err: any) {
      handleProviderError(err, `Erro ao abrir arquivo do ${providerLabel}.`);
    } finally {
      setIsLoading(false);
    }
  };

  const handleOpenFile = (file: CloudItem) => {
    if (oneDriveModalMode === 'save_as') {
      setSaveFileName(file.name);
      return;
    }
    void doOpenFile(file);
  };

  const handleConfirmDiscardFromGuard = () => {
    const file = pendingFileToOpen;
    setPendingFileToOpen(null);
    setIsUnsavedGuardOpen(false);
    if (file) {
      void doOpenFile(file);
    }
  };

  const handleConfirmSaveFromGuard = async () => {
    const file = pendingFileToOpen;
    setIsLoading(true);
    const result = await saveActiveDocument();
    setIsLoading(false);

    if (result.status !== 'saved') {
      setPendingFileToOpen(null);
      setIsUnsavedGuardOpen(false);
      if (result.status === 'error') {
        setErrorMsg(`Não foi possível salvar o documento atual; o novo arquivo não foi aberto. ${result.message || ''}`.trim());
      }
      return;
    }

    setPendingFileToOpen(null);
    setIsUnsavedGuardOpen(false);
    if (file) {
      void doOpenFile(file);
    }
  };

  const handleSaveCurrentToCloud = async () => {
    if (!getCloudRef(currentDoc)) {
      setErrorMsg(`Este documento ainda não foi associado a um arquivo na nuvem.`);
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);
    const result = await saveActiveDocument();
    setIsLoading(false);

    if (result.status === 'saved') {
      closeAllModals();
    } else if (result.status === 'error') {
      setErrorMsg(result.message || `Erro ao salvar documento no ${providerLabel}.`);
    }
  };

  const handleSaveAsConfirm = async () => {
    if (!currentDoc) {
      setErrorMsg('Nenhum documento ativo para salvar.');
      return;
    }
    if (!saveFileName.trim()) {
      setErrorMsg('Por favor, informe um nome para o arquivo.');
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);

    try {
      const existingNames = items.filter((i) => !i.folder).map((i) => i.name);
      const createdItem = await adapter.createFile(
        currentFolderId,
        saveFileName,
        currentDoc.content || '',
        existingNames
      );

      const oldDocId = currentDoc.docId;
      if (oldDocId && !getCloudRef(currentDoc)) {
        await deleteRecentDocument(`draft:${oldDocId}`).catch(() => {});
      }

      const nowFormatted = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const updatedDoc: DocumentState = {
        ...currentDoc,
        title: createdItem.name,
        ...withCloudRef(activeProvider, createdItem.id),
        cloudETag: createdItem.eTag || null,
        cloudLastModified: createdItem.lastModifiedDateTime,
        lastSavedAt: nowFormatted,
        isDirty: false,
        sourceRevision: currentDoc.revision ?? 0,
        draftRevision: currentDoc.revision ?? 0,
        docId: getCloudDocId(activeProvider, createdItem.id),
        fileHandle: null,
      };

      setFileHandle(null);
      setDocument(updatedDoc);
      setSyncStatus('saved');

      await saveRecentDocument({ ...updatedDoc }, 'sync');
      closeAllModals();

      if (oneDriveSuccessAction === 'close') {
        setOneDriveSuccessAction(null);
        closeDocument();
        setSyncNotification(`Salvo como "${createdItem.name}" e fechado.`);
      } else {
        setSyncNotification(`Salvo no ${providerLabel} como "${createdItem.name}"!`);
      }
    } catch (err: any) {
      handleProviderError(err, `Erro ao criar arquivo no ${providerLabel}.`);
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirmCreateFolder = async () => {
    if (!newFolderName.trim()) return;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      await adapter.createFolder(currentFolderId, newFolderName);
      setIsCreatingFolder(false);
      setNewFolderName('');
      await loadFolder(currentFolderId);
    } catch (err: any) {
      handleProviderError(err, 'Erro ao criar pasta.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleStartRename = (item: CloudItem) => {
    setRenamingItemId(item.id);
    setRenameValue(item.name);
    setConfirmDeleteId(null);
  };

  const handleConfirmRename = async (item: CloudItem) => {
    if (!renameValue.trim() || renameValue === item.name) {
      setRenamingItemId(null);
      return;
    }
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const renamed = await adapter.renameItem(item.id, renameValue, Boolean(item.folder));
      setRenamingItemId(null);
      if (!item.folder) {
        await syncCloudFileRenamed(activeProvider, item.id, renamed);
      }
      await loadFolder(currentFolderId);
    } catch (err: any) {
      handleProviderError(err, 'Erro ao renomear.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirmDelete = async (item: CloudItem) => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      await adapter.deleteItem(item.id);
      setConfirmDeleteId(null);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
      if (!item.folder) {
        await detachDeletedCloudItems(activeProvider, [item.id]);
      }
      await loadFolder(currentFolderId);
    } catch (err: any) {
      handleProviderError(err, 'Erro ao excluir item.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirmBatchDelete = async () => {
    if (selectedIds.size === 0) return;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const ids = Array.from(selectedIds);
      const res = await adapter.deleteItemsBatch(ids);
      setIsBatchDeletingConfirm(false);
      setSelectedIds(new Set());
      if (res.succeeded.length > 0) {
        await detachDeletedCloudItems(activeProvider, res.succeeded);
      }
      if (res.failed.length > 0) {
        setErrorMsg(`Não foi possível excluir ${res.failed.length} item(ns).`);
      }
      await loadFolder(currentFolderId);
    } catch (err: any) {
      handleProviderError(err, 'Erro na exclusão em lote.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDuplicateFile = async (item: CloudItem) => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const existingNames = items.map((i) => i.name);
      await adapter.copyFile(item.id, item.name, currentFolderId, existingNames);
      await loadFolder(currentFolderId);
    } catch (err: any) {
      handleProviderError(err, 'Erro ao duplicar arquivo.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleExecuteClipboard = async () => {
    if (!clipboardState || clipboardState.items.length === 0) return;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      if (clipboardState.mode === 'move') {
        const ids = clipboardState.items.map((i) => i.id);
        const res = await adapter.moveItemsBatch(ids, currentFolderId);
        if (res.failed.length > 0) {
          setErrorMsg(`Erro ao mover ${res.failed.length} item(ns): ${res.failed[0].error}`);
        }
      } else {
        const fileItems = clipboardState.items
          .filter((i) => !i.folder)
          .map((i) => ({ id: i.id, name: i.name }));
        const existingNames = items.map((i) => i.name);
        const res = await adapter.copyFilesBatch(fileItems, currentFolderId, existingNames);
        if (res.failed.length > 0) {
          setErrorMsg(`Erro ao copiar ${res.failed.length} arquivo(s): ${res.failed[0].error}`);
        }
      }
      setClipboardState(null);
      setSelectedIds(new Set());
      await loadFolder(currentFolderId);
    } catch (err: any) {
      handleProviderError(err, 'Erro ao transferir itens.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleTriggerGlobalSearch = async () => {
    const q = searchQuery.trim();
    if (!q) return;
    setIsSearchingGlobal(true);
    setErrorMsg(null);
    try {
      const results = await adapter.searchItems(q);
      setGlobalSearchResults(results);
    } catch (err: any) {
      handleProviderError(err, `Falha na pesquisa do ${providerLabel}.`);
    } finally {
      setIsSearchingGlobal(false);
    }
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAllToggle = () => {
    if (selectedIds.size === displayedItems.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(displayedItems.map((i) => i.id)));
    }
  };

  const isSaveAs = oneDriveModalMode === 'save_as';
  const currentDocRef = getCloudRef(currentDoc);
  const canOverwriteCurrent = Boolean(
    currentDocRef && currentDocRef.provider === activeProvider && isConnected
  );
  const showFooter = (isSaveAs && isConnected) || canOverwriteCurrent;
  const isGoogle = activeProvider === 'googledrive';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      onClick={() => closeAllModals()}
    >
      <div
        className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 w-full max-w-[min(94vw,1280px)] p-4 sm:p-5 space-y-3 animate-in fade-in zoom-in-95 max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho com Seletor de Provedor */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-700 pb-2.5">
          <div className="flex items-center gap-2 min-w-0">
            {modalHistory.length > 0 && (
              <ModalBackButton onClick={() => goBackModal()} title="Voltar" />
            )}
            {isGoogle ? (
              <HardDrive className="w-5 h-5 text-emerald-500 shrink-0" />
            ) : (
              <Cloud className="w-5 h-5 text-sky-500 shrink-0" />
            )}
            <h3 className="text-base sm:text-lg font-bold text-slate-800 dark:text-slate-100 truncate">
              {isSaveAs ? `Salvar no ${providerLabel}` : providerLabel}
            </h3>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* Switch rápido Google Drive | OneDrive */}
            {showProviderSwitch && (
              <div
                role="group"
                aria-label="Selecionar serviço em nuvem"
                className="p-0.5 bg-slate-100 dark:bg-slate-900/70 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center text-[11px] font-semibold"
              >
                <button
                  type="button"
                  onClick={() => handleSwitchProvider('googledrive')}
                  className={`px-2 py-1 rounded-md transition-all cursor-pointer ${
                    isGoogle
                      ? 'bg-white dark:bg-slate-700 text-emerald-600 dark:text-emerald-400 shadow-xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                  }`}
                >
                  Google Drive
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchProvider('onedrive')}
                  className={`px-2 py-1 rounded-md transition-all cursor-pointer ${
                    !isGoogle
                      ? 'bg-white dark:bg-slate-700 text-sky-600 dark:text-sky-400 shadow-xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                  }`}
                >
                  OneDrive
                </button>
              </div>
            )}

            <button
              onClick={() => navigateToModal({ modal: 'settings' })}
              title={`Configurar Client ID (${providerLabel})`}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
            >
              <Settings className="w-4 h-4" />
            </button>
            <ModalCloseButton onClick={() => closeAllModals()} />
          </div>
        </div>

        {/* Card de Autenticação (Desconectado ou Sessão Expirada) */}
        {(!activeAccount || isExpired) && (
          <div className="bg-slate-50 dark:bg-slate-900/60 p-4 rounded-xl flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isExpired
                ? `A sessão de ${activeAccount?.email || providerLabel} expirou. Reconecte em um clique para continuar.`
                : isGoogle
                ? 'Conecte sua conta Google para acessar, criar e sincronizar documentos no Google Drive.'
                : 'Conecte sua conta Microsoft para acessar, criar e sincronizar documentos no OneDrive.'}
            </p>
            <button
              type="button"
              onClick={() => handleLoginOrReconnect(isExpired)}
              disabled={isLoading}
              className={`px-4 py-2 rounded-xl text-xs font-semibold text-white shadow-sm flex items-center gap-1.5 transition-all cursor-pointer shrink-0 ${
                isExpired
                  ? 'bg-amber-500 hover:bg-amber-600'
                  : isGoogle
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-sky-600 hover:bg-sky-700'
              }`}
            >
              <LogIn className="w-4 h-4" />
              {isExpired ? `Reconectar ${providerLabel}` : `Conectar ${providerLabel}`}
            </button>
          </div>
        )}

        {/* Notificação de Erro */}
        {errorMsg && (
          <div className="bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 rounded-xl p-2.5 text-xs text-red-700 dark:text-red-300 flex items-center justify-between">
            <span className="flex items-center gap-1.5 min-w-0 truncate">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span className="truncate">{errorMsg}</span>
            </span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="p-1 text-red-500 hover:text-red-700 shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Explorador de Arquivos */}
        {isConnected && (
          <div className="flex-1 overflow-hidden flex flex-col border border-slate-200 dark:border-slate-700 rounded-xl min-h-[280px]">
            <CloudBrowserToolbar
              providerLabel={providerLabel}
              folderHistory={folderHistory}
              globalSearchResults={globalSearchResults}
              searchQuery={searchQuery}
              isSearchingGlobal={isSearchingGlobal}
              sortOption={sortOption}
              isLoading={isLoading}
              displayedCount={displayedItems.length}
              selectedIds={selectedIds}
              clipboardState={clipboardState}
              isBatchDeletingConfirm={isBatchDeletingConfirm}
              isCreatingFolder={isCreatingFolder}
              newFolderName={newFolderName}
              newFolderInputRef={newFolderInputRef}
              onNavigateBreadcrumb={handleNavigateBreadcrumb}
              onClearGlobalSearch={() => {
                setGlobalSearchResults(null);
                setSearchQuery('');
              }}
              onStartCreateFolder={() => setIsCreatingFolder(true)}
              onSortChange={setSortOption}
              onRefresh={() => loadFolder(currentFolderId)}
              onSelectAllToggle={handleSelectAllToggle}
              onSearchQueryChange={setSearchQuery}
              onTriggerGlobalSearch={handleTriggerGlobalSearch}
              onExecuteClipboard={handleExecuteClipboard}
              onCancelClipboard={() => setClipboardState(null)}
              onStartBatchMove={() => {
                const selectedItems = displayedItems.filter((i) => selectedIds.has(i.id));
                setClipboardState({ mode: 'move', items: selectedItems });
              }}
              onStartBatchCopy={() => {
                const selectedFileItems = displayedItems.filter(
                  (i) => selectedIds.has(i.id) && !i.folder
                );
                if (selectedFileItems.length === 0) {
                  setErrorMsg('Apenas arquivos podem ser copiados.');
                  return;
                }
                setClipboardState({ mode: 'copy', items: selectedFileItems });
              }}
              onRequestBatchDelete={() => setIsBatchDeletingConfirm(true)}
              onConfirmBatchDelete={handleConfirmBatchDelete}
              onCancelBatchDelete={() => setIsBatchDeletingConfirm(false)}
              onClearSelection={() => setSelectedIds(new Set())}
              onNewFolderNameChange={setNewFolderName}
              onConfirmCreateFolder={handleConfirmCreateFolder}
              onCancelCreateFolder={() => {
                setIsCreatingFolder(false);
                setNewFolderName('');
              }}
            />

            <div className="overflow-y-auto p-1.5 space-y-0.5 h-[55vh]">
              {isLoading && displayedItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-slate-400 gap-2">
                  <RefreshCw className={`w-6 h-6 animate-spin ${isGoogle ? 'text-emerald-500' : 'text-sky-500'}`} />
                  <span className="text-xs">Carregando itens do {providerLabel}...</span>
                </div>
              ) : displayedItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-slate-400 text-xs">
                  {searchQuery.trim()
                    ? 'Nenhum resultado encontrado para a busca.'
                    : isSaveAs
                    ? 'Esta pasta está vazia. Você pode salvar seu arquivo diretamente aqui.'
                    : 'Nenhum arquivo ou pasta encontrado neste local.'}
                </div>
              ) : (
                displayedItems.map((item) => (
                  <CloudItemRow
                    key={item.id}
                    item={item}
                    provider={activeProvider}
                    isSelected={selectedIds.has(item.id)}
                    isSaveAs={isSaveAs}
                    isHighlightedSaveTarget={
                      isSaveAs && !item.folder && saveFileName.toLowerCase() === item.name.toLowerCase()
                    }
                    isOpenInEditor={openItemIds.has(item.id)}
                    isRenaming={renamingItemId === item.id}
                    renameValue={renameValue}
                    isConfirmingDelete={confirmDeleteId === item.id}
                    disabled={isLoading}
                    showParentPath={globalSearchResults !== null}
                    onToggleSelect={handleToggleSelect}
                    onPrimaryClick={(target) =>
                      target.folder ? handleOpenFolder(target) : handleOpenFile(target)
                    }
                    onStartRename={handleStartRename}
                    onRenameChange={setRenameValue}
                    onConfirmRename={handleConfirmRename}
                    onCancelRename={() => setRenamingItemId(null)}
                    onStartDelete={(target) => {
                      setConfirmDeleteId(target.id);
                      setRenamingItemId(null);
                    }}
                    onConfirmDelete={handleConfirmDelete}
                    onCancelDelete={() => setConfirmDeleteId(null)}
                    onStartMoveSingle={(target) => setClipboardState({ mode: 'move', items: [target] })}
                    onDuplicateFile={handleDuplicateFile}
                  />
                ))
              )}
            </div>
          </div>
        )}

        {/* Input de Nome no Modo Salvar Como */}
        {isSaveAs && isConnected && (
          <div className="bg-slate-50 dark:bg-slate-900/60 p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
              <label htmlFor="cloud-filename-input">Nome do arquivo:</label>
              {isNameCollision ? (
                <span className="text-[11px] text-amber-600 dark:text-amber-400 font-normal truncate max-w-full">
                  Arquivo existente nesta pasta. Será salvo como: <b>{previewResolvedName}</b>
                </span>
              ) : (
                previewResolvedName &&
                previewResolvedName !== saveFileName && (
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 font-normal">
                    Será salvo como: <b>{previewResolvedName}</b>
                  </span>
                )
              )}
            </div>
            <input
              id="cloud-filename-input"
              type="text"
              value={saveFileName}
              onChange={(e) => setSaveFileName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSaveAsConfirm();
                }
              }}
              placeholder="Ex: Minhas Anotações.md"
              className="w-full h-8 px-3 text-xs rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 focus:outline-none focus:ring-1 focus:ring-sky-500 text-slate-800 dark:text-slate-100"
            />
          </div>
        )}

        {showFooter && (
          <div className="flex items-center justify-end pt-1">
            {isSaveAs ? (
              <button
                type="button"
                onClick={handleSaveAsConfirm}
                disabled={isLoading || !saveFileName.trim()}
                className={`px-4 py-2 rounded-xl text-xs font-bold disabled:opacity-50 text-white shadow-sm flex items-center gap-1.5 transition-all cursor-pointer ml-auto ${
                  isGoogle ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-sky-600 hover:bg-sky-700'
                }`}
              >
                <Save className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                {isLoading ? 'Salvando...' : 'Salvar Aqui'}
              </button>
            ) : (
              canOverwriteCurrent && (
                <button
                  type="button"
                  onClick={handleSaveCurrentToCloud}
                  disabled={isLoading}
                  className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm flex items-center gap-1.5 transition-all cursor-pointer ml-auto"
                >
                  <UploadCloud className="w-3.5 h-3.5" /> Sobrescrever na Nuvem
                </button>
              )
            )}
          </div>
        )}

        <UnsavedChangesModal
          isOpen={isUnsavedGuardOpen}
          onClose={() => {
            setIsUnsavedGuardOpen(false);
            setPendingFileToOpen(null);
          }}
          onConfirmDiscard={handleConfirmDiscardFromGuard}
          onConfirmSaveAndProceed={handleConfirmSaveFromGuard}
          documentTitle={currentDoc?.title || ''}
          actionType="open_onedrive"
        />
      </div>
    </div>
  );
};
