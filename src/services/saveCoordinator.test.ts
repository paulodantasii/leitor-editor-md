import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { saveCoordinator } from './saveCoordinator';
import { useAppStore } from '../store/useAppStore';
import * as oneDriveService from './oneDriveService';
import * as googleDriveService from './cloud/googleDriveService';
import * as recentDocumentsService from './recentDocumentsService';
import { markBridgeDirty, markBridgeClean } from './editorContentBridge';
import { CloudError } from './cloud/cloudTypes';

vi.mock('./oneDriveService', () => ({
  saveOneDriveFile: vi.fn(),
  downloadOneDriveFile: vi.fn(),
  getOneDriveItemMetadata: vi.fn(),
  renameOneDriveFile: vi.fn(),
}));

vi.mock('./cloud/googleDriveService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cloud/googleDriveService')>();
  return {
    ...actual,
    saveGoogleDriveFile: vi.fn(),
    downloadGoogleDriveFile: vi.fn(),
    getGoogleDriveItemMetadata: vi.fn(),
    renameGoogleDriveFile: vi.fn(),
  };
});

vi.mock('./recentDocumentsService', () => ({
  saveRecentDocument: vi.fn().mockResolvedValue([]),
  getRecentDocuments: vi.fn().mockResolvedValue([]),
  cleanupBlankRecentDocuments: vi.fn().mockResolvedValue(undefined),
}));

