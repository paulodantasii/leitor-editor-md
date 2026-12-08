import { create } from 'zustand';
import {
  UserPreferences,
  HighlightColor,
  SyncStatus,
  DocumentState,
  UserProfile,
  RecentDocumentItem,
  TabItem,
  TabGroup,
  OneDriveItem,
  CloudItem,
  CloudProviderId,
  CloudAuthStatus,
} from '../types';
import {
  loadUserPreferences,
  saveUserPreferences,
  loadLocalDocument,
  saveLocalDocument,
  clearLocalDocument,
  saveOpenTabsSession,
  loadOpenTabsSession,
  clearOpenTabsSession,
} from '../services/storage';
import {
  getRecentDocuments,
  getDocumentFullData,
  getDocumentIdentifier,
  saveRecentDocument,
  deleteRecentDocument as deleteRecentFromDb,
  loadRecentDocumentWithCloudSync,
  cleanupBlankRecentDocuments,
} from '../services/recentDocumentsService';
import { isBlankUntitledDocument, isHomeTab, HOME_TAB_TITLE } from '../services/documentUtils';
import { flushPendingEditorContent, markBridgeClean } from '../services/editorContentBridge';
import { getCloudProvider } from '../services/cloud/cloudRegistry';
import {
  clearCloudRef,
  getCloudDocId,
  getCloudRef,
  isSameCloudRef,
  withCloudRef,
} from '../services/cloud/cloudRef';
import { hasValidThemeReloadSnapshot } from '../services/themeReloadSnapshot';

export type ModalHistoryEntry =
  | { modal: 'open_source' }
  | { modal: 'save_destination' }
  | { modal: 'onedrive'; mode: 'open' | 'save_as'; successAction?: 'close' | null }
  | { modal: 'googledrive'; mode: 'open' | 'save_as'; successAction?: 'close' | null }
  | { modal: 'settings' }
  | { modal: 'recent' }
  | { modal: 'install' };

interface AppState {
  // Preferences
  preferences: UserPreferences;
  setPreferences: (updater: Partial<UserPreferences> | ((prev: UserPreferences) => UserPreferences)) => void;

  // Tab Management
  tabs: TabItem[];
  activeTabId: string | null;
  tabGroups: TabGroup[];
  openTab: (doc: Partial<DocumentState> & { title: string; content?: string }, fileHandle?: any) => string;
  openHomeTab: () => string;
  switchTab: (tabId: string) => Promise<void>;
  closeTab: (tabId: string, forceWithoutSaving?: boolean) => void;
  renameTab: (tabId: string, newTitle: string) => void;
  reorderTabs: (sourceTabId: string, targetTabId: string, position?: 'before' | 'after', adoptTargetGroup?: boolean | 'ungroup') => void;
  moveTabGroup: (groupId: string, targetTabId: string, position?: 'before' | 'after') => void;
  createTabGroup: (tabIds: string[], options?: { title?: string; color?: HighlightColor }) => string;
  assignTabToGroup: (tabId: string, groupId: string | null) => void;
  updateTabGroup: (groupId: string, patch: Partial<Pick<TabGroup, 'title' | 'color' | 'collapsed'>>) => void;
  ungroupTabs: (groupId: string) => void;

  // Editor Modes
  isHighlightMode: boolean;
  setIsHighlightMode: (active: boolean) => void;
  toggleHighlightMode: () => void;
  activeHighlightColor: HighlightColor;
  setActiveHighlightColor: (color: HighlightColor) => void;
  isEditable: boolean;
  setIsEditable: (editable: boolean) => void;
  isSourceMode: boolean;
  setIsSourceMode: (active: boolean) => void;
  toggleSourceMode: () => void;

  // Search & Replace UI
  isSearchOpen: boolean;
  isReplaceExpanded: boolean;
  openSearch: (options?: { expandReplace?: boolean }) => void;
  closeSearch: () => void;
  toggleSearch: (expandReplace?: boolean) => void;
  setIsReplaceExpanded: (expanded: boolean) => void;

  // Document State
  document: DocumentState | null;
  setDocument: (doc: Partial<DocumentState>) => void;
  updateDocumentContent: (content: string) => void;
  markDocumentDirty: () => void;
  loadCachedDocument: () => Promise<void>;
  hydrateActiveDocumentFromDb: () => Promise<void>;
  createNewDocument: () => void;
  closeDocument: () => void;

  // Recent Documents (up to 30 files in cache)
  recentDocuments: RecentDocumentItem[];
  loadRecentDocuments: () => Promise<void>;
  openRecentDocument: (item: RecentDocumentItem) => Promise<{ success: boolean; updatedFromCloud: boolean; warning?: string }>;
  deleteRecentDocument: (id: string) => Promise<void>;

  // Highlights Counter
  highlightCount: number;
  setHighlightCount: (count: number) => void;

  // Sync & Cloud
  syncStatus: SyncStatus;
  setSyncStatus: (status: SyncStatus) => void;
  cloudAccounts: Record<CloudProviderId, UserProfile | null>;
  cloudAuthStatus: Record<CloudProviderId, CloudAuthStatus>;
  setCloudAccount: (provider: CloudProviderId, profile: UserProfile | null, authStatus?: CloudAuthStatus) => void;
  setCloudAuthStatus: (provider: CloudProviderId, status: CloudAuthStatus) => void;
  userProfile: UserProfile | null;
  setUserProfile: (profile: UserProfile | null) => void;
  syncNotification: string | null;
  setSyncNotification: (msg: string | null) => void;
  cloudConflict: { cloudModified: string; cloudContent: string; cloudETag?: string | null } | null;
  setCloudConflict: (conflict: { cloudModified: string; cloudContent: string; cloudETag?: string | null } | null) => void;
  syncCloudFileRenamed: (provider: CloudProviderId, itemId: string, updatedItem: CloudItem) => Promise<void>;
  detachDeletedCloudItems: (provider: CloudProviderId, deletedIds: string[]) => Promise<void>;
  syncOneDriveFileRenamed: (itemId: string, updatedItem: OneDriveItem) => Promise<void>;
  detachDeletedOneDriveItems: (deletedIds: string[]) => Promise<void>;

  // File Handle for Direct Overwrite Saving
  fileHandle: any | null;
  setFileHandle: (handle: any | null) => void;

  // Modals
  isOpenSourceModalOpen: boolean;
  setIsOpenSourceModalOpen: (open: boolean) => void;
  isOneDriveModalOpen: boolean;
  isGoogleDriveModalOpen: boolean;
  cloudModalProvider: CloudProviderId;
  oneDriveModalMode: 'open' | 'save_as';
  oneDriveSuccessAction: 'close' | null;
  setIsOneDriveModalOpen: (open: boolean, mode?: 'open' | 'save_as', successAction?: 'close' | null) => void;
  setIsCloudModalOpen: (
    open: boolean,
    provider?: CloudProviderId,
    mode?: 'open' | 'save_as',
    successAction?: 'close' | null
  ) => void;
  setOneDriveSuccessAction: (action: 'close' | null) => void;
  isSaveDestinationModalOpen: boolean;
  setIsSaveDestinationModalOpen: (open: boolean) => void;
  isSettingsModalOpen: boolean;
  setIsSettingsModalOpen: (open: boolean) => void;
  isRecentModalOpen: boolean;
  setIsRecentModalOpen: (open: boolean) => void;
  isInstallModalOpen: boolean;
  setIsInstallModalOpen: (open: boolean) => void;
  modalHistory: ModalHistoryEntry[];
  navigateToModal: (target: ModalHistoryEntry) => void;
  goBackModal: () => boolean;
  closeAllModals: () => void;
}

const initialPreferences = loadUserPreferences();

const pruneOrphanGroups = (tabs: TabItem[], groups: TabGroup[]): TabGroup[] => {
  const usedGroupIds = new Set(tabs.map((t) => t.groupId).filter(Boolean));
  return groups.filter((g) => usedGroupIds.has(g.id));
};

const normalizeGroupContiguity = (tabs: TabItem[]): TabItem[] => {
  const seenGroups = new Set<string>();
  const result: TabItem[] = [];

  for (const tab of tabs) {
    if (!tab.groupId) {
      result.push(tab);
      continue;
    }
    if (seenGroups.has(tab.groupId)) {
      continue;
    }
    seenGroups.add(tab.groupId);
    const groupMembers = tabs.filter((t) => t.groupId === tab.groupId);
    result.push(...groupMembers);
  }
  return result;
};

