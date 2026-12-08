import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  listGoogleDriveItems,
  downloadGoogleDriveFile,
  getGoogleDriveItemMetadata,
  saveGoogleDriveFile,
  createGoogleDriveFile,
  createGoogleDriveFolder,
  renameGoogleDriveItem,
  deleteGoogleDriveItem,
  moveGoogleDriveItem,
  copyGoogleDriveFile,
  searchGoogleDriveItems,
  buildGoogleVersionTag,
} from './googleDriveService';
import * as googleAuthService from './googleAuthService';
import { isCloudError } from './cloudTypes';

describe('googleDriveService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(googleAuthService, 'getGoogleAccessToken').mockResolvedValue('mock-google-token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('listGoogleDriveItems pagina resultados via nextPageToken e filtra pastas e .md/.txt', async () => {
    let call = 0;
    const mockFetch = vi.fn().mockImplementation(() => {
      call++;
      if (call === 1) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            nextPageToken: 'page-2',
            files: [
              { id: 'f1', name: 'Pasta', mimeType: 'application/vnd.google-apps.folder', modifiedTime: '2026-12-01T10:00:00Z' },
              { id: 'img1', name: 'foto.png', mimeType: 'image/png', modifiedTime: '2026-12-01T10:00:00Z' },
            ],
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          files: [
            {
              id: 'd1',
              name: 'Nota.md',
              mimeType: 'text/markdown',
              size: '512',
              modifiedTime: '2026-12-01T11:00:00Z',
              version: '4',
              headRevisionId: 'rev-4',
              md5Checksum: 'hash-4',
            },
          ],
        }),
      });
    });
    vi.stubGlobal('fetch', mockFetch);

    const items = await listGoogleDriveItems();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(items).toHaveLength(2);
    expect(items[0].folder).toBeDefined();
    expect(items[1].name).toBe('Nota.md');
    expect(items[1].provider).toBe('googledrive');
    expect(items[1].eTag).toBe('gdmd5:hash-4');
  });

  it('downloadGoogleDriveFile baixa conteúdo textual', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '# Texto no Google Drive',
    });
    vi.stubGlobal('fetch', mockFetch);

    const content = await downloadGoogleDriveFile('file-1');
    expect(content).toBe('# Texto no Google Drive');
    expect(mockFetch.mock.calls[0][0]).toContain('/drive/v3/files/file-1?alt=media');
    expect(mockFetch.mock.calls[0][1].cache).toBe('no-store');
  });

  it('getGoogleDriveItemMetadata lança NOT_FOUND se arquivo estiver na lixeira (trashed)', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'file-trashed',
        name: 'Apagado.md',
        trashed: true,
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(getGoogleDriveItemMetadata('file-trashed')).rejects.toMatchObject({
      name: 'CloudError',
      code: 'NOT_FOUND',
      status: 404,
    });
  });

  it('saveGoogleDriveFile detecta conflito remoto via version/eTag antes de sobrescrever (412)', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'file-1',
        name: 'Doc.md',
        modifiedTime: '2026-12-01T12:00:00Z',
        version: '9',
        md5Checksum: 'abc',
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    let caught: unknown;
    try {
      await saveGoogleDriveFile('file-1', '# Meu texto', 'gdv:8:old');
    } catch (err) {
      caught = err;
    }

    expect(isCloudError(caught)).toBe(true);
    if (isCloudError(caught)) {
      expect(caught.code).toBe('CONFLICT');
      expect(caught.status).toBe(412);
    }
    expect(mockFetch).toHaveBeenCalledTimes(1); // abortou antes do PATCH de upload
  });

  it('saveGoogleDriveFile envia PATCH uploadType=media quando eTag coincide', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'file-1',
          name: 'Doc.md',
          modifiedTime: '2026-12-01T12:00:00Z',
          version: '8',
          md5Checksum: 'old',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'file-1',
          name: 'Doc.md',
          modifiedTime: '2026-12-01T12:05:00Z',
          version: '9',
          md5Checksum: 'new',
        }),
      });
    vi.stubGlobal('fetch', mockFetch);

    const updated = await saveGoogleDriveFile('file-1', '# Novo', 'gdmd5:old');
    expect(updated.eTag).toBe('gdmd5:new');
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1][0]).toContain('/upload/drive/v3/files/file-1?uploadType=media');
  });

  it('buildGoogleVersionTag prioriza md5Checksum, usa headRevisionId como fallback e ignora version', () => {
    expect(buildGoogleVersionTag('abc123', 'rev-9')).toBe('gdmd5:abc123');
    expect(buildGoogleVersionTag(undefined, 'rev-9')).toBe('gdrev:rev-9');
    expect(buildGoogleVersionTag(undefined, undefined)).toBeUndefined();
  });

  it('saveGoogleDriveFile NÃO lança 412 quando version sobe em background mas md5Checksum permanece igual', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'file-1',
          name: 'Doc.md',
          modifiedTime: '2026-12-01T12:00:05Z',
          version: '11',
          md5Checksum: 'same-hash',
          headRevisionId: 'rev-2',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'file-1',
          name: 'Doc.md',
          modifiedTime: '2026-12-01T12:00:10Z',
          version: '12',
          md5Checksum: 'new-hash',
          headRevisionId: 'rev-3',
        }),
      });
    vi.stubGlobal('fetch', mockFetch);

    // Mesmo que o cliente tenha tag legada com version 8, o md5Checksum coincide
    const updated = await saveGoogleDriveFile('file-1', '# Segundo grifo', 'gdv:8:same-hash');
    expect(updated.eTag).toBe('gdmd5:new-hash');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('saveGoogleDriveFile aceita migração de tag legada gdv: e lança 412 quando md5Checksum realmente muda', async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'file-1',
        name: 'Doc.md',
        modifiedTime: '2026-12-01T12:00:05Z',
        version: '9',
        md5Checksum: 'different-hash',
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(
      saveGoogleDriveFile('file-1', '# Meu texto', 'gdv:8:old-hash')
    ).rejects.toMatchObject({
      name: 'CloudError',
      code: 'CONFLICT',
      status: 412,
    });
  });

  it('getGoogleDriveItemMetadata passa cache: no-store', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'file-1',
        name: 'Doc.md',
        modifiedTime: '2026-12-01T12:00:00Z',
        md5Checksum: 'hash-1',
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const meta = await getGoogleDriveItemMetadata('file-1');
    expect(meta.eTag).toBe('gdmd5:hash-1');
    expect(mockFetch.mock.calls[0][1].cache).toBe('no-store');
  });

  it('createGoogleDriveFile cria arquivo multipart resolvendo colisão com sufixo (1)', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'new-1',
        name: 'Notas (1).md',
        modifiedTime: '2026-12-01T12:00:00Z',
        version: '1',
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const created = await createGoogleDriveFile('folder-1', 'Notas.md', '# Olá', ['Notas.md']);
    expect(created.name).toBe('Notas (1).md');
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toContain('/upload/drive/v3/files?uploadType=multipart');
    expect(init.headers['Content-Type']).toContain('multipart/related; boundary=');
    expect(init.body).toContain('"name":"Notas (1).md"');
    expect(init.body).toContain('# Olá');
  });

  it('createGoogleDriveFolder bloqueia nome duplicado na pasta', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        files: [{ id: 'f1', name: 'Projetos', mimeType: 'application/vnd.google-apps.folder' }],
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(createGoogleDriveFolder('root', 'projetos')).rejects.toThrow(
      'Já existe uma pasta ou arquivo chamado "projetos" neste local.'
    );
  });

  it('deleteGoogleDriveItem envia para lixeira (trashed: true)', async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', mockFetch);

    await deleteGoogleDriveItem('item-del');
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toContain('/drive/v3/files/item-del');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ trashed: true });
  });

  it('moveGoogleDriveItem bloqueia mover pasta para dentro de si mesma ou subpasta descendente', async () => {
    await expect(moveGoogleDriveItem('folder-a', 'folder-a')).rejects.toThrow(
      'Não é possível mover uma pasta para dentro de si mesma.'
    );

    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'folder-a',
          name: 'A',
          mimeType: 'application/vnd.google-apps.folder',
          parents: ['root'],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'folder-b',
          parents: ['folder-a'],
        }),
      });
    vi.stubGlobal('fetch', mockFetch);

    await expect(moveGoogleDriveItem('folder-a', 'folder-b')).rejects.toThrow(
      'Não é possível mover uma pasta para dentro de si mesma.'
    );
  });

  it('copyGoogleDriveFile usa endpoint nativo /copy', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'copy-1',
        name: 'Doc (1).md',
        modifiedTime: '2026-12-01T12:00:00Z',
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const copied = await copyGoogleDriveFile('src-1', 'Doc.md', 'folder-dest', ['Doc.md']);
    expect(copied.name).toBe('Doc (1).md');
    expect(mockFetch.mock.calls[0][0]).toContain('/drive/v3/files/src-1/copy');
  });

  it('renameGoogleDriveItem normaliza extensão de arquivo', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'f1', name: 'Velho.md', parents: ['root'] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ files: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'f1', name: 'Novo Nome.md', modifiedTime: '2026-12-01T12:00:00Z' }),
      });
    vi.stubGlobal('fetch', mockFetch);

    const renamed = await renameGoogleDriveItem('f1', 'Novo Nome', false);
    expect(renamed.name).toBe('Novo Nome.md');
  });

  it('searchGoogleDriveItems pesquisa globalmente e resolve nome da pasta pai', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          files: [
            {
              id: 'doc-1',
              name: 'Contrato.md',
              mimeType: 'text/markdown',
              parents: ['dir-9'],
              modifiedTime: '2026-12-01T12:00:00Z',
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'dir-9', name: 'Jurídico' }),
      });
    vi.stubGlobal('fetch', mockFetch);

    const results = await searchGoogleDriveItems('contrato');
    expect(results).toHaveLength(1);
    expect(results[0].parentReference?.path).toBe('/Jurídico');
  });
});