describe('saveCoordinator (Fase 1)', () => {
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
    useAppStore.setState({
      document: {
        title: 'Arquivo Teste.md',
        content: '# Conteúdo 1',
        oneDriveItemId: 'drive-item-123',
        lastSavedAt: null,
        isDirty: true,
        revision: 1,
        draftRevision: 0,
        sourceRevision: 0,
        docId: 'doc-test-1',
      },
      fileHandle: null,
      syncStatus: 'idle',
    });
    vi.stubGlobal('navigator', { onLine: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('salva no OneDrive com sucesso, avança sourceRevision e limpa isDirty', async () => {
    vi.mocked(oneDriveService.saveOneDriveFile).mockResolvedValueOnce({
      id: 'drive-item-123',
      name: 'Arquivo Teste.md',
      lastModifiedDateTime: '2026-10-21T12:00:00Z',
    });

    const result = await saveCoordinator.save();

    expect(result.status).toBe('ok');
    expect(result.sourceRevision).toBe(1);
    expect(oneDriveService.saveOneDriveFile).toHaveBeenCalledTimes(1);

    const doc = useAppStore.getState().document!;
    expect(doc.sourceRevision).toBe(1);
    expect(doc.isDirty).toBe(false);
    expect(useAppStore.getState().syncStatus).toBe('saved');
  });

  it('preserva isDirty: true se o usuário editou o documento enquanto o salvamento estava em voo', async () => {
    let finishPut: (val: any) => void;
    const putPromise = new Promise((resolve) => {
      finishPut = resolve;
    });

    vi.mocked(oneDriveService.saveOneDriveFile).mockReturnValueOnce(putPromise as any);

    // Inicia o salvamento da revisão 1
    const savePromise = saveCoordinator.save();
    expect(saveCoordinator.isSaving()).toBe(true);

    // Usuário digita uma nova letra enquanto o PUT viaja (revisão sobe para 2)
    useAppStore.getState().updateDocumentContent('# Conteúdo 1 + novo texto');
    expect(useAppStore.getState().document!.revision).toBe(2);

    // Conclui o PUT
    finishPut!({
      id: 'drive-item-123',
      name: 'Arquivo Teste.md',
      lastModifiedDateTime: '2026-10-21T12:00:05Z',
    });

    const result = await savePromise;
    expect(result.status).toBe('ok');

    // sourceRevision avançou para a revisão gravada (1), mas isDirty é TRUE porque revision (2) > sourceRevision (1)
    const doc = useAppStore.getState().document!;
    expect(doc.sourceRevision).toBe(1);
    expect(doc.revision).toBe(2);
    expect(doc.isDirty).toBe(true);
  });

  it('coalesce múltiplas chamadas concorrentes em uma única gravação subsequente', async () => {
    let finishFirstPut: (val: any) => void;
    const firstPutPromise = new Promise((resolve) => {
      finishFirstPut = resolve;
    });

    vi.mocked(oneDriveService.saveOneDriveFile)
      .mockReturnValueOnce(firstPutPromise as any)
      .mockResolvedValueOnce({
        id: 'drive-item-123',
        name: 'Arquivo Teste.md',
        lastModifiedDateTime: '2026-10-21T12:00:10Z',
      });

    // 1º pedido em voo
    const p1 = saveCoordinator.save();

    // 2 novas edições e 2 novas tentativas de salvar durante o voo do primeiro
    useAppStore.getState().updateDocumentContent('# Conteúdo v2');
    const p2 = saveCoordinator.save();

    useAppStore.getState().updateDocumentContent('# Conteúdo v3');
    const p3 = saveCoordinator.save();

    // Apenas 1 PUT está em voo neste momento
    expect(oneDriveService.saveOneDriveFile).toHaveBeenCalledTimes(1);

    // Finaliza o 1º PUT
    finishFirstPut!({
      id: 'drive-item-123',
      name: 'Arquivo Teste.md',
      lastModifiedDateTime: '2026-10-21T12:00:00Z',
    });

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

    expect(r1.status).toBe('ok');
    expect(r2.status).toBe('ok');
    expect(r3.status).toBe('ok');

    // Ao invés de 3 PUTs, foram feitos exatamente 2 PUTs (1 inicial + 1 coalescido com v3)
    expect(oneDriveService.saveOneDriveFile).toHaveBeenCalledTimes(2);

    const doc = useAppStore.getState().document!;
    expect(doc.isDirty).toBe(false);
    expect(doc.sourceRevision).toBe(doc.revision);
  });

  it('retorna offline quando a rede estiver indisponível para OneDrive', async () => {
    vi.stubGlobal('navigator', { onLine: false });

    const result = await saveCoordinator.save();
    expect(result.status).toBe('offline');
    expect(useAppStore.getState().syncStatus).toBe('offline-pending');
    expect(oneDriveService.saveOneDriveFile).not.toHaveBeenCalled();
  });

  it('grava em arquivo local quando fileHandle estiver presente', async () => {
    const mockWritable = {
      write: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const mockHandle = {
      createWritable: vi.fn().mockResolvedValue(mockWritable),
    };

    useAppStore.setState({
      document: {
        title: 'Local.md',
        content: '# Texto Local',
        oneDriveItemId: null,
        lastSavedAt: null,
        isDirty: true,
        revision: 1,
        draftRevision: 0,
        sourceRevision: 0,
        docId: 'doc-local-1',
      },
      fileHandle: mockHandle as any,
    });

    const result = await saveCoordinator.save();
    expect(result.status).toBe('ok');
    expect(mockHandle.createWritable).toHaveBeenCalled();
    expect(mockWritable.write).toHaveBeenCalledWith('# Texto Local');
    expect(mockWritable.close).toHaveBeenCalled();

    const doc = useAppStore.getState().document!;
    expect(doc.sourceRevision).toBe(1);
    expect(doc.isDirty).toBe(false);
  });

  it('Fase 3: envia eTag para saveOneDriveFile e lida com conflito 412 abrindo CloudConflictModal', async () => {
    useAppStore.setState({
      document: {
        title: 'Cloud.md',
        content: '# Local Changes',
        oneDriveItemId: 'item-conflict',
        lastSavedAt: null,
        isDirty: true,
        revision: 2,
        draftRevision: 1,
        sourceRevision: 1,
        docId: 'doc-conflict',
        cloudETag: 'W/"etag-old"',
      },
    });

    const error412: any = new Error('412 Precondition Failed');
    error412.status = 412;
    vi.mocked(oneDriveService.saveOneDriveFile).mockRejectedValueOnce(error412);
    vi.mocked(oneDriveService.downloadOneDriveFile).mockResolvedValueOnce('# Nuvem Mais Recente');

    const result = await saveCoordinator.save();
    expect(result.status).toBe('conflict');
    expect(oneDriveService.saveOneDriveFile).toHaveBeenCalledWith('item-conflict', '# Local Changes', 'W/"etag-old"');

    const conflict = useAppStore.getState().cloudConflict;
    expect(conflict).not.toBeNull();
    expect(conflict?.cloudContent).toBe('# Nuvem Mais Recente');
  });

  it('Fase 3: detecta alteração externa em arquivo local e retorna status conflict', async () => {
    const mockFile = {
      lastModified: 2000000,
      text: vi.fn().mockResolvedValue('# Mudou no bloco de notas'),
    };
    const mockHandle = {
      getFile: vi.fn().mockResolvedValue(mockFile),
      createWritable: vi.fn(),
    };

    useAppStore.setState({
      document: {
        title: 'Local.md',
        content: '# Minha edição no app',
        oneDriveItemId: null,
        lastSavedAt: null,
        isDirty: true,
        revision: 2,
        draftRevision: 1,
        sourceRevision: 1,
        docId: 'doc-local-ext',
        localLastModified: 1000000, // Arquivo foi alterado externamente com timestamp 2000000
      },
      fileHandle: mockHandle as any,
    });

    const result = await saveCoordinator.save();
    expect(result.status).toBe('conflict');
    expect(mockHandle.createWritable).not.toHaveBeenCalled();

    const conflict = useAppStore.getState().cloudConflict;
    expect(conflict).not.toBeNull();
    expect(conflict?.cloudContent).toBe('# Mudou no bloco de notas');
  });

  it('renomeia o arquivo no OneDrive via renameOneDriveFile quando o título local mudou em relação ao nome na nuvem', async () => {
    useAppStore.setState({
      document: {
        title: 'Nome Novo Pela Aba.md',
        content: '# Conteúdo 1',
        oneDriveItemId: 'drive-item-123',
        lastSavedAt: null,
        isDirty: true,
        revision: 2,
        draftRevision: 1,
        sourceRevision: 1,
        docId: 'doc-test-rename',
      },
      fileHandle: null,
      syncStatus: 'idle',
    });

    // PUT /content retorna o nome antigo que ainda estava no OneDrive
    vi.mocked(oneDriveService.saveOneDriveFile).mockResolvedValueOnce({
      id: 'drive-item-123',
      name: 'Nome Antigo.md',
      lastModifiedDateTime: '2026-10-21T12:00:00Z',
      eTag: 'W/"etag-1"',
    });

    // PATCH /items/{id} aplica o novo nome e retorna o novo eTag
    vi.mocked(oneDriveService.renameOneDriveFile).mockResolvedValueOnce({
      id: 'drive-item-123',
      name: 'Nome Novo Pela Aba.md',
      lastModifiedDateTime: '2026-10-21T12:00:02Z',
      eTag: 'W/"etag-2"',
    });

    const result = await saveCoordinator.save();

    expect(result.status).toBe('ok');
    expect(oneDriveService.saveOneDriveFile).toHaveBeenCalledTimes(1);
    expect(oneDriveService.renameOneDriveFile).toHaveBeenCalledWith('drive-item-123', 'Nome Novo Pela Aba.md');

    const doc = useAppStore.getState().document!;
    expect(doc.title).toBe('Nome Novo Pela Aba.md');
    expect(doc.cloudETag).toBe('W/"etag-2"');
    expect(doc.isDirty).toBe(false);
  });

  it('Modo Pull (OneDrive): quando sem alterações locais, puxa versão mais recente da nuvem', async () => {
    useAppStore.setState({
      document: {
        title: 'Nuvem.md',
        content: '# Versão Antiga',
        oneDriveItemId: 'drive-pull-1',
        lastSavedAt: '10:00:00',
        isDirty: false,
        revision: 1,
        draftRevision: 1,
        sourceRevision: 1,
        docId: 'doc-pull-od',
        cloudETag: 'W/"etag-1"',
      },
      fileHandle: null,
      syncStatus: 'saved',
    });

    vi.mocked(oneDriveService.getOneDriveItemMetadata).mockResolvedValueOnce({
      id: 'drive-pull-1',
      name: 'Nuvem.md',
      lastModifiedDateTime: '2026-11-21T12:00:00Z',
      eTag: 'W/"etag-2"',
    });
    vi.mocked(oneDriveService.downloadOneDriveFile).mockResolvedValueOnce('# Versão Nova da Nuvem');

    const result = await saveCoordinator.save();

    expect(result.status).toBe('ok');
    expect(oneDriveService.saveOneDriveFile).not.toHaveBeenCalled();
    expect(oneDriveService.downloadOneDriveFile).toHaveBeenCalledWith('drive-pull-1');

    const doc = useAppStore.getState().document!;
    expect(doc.content).toBe('# Versão Nova da Nuvem');
    expect(doc.cloudETag).toBe('W/"etag-2"');
    expect(doc.isDirty).toBe(false);
    expect(doc.revision).toBe(doc.sourceRevision);
    expect(recentDocumentsService.saveRecentDocument).toHaveBeenCalled();
  });

  it('Modo Pull (Arquivo Local): quando sem alterações locais, relê alterações externas do disco', async () => {
    const mockFile = {
      name: 'Local.md',
      lastModified: 3000000,
      text: vi.fn().mockResolvedValue('# Conteúdo Atualizado no Disco'),
    };
    const mockHandle = {
      getFile: vi.fn().mockResolvedValue(mockFile),
      createWritable: vi.fn(),
    };

    useAppStore.setState({
      document: {
        title: 'Local.md',
        content: '# Conteúdo Inicial',
        oneDriveItemId: null,
        lastSavedAt: '10:00:00',
        isDirty: false,
        revision: 0,
        draftRevision: 0,
        sourceRevision: 0,
        docId: 'doc-pull-local',
        localLastModified: 1000000,
      },
      fileHandle: mockHandle as any,
      syncStatus: 'saved',
    });

    const result = await saveCoordinator.save();

    expect(result.status).toBe('ok');
    expect(mockHandle.createWritable).not.toHaveBeenCalled();
    expect(mockHandle.getFile).toHaveBeenCalledTimes(1);

    const doc = useAppStore.getState().document!;
    expect(doc.content).toBe('# Conteúdo Atualizado no Disco');
    expect(doc.localLastModified).toBe(3000000);
    expect(doc.isDirty).toBe(false);
    expect(doc.revision).toBe(doc.sourceRevision);
  });

  it('Trava Anti-Apagão: bloqueia sincronização quando documento é stub não hidratado (storedInDb: true e vazio)', async () => {
    useAppStore.setState({
      document: {
        title: 'Stub.md',
        content: '',
        storedInDb: true,
        oneDriveItemId: 'drive-stub',
        lastSavedAt: null,
        isDirty: true,
        revision: 1,
        draftRevision: 0,
        sourceRevision: 0,
        docId: 'doc-stub',
      },
      fileHandle: null,
    });

    const result = await saveCoordinator.save();

    expect(result.status).toBe('error');
    expect(oneDriveService.saveOneDriveFile).not.toHaveBeenCalled();
    expect(oneDriveService.downloadOneDriveFile).not.toHaveBeenCalled();
  });

  it('Google Drive (Push): salva conteúdo no Google Drive, atualiza eTag e limpa isDirty', async () => {
    useAppStore.setState({
      document: {
        title: 'Nota Drive.md',
        content: '# Conteúdo Google Drive',
        oneDriveItemId: null,
        cloudProvider: 'googledrive',
        cloudItemId: 'gd-file-1',
        lastSavedAt: null,
        isDirty: true,
        revision: 2,
        draftRevision: 1,
        sourceRevision: 1,
        docId: 'googledrive:gd-file-1',
        cloudETag: 'gdv:1:abc',
      },
      fileHandle: null,
      syncStatus: 'idle',
    });

    vi.mocked(googleDriveService.saveGoogleDriveFile).mockResolvedValueOnce({
      id: 'gd-file-1',
      name: 'Nota Drive.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-01T14:00:00Z',
      eTag: 'gdv:2:def',
    });

    const result = await saveCoordinator.save();

    expect(result.status).toBe('ok');
    expect(result.message).toContain('Google Drive');
    expect(googleDriveService.saveGoogleDriveFile).toHaveBeenCalledWith(
      'gd-file-1',
      '# Conteúdo Google Drive',
      'gdv:1:abc',
      undefined
    );

    const doc = useAppStore.getState().document!;
    expect(doc.cloudETag).toBe('gdv:2:def');
    expect(doc.isDirty).toBe(false);
    expect(useAppStore.getState().cloudAuthStatus.googledrive).toBe('connected');
  });

  it('Google Drive (Pull): quando sem alterações locais, baixa versão atualizada do Google Drive', async () => {
    useAppStore.setState({
      document: {
        title: 'Drive Pull.md',
        content: '# Antigo',
        oneDriveItemId: null,
        cloudProvider: 'googledrive',
        cloudItemId: 'gd-pull-1',
        lastSavedAt: null,
        isDirty: false,
        revision: 1,
        draftRevision: 1,
        sourceRevision: 1,
        docId: 'googledrive:gd-pull-1',
        cloudETag: 'gdv:1:a',
      },
      fileHandle: null,
      syncStatus: 'saved',
    });

    vi.mocked(googleDriveService.getGoogleDriveItemMetadata).mockResolvedValueOnce({
      id: 'gd-pull-1',
      name: 'Drive Pull.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-01T15:00:00Z',
      eTag: 'gdv:2:b',
    });
    vi.mocked(googleDriveService.downloadGoogleDriveFile).mockResolvedValueOnce('# Novo do Drive');

    const result = await saveCoordinator.save();

    expect(result.status).toBe('ok');
    const doc = useAppStore.getState().document!;
    expect(doc.content).toBe('# Novo do Drive');
    expect(doc.cloudETag).toBe('gdv:2:b');
    expect(doc.isDirty).toBe(false);
  });

  it('Google Drive (Auth Expired): marca cloudAuthStatus como expired e syncStatus auth-expired', async () => {
    useAppStore.setState({
      document: {
        title: 'Expirado.md',
        content: '# Texto',
        oneDriveItemId: null,
        cloudProvider: 'googledrive',
        cloudItemId: 'gd-auth-1',
        lastSavedAt: null,
        isDirty: true,
        revision: 1,
        draftRevision: 0,
        sourceRevision: 0,
        docId: 'googledrive:gd-auth-1',
      },
      fileHandle: null,
      syncStatus: 'idle',
    });

    vi.mocked(googleDriveService.saveGoogleDriveFile).mockRejectedValueOnce(
      new CloudError('AUTH_REQUIRED', 'googledrive', 'Sessão expirada.', { status: 401 })
    );

    const result = await saveCoordinator.save({ interactive: false });

    expect(result.status).toBe('auth');
    expect(useAppStore.getState().cloudAuthStatus.googledrive).toBe('expired');
    expect(useAppStore.getState().syncStatus).toBe('auth-expired');
  });

  it('preserva cloudETag atualizado caso saveFile suceda mas renameFile falhe em seguida', async () => {
    useAppStore.setState({
      document: {
        title: 'Renomeado.md',
        content: '# Conteúdo',
        oneDriveItemId: null,
        cloudProvider: 'googledrive',
        cloudItemId: 'gd-partial-1',
        lastSavedAt: null,
        isDirty: true,
        revision: 2,
        draftRevision: 1,
        sourceRevision: 1,
        docId: 'googledrive:gd-partial-1',
        cloudETag: 'gdv:1:old',
      },
      fileHandle: null,
      syncStatus: 'idle',
    });

    vi.mocked(googleDriveService.saveGoogleDriveFile).mockResolvedValueOnce({
      id: 'gd-partial-1',
      name: 'Original.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-01T16:00:00Z',
      eTag: 'gdv:2:saved',
    });
    vi.mocked(googleDriveService.renameGoogleDriveFile).mockRejectedValueOnce(
      new Error('Falha transitória ao renomear')
    );

    const result = await saveCoordinator.save();

    expect(result.status).toBe('error');
    const doc = useAppStore.getState().document!;
    expect(doc.cloudETag).toBe('gdv:2:saved');
  });

  it('preserva isDirty: true e syncStatus: idle se houver edições pendentes no bridge durante o upload', async () => {
    let finishPut: (val: any) => void;
    const putPromise = new Promise((resolve) => {
      finishPut = resolve;
    });

    useAppStore.setState({
      document: {
        title: 'Grifos.md',
        content: '# Grifo 1',
        oneDriveItemId: null,
        cloudProvider: 'googledrive',
        cloudItemId: 'gd-bridge-1',
        lastSavedAt: null,
        isDirty: true,
        revision: 1,
        draftRevision: 0,
        sourceRevision: 0,
        docId: 'googledrive:gd-bridge-1',
        cloudETag: 'gdmd5:hash-0',
      },
      fileHandle: null,
      syncStatus: 'idle',
    });

    vi.mocked(googleDriveService.saveGoogleDriveFile).mockReturnValueOnce(putPromise as any);

    const savePromise = saveCoordinator.save();
    // Usuário faz o 2º grifo no editor enquanto o 1º ainda está sendo enviado
    markBridgeDirty();

    finishPut!({
      id: 'gd-bridge-1',
      name: 'Grifos.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:00:00Z',
      eTag: 'gdmd5:hash-1',
    });

    const result = await savePromise;
    expect(result.status).toBe('ok');

    const state = useAppStore.getState();
    expect(state.document?.isDirty).toBe(true);
    expect(state.syncStatus).toBe('idle');
  });

  it('resolve silenciosamente 412 quando o conteúdo remoto já é idêntico ao local', async () => {
    useAppStore.setState({
      document: {
        title: 'Idem.md',
        content: '# Mesmo conteúdo',
        oneDriveItemId: null,
        cloudProvider: 'googledrive',
        cloudItemId: 'gd-same-1',
        lastSavedAt: null,
        isDirty: true,
        revision: 2,
        draftRevision: 1,
        sourceRevision: 1,
        docId: 'googledrive:gd-same-1',
        cloudETag: 'gdmd5:old',
      },
      fileHandle: null,
      syncStatus: 'idle',
      cloudConflict: null,
    });

    vi.mocked(googleDriveService.saveGoogleDriveFile).mockRejectedValueOnce(
      new CloudError('CONFLICT', 'googledrive', '412', { status: 412 })
    );
    vi.mocked(googleDriveService.getGoogleDriveItemMetadata).mockResolvedValueOnce({
      id: 'gd-same-1',
      name: 'Idem.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:05:00Z',
      eTag: 'gdmd5:new',
    });
    vi.mocked(googleDriveService.downloadGoogleDriveFile).mockResolvedValueOnce('# Mesmo conteúdo');

    const result = await saveCoordinator.save();
    expect(result.status).toBe('ok');
    expect(useAppStore.getState().cloudConflict).toBeNull();
    expect(useAppStore.getState().document?.cloudETag).toBe('gdmd5:new');
    expect(useAppStore.getState().document?.isDirty).toBe(false);
    expect(useAppStore.getState().syncStatus).toBe('saved');
  });

  it('em conflito 412 real preserva cloudETag/modifiedTime reais e mantém syncStatus idle', async () => {
    useAppStore.setState({
      document: {
        title: 'ConflitoReal.md',
        content: '# Edição local',
        oneDriveItemId: null,
        cloudProvider: 'googledrive',
        cloudItemId: 'gd-real-conflict',
        lastSavedAt: null,
        isDirty: true,
        revision: 2,
        draftRevision: 1,
        sourceRevision: 1,
        docId: 'googledrive:gd-real-conflict',
        cloudETag: 'gdmd5:old',
      },
      fileHandle: null,
      syncStatus: 'idle',
      cloudConflict: null,
    });

    vi.mocked(googleDriveService.saveGoogleDriveFile).mockRejectedValueOnce(
      new CloudError('CONFLICT', 'googledrive', '412', { status: 412 })
    );
    vi.mocked(googleDriveService.getGoogleDriveItemMetadata).mockResolvedValueOnce({
      id: 'gd-real-conflict',
      name: 'ConflitoReal.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:10:00Z',
      eTag: 'gdmd5:remote-v2',
    });
    vi.mocked(googleDriveService.downloadGoogleDriveFile).mockResolvedValueOnce('# Edição remota');

    const result = await saveCoordinator.save();
    expect(result.status).toBe('conflict');
    expect(useAppStore.getState().syncStatus).toBe('idle');
    expect(useAppStore.getState().cloudConflict).toEqual({
      cloudModified: '2026-12-08T16:10:00Z',
      cloudContent: '# Edição remota',
      cloudETag: 'gdmd5:remote-v2',
    });
  });

  it('atualiza o snapshot da aba original quando o usuário troca de aba durante o upload', async () => {
    let finishPut: (val: any) => void;
    const putPromise = new Promise((resolve) => {
      finishPut = resolve;
    });

    const originalDoc = {
      title: 'Aba1.md',
      content: '# Conteúdo Aba 1',
      oneDriveItemId: null,
      cloudProvider: 'googledrive' as const,
      cloudItemId: 'gd-tab-1',
      lastSavedAt: null,
      isDirty: true,
      revision: 1,
      draftRevision: 0,
      sourceRevision: 0,
      docId: 'googledrive:gd-tab-1',
      cloudETag: 'gdmd5:tab1-old',
    };

    useAppStore.setState({
      tabs: [
        {
          id: 'tab-1',
          title: 'Aba1.md',
          isDirty: true,
          docId: 'googledrive:gd-tab-1',
          cloudProvider: 'googledrive',
          cloudItemId: 'gd-tab-1',
          snapshot: originalDoc,
        },
        {
          id: 'tab-2',
          title: 'Aba2.md',
          isDirty: false,
          docId: 'doc-tab-2',
          snapshot: {
            title: 'Aba2.md',
            content: '# Aba 2',
            oneDriveItemId: null,
            lastSavedAt: null,
            isDirty: false,
            revision: 0,
            draftRevision: 0,
            sourceRevision: 0,
            docId: 'doc-tab-2',
          },
        },
      ],
      activeTabId: 'tab-1',
      document: originalDoc,
      fileHandle: null,
    });

    vi.mocked(googleDriveService.saveGoogleDriveFile).mockReturnValueOnce(putPromise as any);

    const savePromise = saveCoordinator.save();

    // Troca para a aba 2 enquanto o upload da aba 1 está em andamento
    await useAppStore.getState().switchTab('tab-2');

    finishPut!({
      id: 'gd-tab-1',
      name: 'Aba1.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:12:00Z',
      eTag: 'gdmd5:tab1-new',
    });

    const result = await savePromise;
    expect(result.status).toBe('ok');

    const tab1 = useAppStore.getState().tabs.find((t) => t.id === 'tab-1');
    expect(tab1?.isDirty).toBe(false);
    expect(tab1?.snapshot?.cloudETag).toBe('gdmd5:tab1-new');
    expect(tab1?.snapshot?.sourceRevision).toBe(1);
  });

  it('recupera de eventual consistency do Google Drive quando 412 retorna brevemente eTag recém-substituído', async () => {
    useAppStore.setState({
      document: {
        title: 'Sequencia.md',
        content: '# Grifo 1',
        oneDriveItemId: null,
        cloudProvider: 'googledrive',
        cloudItemId: 'gd-ec-1',
        lastSavedAt: null,
        isDirty: true,
        revision: 1,
        draftRevision: 0,
        sourceRevision: 0,
        docId: 'googledrive:gd-ec-1',
        cloudETag: 'gdmd5:v0',
      },
      fileHandle: null,
      syncStatus: 'idle',
      cloudConflict: null,
    });

    // 1º upload: v0 -> v1 (registra v0 em recentSupersededETags)
    vi.mocked(googleDriveService.saveGoogleDriveFile).mockResolvedValueOnce({
      id: 'gd-ec-1',
      name: 'Sequencia.md',
      provider: 'googledrive',
      lastModifiedDateTime: '2026-12-08T16:15:00Z',
      eTag: 'gdmd5:v1',
    });

    const first = await saveCoordinator.save();
    expect(first.status).toBe('ok');

    // 2º upload rápido: sofre 412 porque Drive devolveu v0 brevemente, depois converge para v1 e conclui
    useAppStore.getState().updateDocumentContent('# Grifo 1 + Grifo 2');

    vi.mocked(googleDriveService.saveGoogleDriveFile)
      .mockRejectedValueOnce(new CloudError('CONFLICT', 'googledrive', '412', { status: 412 }))
      .mockResolvedValueOnce({
        id: 'gd-ec-1',
        name: 'Sequencia.md',
        provider: 'googledrive',
        lastModifiedDateTime: '2026-12-08T16:15:02Z',
        eTag: 'gdmd5:v2',
      });

    vi.mocked(googleDriveService.getGoogleDriveItemMetadata)
      .mockResolvedValueOnce({
        id: 'gd-ec-1',
        name: 'Sequencia.md',
        provider: 'googledrive',
        lastModifiedDateTime: '2026-12-08T16:14:59Z',
        eTag: 'gdmd5:v0',
      })
      .mockResolvedValueOnce({
        id: 'gd-ec-1',
        name: 'Sequencia.md',
        provider: 'googledrive',
        lastModifiedDateTime: '2026-12-08T16:15:00Z',
        eTag: 'gdmd5:v1',
      });

    const second = await saveCoordinator.save();
    expect(second.status).toBe('ok');
    expect(useAppStore.getState().cloudConflict).toBeNull();
    expect(useAppStore.getState().document?.cloudETag).toBe('gdmd5:v2');
  });
});
