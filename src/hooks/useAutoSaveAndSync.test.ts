import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { checkCloudDocumentFreshness } from './useAutoSaveAndSync';
import { useAppStore } from '../store/useAppStore';
import { saveCoordinator } from '../services/saveCoordinator';
import * as googleDriveService from '../services/cloud/googleDriveService';
import * as recentDocumentsService from '../services/recentDocumentsService';
import { markBridgeClean } from '../services/editorContentBridge';

vi.mock('../services/cloud/googleDriveService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/cloud/googleDriveService')>();
  return {
    ...actual,
    saveGoogleDriveFile: vi.fn(),
    downloadGoogleDriveFile: vi.fn(),
    getGoogleDriveItemMetadata: vi.fn(),
    renameGoogleDriveFile: vi.fn(),
  };
});

vi.mock('../services/recentDocumentsService', () => ({
  saveRecentDocument: vi.fn().mockResolvedValue([]),
  getRecentDocuments: vi.fn().mockResolvedValue([]),
  cleanupBlankRecentDocuments: vi.fn().mockResolvedValue(undefined),
}));

describe('checkCloudDocumentFreshness (polling anti-race)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    markBridgeClean();
    saveCoordinator.resetTrackingForTests();
    const mockLocalStorage: Record<string, string> = {};
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => mockLocalStorage[key] ?? null),
      setItem: vi.fn((key: string, val: string) => {
        mockLocalStorage[key] = val;
      }),
      removeItem: vi.fn((key: string) => {
        delete mockLocalStorage[key];
      }),
    });
    vi.stubGlobal('navigator', { onLine: true });

    useAppStore.setState({
      cloudAuthStatus: { googledrive: 'connected', onedrive: 'disconnected' },
      cloudConflict: null,
      syncStatus: 'saved',
      fileHandle: null,
      document: {
        title: 'Nota.md',
        content: '# Grifo 1',
        oneDriveItemId: null,
        cloudProvider: 'googledrive',
        cloudItemId: 'gd-poll-1',
        lastSavedAt: '16:00:00',
        isDirty: false,
        revision: 1,
        draftRevision: 1,
        sourceRevision: 1,
        docId: 'googledrive:gd-poll-1',
        cloudLastModified: '2026-12-08T16:00:00Z',
        cloudETag: 'gdmd5:hash-1',
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('aborta sem abrir conflito quando saveCoordinator.save() executa durante getItemMetadata', async () => {
    let resolveMeta!: (val: any) => void;
    const metaPromise = new Promise((resolve) => {
      resolveMeta = resolve;
    });

    vi.mocked(googleDriveService.getGoogleDriveItemMetadata).mockReturnValueOnce(metaPromise as any);
    vi.mocked(googleDriveService.saveGoogleDriveFile).mockResolvedValueOnce({
      id: 'gd-poll-1',
      name: 'Nota.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:00:05Z',
      eTag: 'gdmd5:hash-2',
    });

    const pollPromise = checkCloudDocumentFreshness();

    // Usuário edita e salva enquanto o metadata do polling ainda está em voo
    useAppStore.getState().updateDocumentContent('# Grifo 1 + Grifo 2');
    await saveCoordinator.save({ interactive: false });

    resolveMeta({
      id: 'gd-poll-1',
      name: 'Nota.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:00:05Z',
      eTag: 'gdmd5:hash-2',
    });

    const outcome = await pollPromise;
    expect(outcome).toBe('aborted');
    expect(googleDriveService.downloadGoogleDriveFile).not.toHaveBeenCalled();
    expect(useAppStore.getState().cloudConflict).toBeNull();
  });

  it('ignora mudança de version legada quando md5Checksum coincide e migra o eTag silenciosamente', async () => {
    useAppStore.setState((state) => ({
      document: state.document
        ? { ...state.document, cloudETag: 'gdv:10:hash-1' }
        : null,
    }));

    vi.mocked(googleDriveService.getGoogleDriveItemMetadata).mockResolvedValueOnce({
      id: 'gd-poll-1',
      name: 'Nota.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:00:03Z',
      eTag: 'gdmd5:hash-1',
    });

    const outcome = await checkCloudDocumentFreshness();
    expect(outcome).toBe('unchanged');
    expect(googleDriveService.downloadGoogleDriveFile).not.toHaveBeenCalled();
    expect(useAppStore.getState().document?.cloudETag).toBe('gdmd5:hash-1');
    expect(useAppStore.getState().cloudConflict).toBeNull();
  });

  it('ignora eTag recém-enviado pelo próprio cliente (isRecentLocalETag)', async () => {
    vi.mocked(googleDriveService.saveGoogleDriveFile).mockResolvedValueOnce({
      id: 'gd-poll-1',
      name: 'Nota.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:01:00Z',
      eTag: 'gdmd5:hash-local',
    });

    useAppStore.getState().updateDocumentContent('# Grifo local');
    await saveCoordinator.save({ interactive: false });

    // Simula estado com eTag desatualizado localmente, mas o eTag remoto é o recém-gravado pelo próprio app
    useAppStore.setState((state) => ({
      document: state.document
        ? { ...state.document, cloudETag: 'gdmd5:older' }
        : null,
    }));

    vi.mocked(googleDriveService.getGoogleDriveItemMetadata).mockResolvedValueOnce({
      id: 'gd-poll-1',
      name: 'Nota.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:01:00Z',
      eTag: 'gdmd5:hash-local',
    });

    const outcome = await checkCloudDocumentFreshness();
    expect(outcome).toBe('unchanged');
    expect(googleDriveService.downloadGoogleDriveFile).not.toHaveBeenCalled();
  });

  it('não abre conflito quando downloadFile retorna conteúdo idêntico ao local', async () => {
    useAppStore.getState().updateDocumentContent('# Grifo 1');

    vi.mocked(googleDriveService.getGoogleDriveItemMetadata).mockResolvedValueOnce({
      id: 'gd-poll-1',
      name: 'Nota.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:02:00Z',
      eTag: 'gdmd5:hash-reindexed',
    });
    vi.mocked(googleDriveService.downloadGoogleDriveFile).mockResolvedValueOnce('# Grifo 1');

    const outcome = await checkCloudDocumentFreshness();
    expect(outcome).toBe('unchanged');
    expect(useAppStore.getState().cloudConflict).toBeNull();
    expect(useAppStore.getState().document?.cloudETag).toBe('gdmd5:hash-reindexed');
  });

  it('abre conflito com cloudETag e cloudModified reais quando há edição local E conteúdo remoto diferente', async () => {
    useAppStore.getState().updateDocumentContent('# Grifo 1 + Grifo 2 local');

    vi.mocked(googleDriveService.getGoogleDriveItemMetadata).mockResolvedValueOnce({
      id: 'gd-poll-1',
      name: 'Nota.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:03:00Z',
      eTag: 'gdmd5:hash-remote',
    });
    vi.mocked(googleDriveService.downloadGoogleDriveFile).mockResolvedValueOnce('# Alterado em outro PC');

    const outcome = await checkCloudDocumentFreshness();
    expect(outcome).toBe('conflict');
    expect(useAppStore.getState().cloudConflict).toEqual({
      cloudModified: '2026-12-08T16:03:00Z',
      cloudContent: '# Alterado em outro PC',
      cloudETag: 'gdmd5:hash-remote',
    });
    expect(recentDocumentsService.saveRecentDocument).not.toHaveBeenCalled();
  });
});