// Estado de visualização quando a aba ativa é a aba Início (sem documento)
const HOME_VIEW_STATE: Pick<
  AppState,
  | 'document'
  | 'fileHandle'
  | 'isEditable'
  | 'isSourceMode'
  | 'isHighlightMode'
  | 'isSearchOpen'
  | 'isReplaceExpanded'
  | 'highlightCount'
  | 'syncStatus'
  | 'syncNotification'
  | 'cloudConflict'
> = {
  document: null,
  fileHandle: null,
  isEditable: false,
  isSourceMode: false,
  isHighlightMode: false,
  isSearchOpen: false,
  isReplaceExpanded: false,
  highlightCount: 0,
  syncStatus: 'idle' as SyncStatus,
  syncNotification: null,
  cloudConflict: null,
};

const persistTabsSession = (activeTabId: string | null, tabs: TabItem[], groups: TabGroup[]) => {
  saveOpenTabsSession({
    activeTabId,
    tabs: tabs.map((t) => {
      const ref = getCloudRef(t);
      return {
        id: t.id,
        title: t.title,
        docId: t.docId,
        oneDriveItemId: ref?.provider === 'onedrive' ? ref.itemId : t.oneDriveItemId || null,
        cloudProvider: ref?.provider ?? null,
        cloudItemId: ref?.itemId ?? null,
        isDirty: t.isDirty,
        groupId: t.groupId ?? null,
        kind: t.kind ?? 'doc',
      };
    }),
    groups,
  });
};

const getInitialDoc = (allowBlank: boolean = false): DocumentState | null => {
  const cached = loadLocalDocument();
  // Ignora (e descarta) "Sem Título.md" em branco herdado de versões antigas,
  // exceto quando explicitamente preservado durante uma recarga de tema.
  if (cached && !allowBlank && isBlankUntitledDocument(cached)) {
    clearLocalDocument();
    return null;
  } else if (cached && (cached.content !== undefined || cached.title)) {
    const rev = cached.revision ?? (cached.isDirty ? 1 : 0);
    const srcRev = cached.sourceRevision ?? (cached.isDirty ? 0 : rev);
    const draftRev = cached.draftRevision ?? rev;
    return {
      ...cached,
      revision: rev,
      sourceRevision: srcRev,
      draftRevision: draftRev,
      isDirty: rev > srcRev,
      docId: cached.docId || 'doc-initial',
    };
  }
  return null;
};

const isThemeReload = hasValidThemeReloadSnapshot();

let savedSession: ReturnType<typeof loadOpenTabsSession> = null;
let initialDoc: DocumentState | null = null;
let initialTabs: TabItem[] = [];
let initialActiveTabId: string | null = null;
let initialTabGroups: TabGroup[] = [];

if (!isThemeReload) {
  clearLocalDocument();
  clearOpenTabsSession();
} else {
  savedSession = loadOpenTabsSession();
  const sessionActiveId = savedSession?.tabs?.length
    ? savedSession.activeTabId || savedSession.tabs[0].id
    : null;
  const isHomeSession = Boolean(
    sessionActiveId && savedSession?.tabs.find((t) => t.id === sessionActiveId)?.kind === 'home'
  );
  initialDoc = isHomeSession ? null : getInitialDoc(true);

  if (savedSession && savedSession.tabs && savedSession.tabs.length > 0) {
    initialActiveTabId = savedSession.activeTabId || savedSession.tabs[0].id;
    initialTabs = savedSession.tabs.map((t) => {
      const isCurActive = t.id === initialActiveTabId;
      const kind = t.kind ?? 'doc';
      return {
        id: t.id,
        kind,
        title: kind === 'home' ? HOME_TAB_TITLE : t.title,
        isDirty: t.isDirty,
        docId: t.docId,
        oneDriveItemId: t.oneDriveItemId,
        cloudProvider: t.cloudProvider ?? (t.oneDriveItemId ? 'onedrive' : null),
        cloudItemId: t.cloudItemId ?? t.oneDriveItemId ?? null,
        fileHandle: isCurActive && initialDoc ? initialDoc.fileHandle || null : null,
        groupId: t.groupId ?? null,
        snapshot: isCurActive && initialDoc ? initialDoc : undefined,
      };
    });
  } else if (initialDoc) {
    const tabId = 'tab-initial';
    initialTabs = [
      {
        id: tabId,
        title: initialDoc.title,
        isDirty: initialDoc.isDirty,
        docId: initialDoc.docId || 'doc-initial',
        oneDriveItemId: initialDoc.oneDriveItemId,
        cloudProvider: initialDoc.cloudProvider ?? (initialDoc.oneDriveItemId ? 'onedrive' : null),
        cloudItemId: initialDoc.cloudItemId ?? initialDoc.oneDriveItemId ?? null,
        fileHandle: initialDoc.fileHandle || null,
        groupId: null,
        snapshot: initialDoc,
      },
    ];
    initialActiveTabId = tabId;
  }

  initialTabGroups = savedSession?.groups ? pruneOrphanGroups(initialTabs, savedSession.groups) : [];
  initialTabs = normalizeGroupContiguity(initialTabs);
}

// Ao deixar um documento para ir à Home, garante que o rascunho local não se perca
// (o efeito de autosave cancela o timer pendente quando document vira null).
const persistDraftOnLeave = (
  doc: DocumentState | null,
  update: (list: RecentDocumentItem[]) => void
): void => {
  if (!doc || isBlankUntitledDocument(doc)) return;
  if (getCloudRef(doc) || doc.fileHandle) return; // fontes graváveis são tratadas pelo autosave/coordinator
  saveRecentDocument(doc)
    .then(update)
    .catch((err) => console.warn('Falha ao salvar rascunho ao ir para a tela inicial:', err));
};

export const useAppStore = create<AppState>((set, get) => ({
  // Preferences
  preferences: initialPreferences,
  setPreferences: (updater) => {
    set((state) => {
      const newPrefs = typeof updater === 'function' ? updater(state.preferences) : { ...state.preferences, ...updater };
      saveUserPreferences(newPrefs);
      return { preferences: newPrefs };
    });
  },

  // Tab Management
  tabs: initialTabs,
  activeTabId: initialActiveTabId,
  tabGroups: initialTabGroups,

  openTab: (doc, fileHandle) => {
    const state = get();
    const docCloudRef = getCloudRef(doc);

    // 1. Verifica se já existe aba aberta com o mesmo arquivo (Nuvem ou handle/docId idêntico)
    const existingTab = state.tabs.find((t) => {
      const tabCloudRef = getCloudRef(t);
      if (docCloudRef && tabCloudRef && isSameCloudRef(docCloudRef, tabCloudRef)) {
        return true;
      }
      if (doc.docId && t.docId && doc.docId === t.docId) {
        return true;
      }
      if (fileHandle && t.fileHandle && fileHandle === t.fileHandle) {
        return true;
      }
      if (fileHandle && t.fileHandle && fileHandle.name && t.fileHandle.name && fileHandle.name === t.fileHandle.name && doc.title === t.title) {
        return true;
      }
      return false;
    });

    if (existingTab) {
      get().switchTab(existingTab.id);
      get().setSyncNotification('Arquivo já está aberto nesta aba');
      return existingTab.id;
    }

    // 2. Se o documento ativo for um rascunho em branco sem título e sem conteúdo, reutiliza a aba ativa
    const isCurrentBlank =
      state.document &&
      isBlankUntitledDocument(state.document) &&
      (!state.document.content || state.document.content.trim() === '') &&
      !state.document.isDirty;

    const targetDocId = doc.docId || `doc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const rev = doc.revision ?? (doc.isDirty ? 1 : 0);
    const srcRev = doc.sourceRevision ?? (doc.isDirty ? 0 : rev);
    const draftRev = doc.draftRevision ?? rev;

    const normalizedDoc: DocumentState = {
      title: doc.title,
      content: doc.content ?? '',
      oneDriveItemId: docCloudRef?.provider === 'onedrive' ? docCloudRef.itemId : doc.oneDriveItemId ?? null,
      cloudProvider: docCloudRef?.provider ?? null,
      cloudItemId: docCloudRef?.itemId ?? null,
      lastSavedAt: doc.lastSavedAt ?? null,
      isDirty: doc.isDirty ?? false,
      revision: rev,
      sourceRevision: srcRev,
      draftRevision: draftRev,
      docId: targetDocId,
      ...(doc.storedInDb ? { storedInDb: true } : {}),
      cloudLastModified: doc.cloudLastModified ?? null,
      cloudETag: doc.cloudETag ?? null,
      localLastModified: doc.localLastModified ?? null,
      lastModifiedAt: doc.lastModifiedAt ?? null,
      fileHandle: fileHandle || doc.fileHandle || null,
    };

    const activeTabNow = state.tabs.find((t) => t.id === state.activeTabId);
    if (activeTabNow && isHomeTab(activeTabNow)) {
      const updatedTabs = state.tabs.map((t) =>
        t.id === activeTabNow.id
          ? {
              ...t,
              kind: 'doc' as const,
              title: normalizedDoc.title,
              isDirty: normalizedDoc.isDirty,
              docId: targetDocId,
              oneDriveItemId: normalizedDoc.oneDriveItemId,
              cloudProvider: normalizedDoc.cloudProvider,
              cloudItemId: normalizedDoc.cloudItemId,
              fileHandle: normalizedDoc.fileHandle,
              snapshot: normalizedDoc,
            }
          : t
      );
      set({
        tabs: updatedTabs,
        document: normalizedDoc,
        fileHandle: normalizedDoc.fileHandle,
        syncStatus: normalizedDoc.isDirty ? 'idle' : 'saved',
        syncNotification: null,
        cloudConflict: null,
      });
      saveLocalDocument(normalizedDoc);
      persistTabsSession(activeTabNow.id, updatedTabs, state.tabGroups);
      return activeTabNow.id;
    }

    if (isCurrentBlank && state.activeTabId) {
      const updatedDoc = normalizedDoc;
      const updatedTabs = state.tabs.map((t) =>
        t.id === state.activeTabId
          ? {
              ...t,
              title: updatedDoc.title,
              isDirty: updatedDoc.isDirty,
              docId: targetDocId,
              oneDriveItemId: updatedDoc.oneDriveItemId,
              cloudProvider: updatedDoc.cloudProvider,
              cloudItemId: updatedDoc.cloudItemId,
              fileHandle: updatedDoc.fileHandle,
              snapshot: updatedDoc,
            }
          : t
      );
      set({
        tabs: updatedTabs,
        document: updatedDoc,
        fileHandle: updatedDoc.fileHandle,
        syncStatus: updatedDoc.isDirty ? 'idle' : 'saved',
        syncNotification: null,
        cloudConflict: null,
      });
      saveLocalDocument(updatedDoc);
      persistTabsSession(state.activeTabId, updatedTabs, state.tabGroups);
      return state.activeTabId;
    }

    // 3. Caso contrário, descarrega o editor atual e adiciona nova aba
    flushPendingEditorContent();
    markBridgeClean();
    const currentDoc = get().document;
    const currentHandle = get().fileHandle;

    const tabId = `tab-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const newDoc = normalizedDoc;

    const newTab: TabItem = {
      id: tabId,
      title: newDoc.title,
      isDirty: newDoc.isDirty,
      docId: targetDocId,
      oneDriveItemId: newDoc.oneDriveItemId,
      cloudProvider: newDoc.cloudProvider,
      cloudItemId: newDoc.cloudItemId,
      fileHandle: newDoc.fileHandle,
      groupId: null,
      snapshot: newDoc,
    };

    const updatedTabs = state.tabs.map((t) => {
      if (t.id === state.activeTabId && currentDoc) {
        return {
          ...t,
          title: currentDoc.title,
          isDirty: currentDoc.isDirty,
          fileHandle: currentHandle,
          snapshot: { ...currentDoc, fileHandle: currentHandle },
        };
      }
      return t;
    });

    const nextTabs = [...updatedTabs, newTab];

    set({
      tabs: nextTabs,
      activeTabId: tabId,
      document: newDoc,
      fileHandle: fileHandle || doc.fileHandle || null,
      syncStatus: doc.isDirty ? 'idle' : 'saved',
      syncNotification: null,
      cloudConflict: null,
    });

    saveLocalDocument(newDoc);
    persistTabsSession(tabId, nextTabs, state.tabGroups);

    return tabId;
  },

  openHomeTab: () => {
    const state = get();
    const activeTab = state.tabs.find((t) => t.id === state.activeTabId);
    if (activeTab && isHomeTab(activeTab)) return activeTab.id;

    const existingHome = state.tabs.find((t) => isHomeTab(t));
    if (existingHome) {
      void get().switchTab(existingHome.id);
      return existingHome.id;
    }

    flushPendingEditorContent();
    markBridgeClean();
    const currentDoc = get().document;
    const currentHandle = get().fileHandle;

    const snapshotted = get().tabs.map((t) =>
      t.id === state.activeTabId && currentDoc
        ? {
            ...t,
            title: currentDoc.title,
            isDirty: currentDoc.isDirty,
            fileHandle: currentHandle,
            snapshot: { ...currentDoc, fileHandle: currentHandle },
          }
        : t
    );

    const homeId = `tab-home-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const homeTab: TabItem = {
      id: homeId,
      kind: 'home',
      title: HOME_TAB_TITLE,
      isDirty: false,
      docId: `home-${homeId}`,
      oneDriveItemId: null,
      fileHandle: null,
      groupId: null,
    };

    const nextTabs = [...snapshotted, homeTab];
    persistDraftOnLeave(currentDoc, (list) => set({ recentDocuments: list }));
    set({ tabs: nextTabs, activeTabId: homeId, ...HOME_VIEW_STATE });
    persistTabsSession(homeId, nextTabs, state.tabGroups);
    return homeId;
  },

  switchTab: async (tabId: string) => {
    const state = get();
    if (tabId === state.activeTabId) return;

    flushPendingEditorContent();
    markBridgeClean();
    const currentDoc = get().document;
    const currentHandle = get().fileHandle;

    const updatedTabs = get().tabs.map((t) => {
      if (t.id === state.activeTabId && currentDoc) {
        return {
          ...t,
          title: currentDoc.title,
          isDirty: currentDoc.isDirty,
          fileHandle: currentHandle,
          snapshot: { ...currentDoc, fileHandle: currentHandle },
        };
      }
      return t;
    });

    const targetTab = updatedTabs.find((t) => t.id === tabId);
    if (!targetTab) return;

    if (isHomeTab(targetTab)) {
      persistDraftOnLeave(currentDoc, (list) => set({ recentDocuments: list }));
      set({ tabs: updatedTabs, activeTabId: tabId, ...HOME_VIEW_STATE });
      persistTabsSession(tabId, updatedTabs, state.tabGroups);
      return;
    }

    let targetDoc: DocumentState | null = targetTab.snapshot || null;
    let targetHandle = targetTab.fileHandle || null;

    const tabCloudRef = getCloudRef(targetTab);
    if (!targetDoc || (targetDoc.storedInDb && !targetDoc.content)) {
      try {
        const recents = await getRecentDocuments();
        const candidateId = getDocumentIdentifier({
          docId: targetTab.docId,
          oneDriveItemId: targetTab.oneDriveItemId,
          cloudProvider: targetTab.cloudProvider,
          cloudItemId: targetTab.cloudItemId,
          title: targetTab.title,
        });
        const match = recents.find(
          (r) =>
            (tabCloudRef && isSameCloudRef(tabCloudRef, getCloudRef(r))) ||
            r.id === targetTab.docId ||
            r.id === candidateId ||
            r.id === `draft:${targetTab.docId}` ||
            r.id === `file:${targetTab.docId}` ||
            r.title === targetTab.title
        );
        if (match) {
          const fullDoc = await getDocumentFullData(match.id);
          const matchRef = getCloudRef(match);
          targetDoc = {
            ...(targetDoc || {}),
            title: match.title,
            content: fullDoc?.content || match.content || '',
            storedInDb: false,
            oneDriveItemId: match.oneDriveItemId,
            cloudProvider: matchRef?.provider ?? null,
            cloudItemId: matchRef?.itemId ?? null,
            lastSavedAt: match.lastSavedAt,
            isDirty: targetTab.isDirty,
            revision: fullDoc?.revision ?? match.revision ?? targetDoc?.revision ?? 0,
            draftRevision: fullDoc?.draftRevision ?? match.draftRevision ?? targetDoc?.draftRevision ?? 0,
            sourceRevision: fullDoc?.sourceRevision ?? match.sourceRevision ?? targetDoc?.sourceRevision ?? 0,
            docId: targetTab.docId,
            cloudLastModified: fullDoc?.cloudLastModified ?? match.cloudLastModified,
            cloudETag: fullDoc?.cloudETag ?? match.cloudETag,
            localLastModified: fullDoc?.localLastModified ?? match.localLastModified,
            lastModifiedAt: fullDoc?.lastModifiedAt ?? match.lastModifiedAt ?? null,
            fileHandle: fullDoc?.fileHandle ?? match.fileHandle ?? targetHandle,
          };
          targetHandle = targetDoc.fileHandle || null;
        } else {
          const fallbackFull =
            (await getDocumentFullData(candidateId)) ||
            (await getDocumentFullData(`draft:${targetTab.docId}`)) ||
            (await getDocumentFullData(`file:${targetTab.docId}`));
          if (fallbackFull && fallbackFull.content) {
            targetDoc = {
              ...(targetDoc || {}),
              ...fallbackFull,
              docId: targetTab.docId,
              storedInDb: false,
            };
            targetHandle = fallbackFull.fileHandle ?? targetHandle;
          }
        }
      } catch (err) {
        console.warn('Erro ao restaurar documento da aba do IndexedDB:', err);
      }
    }

    if (!targetDoc) {
      targetDoc = {
        title: targetTab.title,
        content: '',
        oneDriveItemId: targetTab.oneDriveItemId || null,
        cloudProvider: tabCloudRef?.provider ?? null,
        cloudItemId: tabCloudRef?.itemId ?? null,
        lastSavedAt: null,
        isDirty: targetTab.isDirty,
        revision: 0,
        draftRevision: 0,
        sourceRevision: 0,
        docId: targetTab.docId,
      };
    }

    const finalTabs = updatedTabs.map((t) =>
      t.id === tabId ? { ...t, snapshot: targetDoc!, fileHandle: targetHandle } : t
    );

    set({
      tabs: finalTabs,
      activeTabId: tabId,
      document: targetDoc,
      fileHandle: targetHandle,
      syncStatus: targetDoc.isDirty ? 'idle' : 'saved',
      syncNotification: null,
      cloudConflict: null,
    });

    saveLocalDocument(targetDoc);
    persistTabsSession(tabId, finalTabs, state.tabGroups);
  },

  closeTab: (tabId: string, forceWithoutSaving?: boolean) => {
    const state = get();
    const tabToClose = state.tabs.find((t) => t.id === tabId);
    if (!tabToClose) return;

    if (!forceWithoutSaving && tabToClose.isDirty) {
      return;
    }

    const tabIndex = state.tabs.findIndex((t) => t.id === tabId);
    const remainingTabs = state.tabs.filter((t) => t.id !== tabId);

    if (remainingTabs.length === 0) {
      markBridgeClean();
      clearLocalDocument();
      clearOpenTabsSession();
      set({
        tabs: [],
        activeTabId: null,
        tabGroups: [],
        document: null,
        fileHandle: null,
        isEditable: false,
        isSourceMode: false,
        isHighlightMode: false,
        isSearchOpen: false,
        isReplaceExpanded: false,
        highlightCount: 0,
        syncStatus: 'idle',
        syncNotification: null,
        cloudConflict: null,
      });
      return;
    }

    const nextGroups = pruneOrphanGroups(remainingTabs, state.tabGroups);

    if (state.activeTabId === tabId) {
      markBridgeClean();
      const nextIndex = tabIndex < remainingTabs.length ? tabIndex : remainingTabs.length - 1;
      const nextTab = remainingTabs[nextIndex];

      if (isHomeTab(nextTab)) {
        set({ tabs: remainingTabs, activeTabId: nextTab.id, tabGroups: nextGroups, ...HOME_VIEW_STATE });
        persistTabsSession(nextTab.id, remainingTabs, nextGroups);
        return;
      }

      const nextDoc: DocumentState = nextTab.snapshot || {
        title: nextTab.title,
        content: '',
        oneDriveItemId: nextTab.oneDriveItemId || null,
        cloudProvider: nextTab.cloudProvider ?? (nextTab.oneDriveItemId ? 'onedrive' : null),
        cloudItemId: nextTab.cloudItemId ?? nextTab.oneDriveItemId ?? null,
        lastSavedAt: null,
        isDirty: nextTab.isDirty,
        revision: 0,
        draftRevision: 0,
        sourceRevision: 0,
        docId: nextTab.docId,
      };

      set({
        tabs: remainingTabs,
        activeTabId: nextTab.id,
        tabGroups: nextGroups,
        document: nextDoc,
        fileHandle: nextTab.fileHandle || null,
        syncStatus: nextDoc.isDirty ? 'idle' : 'saved',
        syncNotification: null,
        cloudConflict: null,
      });

      saveLocalDocument(nextDoc);
      persistTabsSession(nextTab.id, remainingTabs, nextGroups);
    } else {
      set({ tabs: remainingTabs, tabGroups: nextGroups });
      persistTabsSession(state.activeTabId, remainingTabs, nextGroups);
    }
  },

  renameTab: (tabId: string, newTitle: string) => {
    let finalTitle = newTitle.trim();
    if (!finalTitle) {
      finalTitle = 'Sem Título.md';
    } else if (
      !finalTitle.toLowerCase().endsWith('.md') &&
      !finalTitle.toLowerCase().endsWith('.markdown') &&
      !finalTitle.toLowerCase().endsWith('.txt')
    ) {
      finalTitle = `${finalTitle}.md`;
    }

    const state = get();
    const targetTab = state.tabs.find((t) => t.id === tabId);
    if (targetTab && isHomeTab(targetTab)) return;
    if (targetTab && targetTab.title === finalTitle) {
      return;
    }

    const isActive = state.activeTabId === tabId;
    const currentDoc = state.document;

    const nextTabs = state.tabs.map((t) => {
      if (t.id === tabId) {
        const nextRev = (t.snapshot?.revision ?? 0) + 1;
        const snap = t.snapshot
          ? { ...t.snapshot, title: finalTitle, isDirty: true, revision: nextRev }
          : undefined;
        return {
          ...t,
          title: finalTitle,
          isDirty: true,
          snapshot: snap,
        };
      }
      return t;
    });

      if (isActive && currentDoc) {
      const updatedDoc: DocumentState = {
        ...currentDoc,
        title: finalTitle,
        isDirty: true,
        revision: (currentDoc.revision ?? 0) + 1,
        lastModifiedAt: Date.now(),
      };
      let newHandle = state.fileHandle;
      if (newHandle && newHandle.name !== finalTitle) {
        newHandle = null;
      }
      const syncedTabs = nextTabs.map((t) =>
        t.id === tabId ? { ...t, snapshot: updatedDoc, fileHandle: newHandle } : t
      );
      set({
        tabs: syncedTabs,
        document: updatedDoc,
        fileHandle: newHandle,
      });
      saveLocalDocument(updatedDoc);
      saveRecentDocument(updatedDoc)
        .then((list) => set({ recentDocuments: list }))
        .catch(() => {});
    } else {
      set({ tabs: nextTabs });

      // Se renomeou uma aba em segundo plano conectada à nuvem e está online, sincroniza o nome no provedor
      const targetCloudRef = getCloudRef(targetTab);
      if (
        targetCloudRef &&
        typeof navigator !== 'undefined' &&
        navigator.onLine
      ) {
        const adapter = getCloudProvider(targetCloudRef.provider);
        adapter
          .renameFile(targetCloudRef.itemId, finalTitle)
          .then(async (renamedItem) => {
            const resolvedName = renamedItem.name || finalTitle;
            const currentTabs = get().tabs.map((t) => {
              if (t.id !== tabId) return t;
              const snapRev = t.snapshot?.revision ?? 1;
              const updatedSnap = t.snapshot
                ? {
                    ...t.snapshot,
                    title: resolvedName,
                    isDirty: false,
                    sourceRevision: snapRev,
                    cloudLastModified: renamedItem.lastModifiedDateTime,
                    cloudETag: renamedItem.eTag || null,
                  }
                : undefined;
              return {
                ...t,
                title: resolvedName,
                isDirty: false,
                snapshot: updatedSnap,
              };
            });
            set({ tabs: currentTabs });
            persistTabsSession(get().activeTabId, currentTabs, get().tabGroups);
            const savedSnap = currentTabs.find((t) => t.id === tabId)?.snapshot;
            if (savedSnap) {
              const list = await saveRecentDocument(savedSnap);
              set({ recentDocuments: list });
            }
          })
          .catch(() => {
            // Se falhar, permanece com isDirty: true para sincronizar quando a aba for focada
          });
      }
    }

    persistTabsSession(state.activeTabId, nextTabs, state.tabGroups);
  },

  reorderTabs: (sourceTabId: string, targetTabId: string, position: 'before' | 'after' = 'before', adoptTargetGroup: boolean | 'ungroup' = false) => {
    const state = get();
    const sourceTab = state.tabs.find((t) => t.id === sourceTabId);
    const targetTab = state.tabs.find((t) => t.id === targetTabId);
    if (!sourceTab || !targetTab) return;

    if (sourceTabId === targetTabId) {
      if (adoptTargetGroup === 'ungroup' && sourceTab.groupId) {
        const updatedTabs = state.tabs.map((t) =>
          t.id === sourceTabId ? { ...t, groupId: null } : t
        );
        const nextTabs = normalizeGroupContiguity(updatedTabs);
        const nextGroups = pruneOrphanGroups(nextTabs, state.tabGroups);
        set({ tabs: nextTabs, tabGroups: nextGroups });
        persistTabsSession(state.activeTabId, nextTabs, nextGroups);
      }
      return;
    }

    const withoutSource = state.tabs.filter((t) => t.id !== sourceTabId);
    const targetIdx = withoutSource.findIndex((t) => t.id === targetTabId);
    if (targetIdx === -1) return;

    const insertIndex = position === 'after' ? targetIdx + 1 : targetIdx;

    let nextGroupId: string | null = sourceTab.groupId ?? null;
    if (adoptTargetGroup === 'ungroup') {
      nextGroupId = null;
    } else if (adoptTargetGroup) {
      nextGroupId = targetTab.groupId ?? null;
    } else if (sourceTab.groupId !== targetTab.groupId) {
      if (sourceTab.groupId) {
        const prevNeighbor = withoutSource[insertIndex - 1];
        const nextNeighbor = withoutSource[insertIndex];
        const isAdjacentToOriginalGroup =
          (prevNeighbor && prevNeighbor.groupId === sourceTab.groupId) ||
          (nextNeighbor && nextNeighbor.groupId === sourceTab.groupId);

        if (!isAdjacentToOriginalGroup) {
          nextGroupId = targetTab.groupId ?? null;
        }
      }
    }

    const movedTab: TabItem = { ...sourceTab, groupId: nextGroupId };
    const rawNextTabs = [
      ...withoutSource.slice(0, insertIndex),
      movedTab,
      ...withoutSource.slice(insertIndex),
    ];

    const nextTabs = normalizeGroupContiguity(rawNextTabs);
    const nextGroups = pruneOrphanGroups(nextTabs, state.tabGroups);

    set({ tabs: nextTabs, tabGroups: nextGroups });
    persistTabsSession(state.activeTabId, nextTabs, nextGroups);
  },

  moveTabGroup: (groupId: string, targetTabId: string, position: 'before' | 'after' = 'before') => {
    const state = get();
    const targetTab = state.tabs.find((t) => t.id === targetTabId);
    if (!targetTab || targetTab.groupId === groupId) return;

    const groupTabs = state.tabs.filter((t) => t.groupId === groupId);
    if (groupTabs.length === 0) return;

    const remaining = state.tabs.filter((t) => t.groupId !== groupId);
    let anchorIndex = remaining.findIndex((t) => t.id === targetTabId);
    if (anchorIndex === -1) return;

    if (targetTab.groupId) {
      const otherGroupId = targetTab.groupId;
      if (position === 'before') {
        const firstIdx = remaining.findIndex((t) => t.groupId === otherGroupId);
        if (firstIdx !== -1) anchorIndex = firstIdx;
      } else {
        const lastIdx = remaining.map((t) => t.groupId).lastIndexOf(otherGroupId);
        if (lastIdx !== -1) anchorIndex = lastIdx;
      }
    }

    const insertIndex = position === 'after' ? anchorIndex + 1 : anchorIndex;
    const rawNextTabs = [
      ...remaining.slice(0, insertIndex),
      ...groupTabs,
      ...remaining.slice(insertIndex),
    ];

    const nextTabs = normalizeGroupContiguity(rawNextTabs);
    set({ tabs: nextTabs });
    persistTabsSession(state.activeTabId, nextTabs, state.tabGroups);
  },

  createTabGroup: (tabIds: string[], options?: { title?: string; color?: HighlightColor }) => {
    const state = get();
    const uniqueValidIds = Array.from(new Set(tabIds)).filter((id) =>
      state.tabs.some((t) => t.id === id)
    );
    if (uniqueValidIds.length === 0) return '';

    const validIdSet = new Set(uniqueValidIds);
    const groupId = 'group-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6);
    const color: HighlightColor = options?.color || state.activeHighlightColor || 'yellow';
    const title = options?.title?.trim() || 'Grupo';
    const newGroup: TabGroup = { id: groupId, title, color, collapsed: false };

    // Ancora a posição do grupo na primeira aba informada em uniqueValidIds (ex.: a aba alvo onde ocorreu o drop)
    const anchorTabId = uniqueValidIds[0];
    const anchorIndex = state.tabs.findIndex((t) => t.id === anchorTabId);

    // Preserva a ordem exata de uniqueValidIds dentro do grupo criado
    const tabMap = new Map(state.tabs.map((t) => [t.id, t]));
    const tabsInGroup: TabItem[] = uniqueValidIds.map((id) => ({
      ...tabMap.get(id)!,
      groupId,
    }));

    const tabsNotInGroup = state.tabs.filter((t) => !validIdSet.has(t.id));
    const tabsBeforeAnchor = state.tabs
      .slice(0, anchorIndex)
      .filter((t) => !validIdSet.has(t.id));
    const insertIdx = tabsBeforeAnchor.length;

    const rawNextTabs = [
      ...tabsNotInGroup.slice(0, insertIdx),
      ...tabsInGroup,
      ...tabsNotInGroup.slice(insertIdx),
    ];

    const nextTabs = normalizeGroupContiguity(rawNextTabs);
    const nextGroups = pruneOrphanGroups(nextTabs, [...state.tabGroups, newGroup]);

    set({ tabs: nextTabs, tabGroups: nextGroups });
    persistTabsSession(state.activeTabId, nextTabs, nextGroups);
    return groupId;
  },

  assignTabToGroup: (tabId: string, groupId: string | null) => {
    const state = get();
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;

    if (groupId === null) {
      const updatedTabs = state.tabs.map((t) => (t.id === tabId ? { ...t, groupId: null } : t));
      const nextTabs = normalizeGroupContiguity(updatedTabs);
      const nextGroups = pruneOrphanGroups(nextTabs, state.tabGroups);
      set({ tabs: nextTabs, tabGroups: nextGroups });
      persistTabsSession(state.activeTabId, nextTabs, nextGroups);
      return;
    }

    const groupExists = state.tabGroups.some((g) => g.id === groupId);
    if (!groupExists) return;

    const withoutTab = state.tabs.filter((t) => t.id !== tabId);
    const lastGroupTabIndex = withoutTab.map((t) => t.groupId).lastIndexOf(groupId);
    const updatedTab: TabItem = { ...tab, groupId };

    let nextRawTabs: TabItem[];
    if (lastGroupTabIndex !== -1) {
      nextRawTabs = [
        ...withoutTab.slice(0, lastGroupTabIndex + 1),
        updatedTab,
        ...withoutTab.slice(lastGroupTabIndex + 1),
      ];
    } else {
      nextRawTabs = [...withoutTab, updatedTab];
    }

    const nextTabs = normalizeGroupContiguity(nextRawTabs);
    const nextGroups = pruneOrphanGroups(nextTabs, state.tabGroups);

    set({ tabs: nextTabs, tabGroups: nextGroups });
    persistTabsSession(state.activeTabId, nextTabs, nextGroups);
  },

  updateTabGroup: (groupId: string, patch: Partial<Pick<TabGroup, 'title' | 'color' | 'collapsed'>>) => {
    const state = get();
    const nextGroups = state.tabGroups.map((g) => (g.id === groupId ? { ...g, ...patch } : g));
    set({ tabGroups: nextGroups });
    persistTabsSession(state.activeTabId, state.tabs, nextGroups);
  },

  ungroupTabs: (groupId: string) => {
    const state = get();
    const nextTabs = state.tabs.map((t) => (t.groupId === groupId ? { ...t, groupId: null } : t));
    const nextGroups = state.tabGroups.filter((g) => g.id !== groupId);
    set({ tabs: nextTabs, tabGroups: nextGroups });
    persistTabsSession(state.activeTabId, nextTabs, nextGroups);
  },

  // Highlight & Editing Mode (Mutually exclusive: enabling Editing mode automatically disables Highlight mode)
  isHighlightMode: false,
  setIsHighlightMode: (active) =>
    set(() => ({
      isHighlightMode: active,
      ...(active ? { isEditable: false, isSourceMode: false } : {}),
    })),
  toggleHighlightMode: () =>
    set((state) => {
      const nextActive = !state.isHighlightMode;
      return {
        isHighlightMode: nextActive,
        ...(nextActive ? { isEditable: false, isSourceMode: false } : {}),
      };
    }),
  activeHighlightColor: 'yellow',
  setActiveHighlightColor: (color) => set({ activeHighlightColor: color }),
  isEditable: false, // Default to Reading mode as specified
  setIsEditable: (editable) =>
    set(() => ({
      isEditable: editable,
      ...(editable ? { isHighlightMode: false } : { isSourceMode: false }),
    })),
  isSourceMode: false,
  setIsSourceMode: (active) =>
    set((state) => ({
      isSourceMode: state.isEditable ? active : false,
    })),
  toggleSourceMode: () =>
    set((state) => ({
      isSourceMode: state.isEditable ? !state.isSourceMode : false,
    })),

  // Search & Replace UI
  isSearchOpen: false,
  isReplaceExpanded: false,
  openSearch: (options) =>
    set((state) => ({
      isSearchOpen: true,
      isReplaceExpanded:
        options?.expandReplace !== undefined ? options.expandReplace : state.isReplaceExpanded,
    })),
  closeSearch: () =>
    set({
      isSearchOpen: false,
    }),
  toggleSearch: (expandReplace) =>
    set((state) => {
      const nextOpen = !state.isSearchOpen;
      return {
        isSearchOpen: nextOpen,
        isReplaceExpanded:
          nextOpen && expandReplace !== undefined ? expandReplace : state.isReplaceExpanded,
      };
    }),
  setIsReplaceExpanded: (expanded) => set({ isReplaceExpanded: expanded }),

  // Document State
  document: initialDoc,
  setDocument: (docPartial) => {
    set((state) => {
      const currentDoc = state.document || {
        title: 'Sem Título.md',
        content: '',
        oneDriveItemId: null,
        lastSavedAt: null,
        isDirty: false,
        revision: 0,
        draftRevision: 0,
        sourceRevision: 0,
        docId: `doc-${Date.now()}`,
      };
      const isNewContent = docPartial.content !== undefined && docPartial.content !== currentDoc.content;
      const isNewTitle = docPartial.title !== undefined && docPartial.title !== currentDoc.title;

      let revision = docPartial.revision !== undefined
        ? docPartial.revision
        : (isNewContent || isNewTitle ? (currentDoc.revision ?? 0) + 1 : (currentDoc.revision ?? 0));

      let sourceRevision = docPartial.sourceRevision !== undefined
        ? docPartial.sourceRevision
        : (currentDoc.sourceRevision ?? 0);

      let draftRevision = docPartial.draftRevision !== undefined
        ? docPartial.draftRevision
        : (currentDoc.draftRevision ?? 0);

      if (docPartial.isDirty === false && docPartial.sourceRevision === undefined) {
        sourceRevision = revision;
      }

      const isDirty = docPartial.isDirty !== undefined
        ? docPartial.isDirty
        : revision > sourceRevision;

      const updated: DocumentState = {
        ...currentDoc,
        ...docPartial,
        revision,
        sourceRevision,
        draftRevision,
        isDirty,
        lastModifiedAt:
          docPartial.lastModifiedAt !== undefined
            ? docPartial.lastModifiedAt
            : isNewContent || isNewTitle
              ? Date.now()
              : currentDoc.lastModifiedAt ?? null,
        docId:
          docPartial.docId ||
          state.document?.docId ||
          `doc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      };
      saveLocalDocument(updated);

      let updatedTabs = state.tabs;
      const updatedCloudRef = getCloudRef(updated);
      if (state.activeTabId) {
        updatedTabs = state.tabs.map((t) =>
          t.id === state.activeTabId
            ? {
                ...t,
                kind: 'doc' as const,
                title: updated.title,
                isDirty: updated.isDirty,
                docId: updated.docId || t.docId,
                oneDriveItemId: updated.oneDriveItemId !== undefined ? updated.oneDriveItemId : t.oneDriveItemId,
                cloudProvider: updatedCloudRef?.provider ?? null,
                cloudItemId: updatedCloudRef?.itemId ?? null,
                fileHandle: state.fileHandle,
                snapshot: updated,
              }
            : t
        );
      } else {
        const newTabId = 'tab-' + Date.now();
        const newTab: TabItem = {
          id: newTabId,
          title: updated.title,
          isDirty: updated.isDirty,
          docId: updated.docId || 'doc-initial',
          oneDriveItemId: updated.oneDriveItemId,
          cloudProvider: updatedCloudRef?.provider ?? null,
          cloudItemId: updatedCloudRef?.itemId ?? null,
          fileHandle: state.fileHandle,
          groupId: null,
          snapshot: updated,
        };
        updatedTabs = [newTab];
        persistTabsSession(newTabId, updatedTabs, state.tabGroups);
        return { document: updated, tabs: updatedTabs, activeTabId: newTabId };
      }

      persistTabsSession(state.activeTabId, updatedTabs, state.tabGroups);

      return { document: updated, tabs: updatedTabs };
    });
  },
  updateDocumentContent: (content) => {
    set((state) => {
      if (!state.document) return state;
      const newRevision = (state.document.revision ?? 0) + 1;
      const sourceRev = state.document.sourceRevision ?? 0;
      const updated: DocumentState = {
        ...state.document,
        content,
        revision: newRevision,
        isDirty: newRevision > sourceRev,
        lastModifiedAt: Date.now(),
      };
      saveLocalDocument(updated);

      const updatedTabs = state.tabs.map((t) =>
        t.id === state.activeTabId
          ? {
              ...t,
              isDirty: updated.isDirty,
              snapshot: updated,
            }
          : t
      );

      persistTabsSession(state.activeTabId, updatedTabs, state.tabGroups);

      return { document: updated, tabs: updatedTabs };
    });
  },
  markDocumentDirty: () => {
    set((state) => {
      if (!state.document) return state;
      const newRevision = (state.document.revision ?? 0) + 1;
      const updated: DocumentState = {
        ...state.document,
        revision: newRevision,
        isDirty: true,
        lastModifiedAt: Date.now(),
      };
      const updatedTabs = state.tabs.map((t) =>
        t.id === state.activeTabId
          ? {
              ...t,
              isDirty: true,
              snapshot: updated,
            }
          : t
      );
      return {
        document: updated,
        tabs: updatedTabs,
      };
    });
  },
  closeDocument: () => {
    markBridgeClean();
    clearLocalDocument();
    clearOpenTabsSession();
    set({
      tabs: [],
      activeTabId: null,
      tabGroups: [],
      document: null,
      fileHandle: null,
      isEditable: false,
      isSourceMode: false,
      isHighlightMode: false,
      isSearchOpen: false,
      isReplaceExpanded: false,
      highlightCount: 0,
      syncStatus: 'idle',
      syncNotification: null,
      cloudConflict: null,
    });
  },
  loadCachedDocument: async () => {
    const loaded = loadLocalDocument();
    if (loaded && !isBlankUntitledDocument(loaded)) {
      const rev = loaded.revision ?? 0;
      const srcRev = loaded.sourceRevision ?? rev;
      get().openTab(
        {
          ...loaded,
          revision: rev,
          sourceRevision: srcRev,
          draftRevision: loaded.draftRevision ?? rev,
          docId: loaded.docId || `doc-${Date.now()}`,
        },
        loaded.fileHandle || null
      );
      await get().hydrateActiveDocumentFromDb();
      return;
    }

    try {
      const recents = await getRecentDocuments();
      if (recents.length > 0) {
        await get().openRecentDocument(recents[0]);
        return;
      }
    } catch {
      // ignore
    }
  },
  hydrateActiveDocumentFromDb: async () => {
    const doc = get().document;
    if (!doc) return;
    if (doc.content && doc.content.length > 0 && !doc.storedInDb) return;
    if (isBlankUntitledDocument(doc) && !doc.storedInDb) return;

    try {
      const directId = getDocumentIdentifier(doc);
      let fullData = await getDocumentFullData(directId);

      if (!fullData || !fullData.content) {
        if (doc.docId) {
          fullData =
            (await getDocumentFullData(doc.docId)) ||
            (await getDocumentFullData(`draft:${doc.docId}`)) ||
            (await getDocumentFullData(`file:${doc.docId}`));
        }
      }

      if (!fullData || !fullData.content) {
        const recents = await getRecentDocuments();
        const docCloudRef = getCloudRef(doc);
        const match = recents.find(
          (r) =>
            (docCloudRef && isSameCloudRef(docCloudRef, getCloudRef(r))) ||
            r.id === doc.docId ||
            r.id === directId ||
            (doc.docId && (r.id === `draft:${doc.docId}` || r.id === `file:${doc.docId}`)) ||
            r.title === doc.title
        );
        if (match) {
          fullData = await getDocumentFullData(match.id);
        }
      }

      if (fullData && fullData.content) {
        const latestState = get();
        if (!latestState.document || latestState.document.docId !== doc.docId) return;

        const hydratedDoc: DocumentState = {
          ...latestState.document,
          content: fullData.content,
          storedInDb: false,
          revision: latestState.document.revision ?? fullData.revision ?? 0,
          sourceRevision: latestState.document.sourceRevision ?? fullData.sourceRevision ?? 0,
          draftRevision: latestState.document.draftRevision ?? fullData.draftRevision ?? 0,
          cloudLastModified: latestState.document.cloudLastModified ?? fullData.cloudLastModified ?? null,
          cloudETag: latestState.document.cloudETag ?? fullData.cloudETag ?? null,
          localLastModified: latestState.document.localLastModified ?? fullData.localLastModified ?? null,
          lastModifiedAt: latestState.document.lastModifiedAt ?? fullData.lastModifiedAt ?? null,
          fileHandle: latestState.document.fileHandle ?? fullData.fileHandle ?? null,
        };

        const updatedTabs = latestState.tabs.map((t) =>
          t.id === latestState.activeTabId
            ? {
                ...t,
                fileHandle: hydratedDoc.fileHandle ?? t.fileHandle,
                snapshot: hydratedDoc,
              }
            : t
        );

        set({
          document: hydratedDoc,
          tabs: updatedTabs,
          fileHandle: hydratedDoc.fileHandle ?? latestState.fileHandle,
        });
      }
    } catch (err) {
      console.warn('Falha ao hidratar documento completo do IndexedDB:', err);
    }
  },
  createNewDocument: () => {
    // Documento efêmero: NÃO é gravado no localStorage nem no histórico enquanto estiver vazio.
    // Passa a ser persistido automaticamente na primeira edição com conteúdo significativo ou ao ser renomeado/salvo.
    const newDoc: DocumentState = {
      title: 'Sem Título.md',
      content: '',
      oneDriveItemId: null,
      lastSavedAt: null,
      isDirty: false,
      revision: 0,
      draftRevision: 0,
      sourceRevision: 0,
      docId: `doc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    };
    get().openTab(newDoc);
    set({
      fileHandle: null,
      highlightCount: 0,
      isEditable: true, // Já abre em modo de edição para digitar direto
      isSourceMode: false,
      isHighlightMode: false,
    });
  },

  // Recent Documents (up to 30 files in cache)
  recentDocuments: [],
  loadRecentDocuments: async () => {
    try {
      await cleanupBlankRecentDocuments();
      const list = await getRecentDocuments();
      set({ recentDocuments: list });
    } catch (err) {
      console.warn('Erro ao carregar lista de documentos recentes:', err);
    }
  },
  openRecentDocument: async (item: RecentDocumentItem) => {
    try {
      set({ syncStatus: 'saving' });
      const { doc, updatedFromCloud, warning } = await loadRecentDocumentWithCloudSync(item);

      get().openTab(doc, doc.fileHandle || null);

      set({
        syncStatus: updatedFromCloud ? 'saved' : 'idle',
        highlightCount: 0,
      });

      // Refresh recent list to update last opened order
      const refreshed = await getRecentDocuments();
      set({ recentDocuments: refreshed });

      return { success: true, updatedFromCloud, warning };
    } catch (err: any) {
      set({ syncStatus: 'error' });
      console.error('Falha ao abrir documento recente:', err);
      return { success: false, updatedFromCloud: false, warning: err.message || 'Falha ao carregar documento' };
    }
  },
  deleteRecentDocument: async (id: string) => {
    try {
      const updated = await deleteRecentFromDb(id);
      set({ recentDocuments: updated });
    } catch (err) {
      console.error('Falha ao remover documento do histórico:', err);
    }
  },

  // Highlights Counter
  highlightCount: 0,
  setHighlightCount: (count) => set({ highlightCount: count }),

  // Sync & Cloud
  syncStatus: 'idle',
  setSyncStatus: (status) => set({ syncStatus: status }),
  cloudAccounts: { googledrive: null, onedrive: null },
  cloudAuthStatus: { googledrive: 'disconnected', onedrive: 'disconnected' },
  setCloudAccount: (provider, profile, authStatus) =>
    set((state) => {
      const nextStatus: CloudAuthStatus = authStatus ?? (profile ? 'connected' : 'disconnected');
      return {
        cloudAccounts: { ...state.cloudAccounts, [provider]: profile },
        cloudAuthStatus: { ...state.cloudAuthStatus, [provider]: nextStatus },
        ...(provider === 'onedrive' ? { userProfile: profile } : {}),
      };
    }),
  setCloudAuthStatus: (provider, status) =>
    set((state) => ({
      cloudAuthStatus: { ...state.cloudAuthStatus, [provider]: status },
    })),
  userProfile: null,
  setUserProfile: (profile) =>
    set((state) => ({
      userProfile: profile,
      cloudAccounts: { ...state.cloudAccounts, onedrive: profile },
      cloudAuthStatus: {
        ...state.cloudAuthStatus,
        onedrive: profile ? 'connected' : 'disconnected',
      },
    })),
  syncNotification: null,
  setSyncNotification: (msg) => set({ syncNotification: msg }),
  cloudConflict: null,
  setCloudConflict: (conflict) => set({ cloudConflict: conflict }),

  syncCloudFileRenamed: async (provider: CloudProviderId, itemId: string, updatedItem: CloudItem) => {
    const state = get();
    const targetRef = { provider, itemId };
    const isDocMatch = isSameCloudRef(getCloudRef(state.document), targetRef);
    const hasTabMatch = state.tabs.some((t) => isSameCloudRef(getCloudRef(t), targetRef));

    if (!isDocMatch && !hasTabMatch) {
      const inRecent = state.recentDocuments.find((r) => isSameCloudRef(getCloudRef(r), targetRef));
      if (inRecent) {
        await saveRecentDocument({
          ...inRecent,
          title: updatedItem.name,
          cloudLastModified: updatedItem.lastModifiedDateTime,
          cloudETag: updatedItem.eTag || null,
        } as any).catch(() => {});
        const updatedRecents = await getRecentDocuments();
        set({ recentDocuments: updatedRecents });
      }
      return;
    }

    let nextDoc = state.document;
    if (isDocMatch && nextDoc) {
      nextDoc = {
        ...nextDoc,
        title: updatedItem.name,
        cloudLastModified: updatedItem.lastModifiedDateTime,
        cloudETag: updatedItem.eTag || null,
      };
      saveLocalDocument(nextDoc);
    }

    const nextTabs = state.tabs.map((t) => {
      if (!isSameCloudRef(getCloudRef(t), targetRef)) return t;
      const updatedSnap = t.snapshot
        ? {
            ...t.snapshot,
            title: updatedItem.name,
            cloudLastModified: updatedItem.lastModifiedDateTime,
            cloudETag: updatedItem.eTag || null,
          }
        : undefined;
      return {
        ...t,
        title: updatedItem.name,
        snapshot: updatedSnap,
      };
    });

    set({
      document: nextDoc,
      tabs: nextTabs,
    });
    persistTabsSession(get().activeTabId, nextTabs, get().tabGroups);

    const targetRecent = state.recentDocuments.find((r) => isSameCloudRef(getCloudRef(r), targetRef));
    if (targetRecent) {
      await saveRecentDocument({
        ...targetRecent,
        title: updatedItem.name,
        cloudLastModified: updatedItem.lastModifiedDateTime,
        cloudETag: updatedItem.eTag || null,
      } as any).catch(() => {});
      const updatedRecents = await getRecentDocuments();
      set({ recentDocuments: updatedRecents });
    }
  },

  detachDeletedCloudItems: async (provider: CloudProviderId, deletedIds: string[]) => {
    if (!deletedIds || deletedIds.length === 0) return;

    const deletedSet = new Set(deletedIds);
    for (const id of deletedIds) {
      await deleteRecentFromDb(getCloudDocId(provider, id)).catch(() => {});
    }

    const state = get();
    let nextDoc = state.document;
    const docRef = getCloudRef(nextDoc);
    if (docRef && docRef.provider === provider && deletedSet.has(docRef.itemId) && nextDoc) {
      nextDoc = {
        ...nextDoc,
        ...clearCloudRef(),
        isDirty: true,
      };
      saveLocalDocument(nextDoc);
    }

    const nextTabs = state.tabs.map((t) => {
      const tabRef = getCloudRef(t);
      if (!tabRef || tabRef.provider !== provider || !deletedSet.has(tabRef.itemId)) return t;
      const updatedSnap = t.snapshot
        ? {
            ...t.snapshot,
            ...clearCloudRef(),
            isDirty: true,
          }
        : undefined;
      return {
        ...t,
        oneDriveItemId: null,
        cloudProvider: null,
        cloudItemId: null,
        isDirty: true,
        snapshot: updatedSnap,
      };
    });

    set({
      document: nextDoc,
      tabs: nextTabs,
    });
    persistTabsSession(get().activeTabId, nextTabs, get().tabGroups);

    const refreshedRecents = await getRecentDocuments();
    set({ recentDocuments: refreshedRecents });
  },

  syncOneDriveFileRenamed: async (itemId: string, updatedItem: OneDriveItem) => {
    await get().syncCloudFileRenamed('onedrive', itemId, updatedItem);
  },

  detachDeletedOneDriveItems: async (deletedIds: string[]) => {
    await get().detachDeletedCloudItems('onedrive', deletedIds);
  },

  // File Handle for Direct Overwrite Saving
  fileHandle: null,
  setFileHandle: (handle) => set({ fileHandle: handle }),

  // Modals
  isOpenSourceModalOpen: false,
  setIsOpenSourceModalOpen: (open) =>
    set({
      isOpenSourceModalOpen: open,
      modalHistory: [],
    }),
  isOneDriveModalOpen: false,
  isGoogleDriveModalOpen: false,
  cloudModalProvider: 'googledrive',
  oneDriveModalMode: 'open',
  oneDriveSuccessAction: null,
  setIsOneDriveModalOpen: (open, mode = 'open', successAction = null) =>
    set((state) => ({
      isOneDriveModalOpen: open,
      isGoogleDriveModalOpen: false,
      cloudModalProvider: open ? 'onedrive' : state.cloudModalProvider,
      oneDriveModalMode: open ? mode : state.oneDriveModalMode,
      oneDriveSuccessAction: open ? successAction : null,
      modalHistory: [],
    })),
  setIsCloudModalOpen: (open, provider = 'googledrive', mode = 'open', successAction = null) =>
    set((state) => ({
      isGoogleDriveModalOpen: open && provider === 'googledrive',
      isOneDriveModalOpen: open && provider === 'onedrive',
      cloudModalProvider: open ? provider : state.cloudModalProvider,
      oneDriveModalMode: open ? mode : state.oneDriveModalMode,
      oneDriveSuccessAction: open ? successAction : null,
      modalHistory: [],
    })),
  setOneDriveSuccessAction: (action) => set({ oneDriveSuccessAction: action }),
  isSaveDestinationModalOpen: false,
  setIsSaveDestinationModalOpen: (open) =>
    set({
      isSaveDestinationModalOpen: open,
      modalHistory: [],
    }),
  isSettingsModalOpen: false,
  setIsSettingsModalOpen: (open) =>
    set({
      isSettingsModalOpen: open,
      modalHistory: [],
    }),
  isRecentModalOpen: false,
  setIsRecentModalOpen: (open) =>
    set({
      isRecentModalOpen: open,
      modalHistory: [],
    }),
  isInstallModalOpen: false,
  setIsInstallModalOpen: (open) =>
    set({
      isInstallModalOpen: open,
      modalHistory: [],
    }),
  modalHistory: [],
  navigateToModal: (target) =>
    set((state) => {
      const current = getActiveModalEntry(state);
      const nextHistory =
        current && current.modal !== target.modal
          ? [...state.modalHistory, current]
          : state.modalHistory;
      return {
        ...buildModalStateForEntry(target, state.oneDriveModalMode),
        modalHistory: nextHistory,
      };
    }),
  goBackModal: () => {
    const state = get();
    if (state.modalHistory.length === 0) {
      get().closeAllModals();
      return false;
    }
    const previous = state.modalHistory[state.modalHistory.length - 1];
    const nextHistory = state.modalHistory.slice(0, -1);
    set({
      ...buildModalStateForEntry(previous, state.oneDriveModalMode),
      modalHistory: nextHistory,
    });
    return true;
  },
  closeAllModals: () =>
    set((state) => ({
      ...buildModalStateForEntry(null, state.oneDriveModalMode),
      modalHistory: [],
    })),
}));

function getActiveModalEntry(state: AppState): ModalHistoryEntry | null {
  if (state.isRecentModalOpen) return { modal: 'recent' };
  if (state.isSettingsModalOpen) return { modal: 'settings' };
  if (state.isGoogleDriveModalOpen) {
    return {
      modal: 'googledrive',
      mode: state.oneDriveModalMode,
      successAction: state.oneDriveSuccessAction,
    };
  }
  if (state.isOneDriveModalOpen) {
    return {
      modal: 'onedrive',
      mode: state.oneDriveModalMode,
      successAction: state.oneDriveSuccessAction,
    };
  }
  if (state.isSaveDestinationModalOpen) return { modal: 'save_destination' };
  if (state.isOpenSourceModalOpen) return { modal: 'open_source' };
  if (state.isInstallModalOpen) return { modal: 'install' };
  return null;
}

function buildModalStateForEntry(
  entry: ModalHistoryEntry | null,
  prevOneDriveMode: 'open' | 'save_as'
) {
  const isCloudEntry = entry?.modal === 'onedrive' || entry?.modal === 'googledrive';
  return {
    isOpenSourceModalOpen: entry?.modal === 'open_source',
    isSaveDestinationModalOpen: entry?.modal === 'save_destination',
    isOneDriveModalOpen: entry?.modal === 'onedrive',
    isGoogleDriveModalOpen: entry?.modal === 'googledrive',
    ...(entry?.modal === 'googledrive' ? { cloudModalProvider: 'googledrive' as CloudProviderId } : {}),
    ...(entry?.modal === 'onedrive' ? { cloudModalProvider: 'onedrive' as CloudProviderId } : {}),
    isSettingsModalOpen: entry?.modal === 'settings',
    isRecentModalOpen: entry?.modal === 'recent',
    isInstallModalOpen: entry?.modal === 'install',
    oneDriveModalMode: isCloudEntry ? entry.mode : prevOneDriveMode,
    oneDriveSuccessAction: isCloudEntry ? entry.successAction ?? null : null,
  };
}
