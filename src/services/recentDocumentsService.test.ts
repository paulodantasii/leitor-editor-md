import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DocumentState } from '../types';

const idb = new Map<string, unknown>();

vi.mock('idb-keyval', () => ({
  get: vi.fn(async (key: string) => idb.get(key)),
  set: vi.fn(async (key: string, value: unknown) => {
    idb.set(key, value);
  }),
  del: vi.fn(async (key: string) => {
    idb.delete(key);
  }),
}));

vi.mock('./oneDriveService', () => ({
  downloadOneDriveFile: vi.fn(),
  getOneDriveItemMetadata: vi.fn(),
}));

import {
  saveRecentDocument,
  getRecentDocuments,
  cleanupBlankRecentDocuments,
  getDocumentFullData,
  loadRecentDocumentWithCloudSync,
  applyRecentsEvictionRule,
  getDocumentVersions,
  saveDocumentVersionSnapshot,
  deleteDocumentVersion,
  MAX_VERSIONS_PER_DOCUMENT,
} from './recentDocumentsService';
import { isBlankUntitledDocument } from './documentUtils';

const makeDoc = (overrides: Partial<DocumentState>): DocumentState => ({
  title: 'Notas.md',
  content: '# Notas',
  oneDriveItemId: null,
  lastSavedAt: null,
  isDirty: false,
  revision: 0,
  draftRevision: 0,
  sourceRevision: 0,
  docId: 'doc-a',
  ...overrides,
});

describe('recentDocumentsService (Fase 0 & Fase 2)', () => {
  let mockStore: Record<string, string> = {};

  beforeEach(() => {
    idb.clear();
    mockStore = {};
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => mockStore[key] ?? null),
      setItem: vi.fn((key: string, value: string) => {
        mockStore[key] = value;
      }),
      removeItem: vi.fn((key: string) => {
        delete mockStore[key];
      }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('0.6: dois documentos diferentes com o mesmo título coexistem no histórico', async () => {
    await saveRecentDocument(makeDoc({ docId: 'doc-a', content: 'A' }));
    await saveRecentDocument(makeDoc({ docId: 'doc-b', content: 'B' }));

    const list = await getRecentDocuments();
    expect(list).toHaveLength(2);
    expect(list.map((i) => i.id).sort()).toEqual(['draft:doc-a', 'draft:doc-b']);

    // Cada documento gravado em sua própria chave
    const docA = await getDocumentFullData('draft:doc-a');
    const docB = await getDocumentFullData('draft:doc-b');
    expect(docA?.content).toBe('A');
    expect(docB?.content).toBe('B');
  });

  it('0.6: salvar o mesmo documento duas vezes não duplica a entrada', async () => {
    await saveRecentDocument(makeDoc({ docId: 'doc-a', content: 'v1' }));
    await saveRecentDocument(makeDoc({ docId: 'doc-a', content: 'v2' }));

    const list = await getRecentDocuments();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe('draft:doc-a');

    const fullDoc = await getDocumentFullData('draft:doc-a');
    expect(fullDoc?.content).toBe('v2');
  });

  it('Fase 2: editar um documento preserva lastOpenedAt original (só muda ao abrir)', async () => {
    await saveRecentDocument(makeDoc({ docId: 'doc-a', content: 'v1' }));
    const firstList = await getRecentDocuments();
    const initialOpenedAt = firstList[0].lastOpenedAt;

    // Aguarda um pequeno intervalo e edita o documento
    await new Promise((r) => setTimeout(r, 10));
    await saveRecentDocument(makeDoc({ docId: 'doc-a', content: 'v2' }));

    const secondList = await getRecentDocuments();
    // lastOpenedAt NÃO muda ao editar
    expect(secondList[0].lastOpenedAt).toBe(initialOpenedAt);
  });

  it('Fase 2: abrir documento atualiza lastOpenedAt e o move para o topo', async () => {
    await saveRecentDocument(makeDoc({ docId: 'doc-1', content: 'Primeiro' }));
    await new Promise((r) => setTimeout(r, 10));
    await saveRecentDocument(makeDoc({ docId: 'doc-2', content: 'Segundo' }));

    const before = await getRecentDocuments();
    expect(before[0].id).toBe('draft:doc-2');

    // Abre o documento doc-1
    await new Promise((r) => setTimeout(r, 10));
    const { doc } = await loadRecentDocumentWithCloudSync(before[1]);
    expect(doc.content).toBe('Primeiro');

    // Agora doc-1 está no topo
    const after = await getRecentDocuments();
    expect(after[0].id).toBe('draft:doc-1');
  });

  it('Fase 2: promoção de rascunho para OneDrive remove a chave draft antiga sem duplicar', async () => {
    // 1. Inicia como rascunho
    await saveRecentDocument(makeDoc({ docId: 'doc-abc', content: 'Texto inicial' }));
    expect(idb.has('doc:draft:doc-abc')).toBe(true);

    // 2. Salva no OneDrive mantendo o mesmo docId
    await saveRecentDocument(makeDoc({
      docId: 'doc-abc',
      oneDriveItemId: 'item-xyz',
      title: 'SalvoNoOneDrive.md',
      content: 'Texto atualizado',
    }));

    const list = await getRecentDocuments();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe('onedrive:item-xyz');
    expect(list[0].sourceType).toBe('onedrive');

    // A chave antiga foi descartada
    expect(idb.has('doc:draft:doc-abc')).toBe(false);
    // A chave nova foi criada
    expect(idb.has('doc:onedrive:item-xyz')).toBe(true);
  });

  it('Fase 2: migração automática do formato v1 para v2', async () => {
    idb.set('leitor_md_recent_documents_v1', [
      { id: 'local_1', title: 'Sem Título.md', content: '', oneDriveItemId: null, lastSavedAt: null, lastOpenedAt: 2, isOneDrive: false },
      { id: 'local_2', title: 'Meu Documento.md', content: '# Olá Mundo', oneDriveItemId: null, lastSavedAt: '10:00', lastOpenedAt: 1, isOneDrive: false },
      { id: 'onedrive_cloud1', title: 'Nuvem.md', content: '# Nuvem', oneDriveItemId: 'cloud1', lastSavedAt: '11:00', lastOpenedAt: 3, isOneDrive: true },
    ]);

    const list = await getRecentDocuments();
    // Entrada em branco foi descartada; sobram 2
    expect(list).toHaveLength(2);
    expect(list.map((i) => i.id)).toEqual(['onedrive:cloud1', 'draft:2']);

    // Chaves individuais criadas
    const cloudDoc = await getDocumentFullData('onedrive:cloud1');
    const localDoc = await getDocumentFullData('draft:2');
    expect(cloudDoc?.content).toBe('# Nuvem');
    expect(localDoc?.content).toBe('# Olá Mundo');
  });

  it('0.7: "Sem Título.md" em branco (inclusive só espaços/quebras) não entra no histórico', async () => {
    await saveRecentDocument(makeDoc({ title: 'Sem Título.md', content: '' }));
    await saveRecentDocument(makeDoc({ title: 'Sem Título.md', content: '\n  \n', docId: 'doc-b' }));

    expect(await getRecentDocuments()).toHaveLength(0);
  });

  it('0.7: "Sem Título.md" com texto aparece no histórico como Rascunho', async () => {
    await saveRecentDocument(makeDoc({ title: 'Sem Título.md', content: 'rascunho' }));
    const list = await getRecentDocuments();
    expect(list).toHaveLength(1);
    expect(list[0].sourceType).toBe('draft');
  });

  it('isBlankUntitledDocument: snapshot leve (storedInDb) e arquivos do OneDrive nunca são brancos', () => {
    expect(isBlankUntitledDocument({ title: 'Sem Título.md', content: '', storedInDb: true })).toBe(false);
    expect(isBlankUntitledDocument({ title: 'Sem Título.md', content: '', oneDriveItemId: 'abc' })).toBe(false);
    expect(isBlankUntitledDocument({ title: 'Outro.md', content: '' })).toBe(false);
    expect(isBlankUntitledDocument({ title: 'Sem Título.md', content: '   ' })).toBe(true);
  });

  describe('Fase 5: applyRecentsEvictionRule (Seção 5)', () => {
    it('não remove nenhum item se a lista estiver dentro do limite', () => {
      const items: any[] = [
        { id: 'draft:1', sourceType: 'draft', revision: 0, sourceRevision: 0 },
        { id: 'onedrive:1', sourceType: 'onedrive', revision: 1, sourceRevision: 1 },
      ];
      const { list, evictedIds, warningAllDrafts } = applyRecentsEvictionRule(items, 30);
      expect(list).toHaveLength(2);
      expect(evictedIds).toHaveLength(0);
      expect(warningAllDrafts).toBe(false);
    });

    it('ao atingir 31 itens, descarta primeiro o arquivo com fonte permanente e sincronizado', () => {
      // 30 rascunhos e 1 arquivo do OneDrive
      const items: any[] = [];
      for (let i = 1; i <= 30; i++) {
        items.push({
          id: `draft:${i}`,
          sourceType: 'draft',
          revision: 1,
          draftRevision: 1,
          sourceRevision: 0,
          lastOpenedAt: i,
        });
      }
      // Arquivo do OneDrive adicionado
      items.push({
        id: 'onedrive:nuvem1',
        sourceType: 'onedrive',
        oneDriveItemId: 'nuvem1',
        revision: 1,
        draftRevision: 1,
        sourceRevision: 1,
        lastOpenedAt: 0, // Mais antigo
      });

      const { list, evictedIds, warningAllDrafts } = applyRecentsEvictionRule(items, 30);
      expect(list).toHaveLength(30);
      expect(evictedIds).toEqual(['onedrive:nuvem1']);
      expect(warningAllDrafts).toBe(false);
      // Todos os 30 rascunhos foram protegidos
      expect(list.every((item) => item.sourceType === 'draft')).toBe(true);
    });

    it('protege arquivos com alterações pendentes de envio contra descarte', () => {
      const items: any[] = [
        // OneDrive sincronizado (elegível para descarte)
        {
          id: 'onedrive:sync',
          sourceType: 'onedrive',
          oneDriveItemId: 'sync',
          revision: 2,
          draftRevision: 2,
          sourceRevision: 2,
          lastOpenedAt: 1,
        },
        // OneDrive com pendências locais não enviadas (protegido)
        {
          id: 'onedrive:pending',
          sourceType: 'onedrive',
          oneDriveItemId: 'pending',
          revision: 3,
          draftRevision: 3,
          sourceRevision: 2, // pendente!
          lastOpenedAt: 2,
        },
      ];

      // Limite = 1 para forçar um descarte
      const { list, evictedIds } = applyRecentsEvictionRule(items, 1);
      expect(list).toHaveLength(1);
      expect(list[0].id).toBe('onedrive:pending');
      expect(evictedIds).toEqual(['onedrive:sync']);
    });

    it('se todos forem rascunhos, não apaga silenciosamente e ativa warningAllDrafts', () => {
      const items: any[] = [];
      for (let i = 1; i <= 31; i++) {
        items.push({
          id: `draft:${i}`,
          sourceType: 'draft',
          revision: 1,
          draftRevision: 1,
          sourceRevision: 0,
        });
      }

      const { list, evictedIds, warningAllDrafts } = applyRecentsEvictionRule(items, 30);
      expect(list).toHaveLength(31);
      expect(evictedIds).toHaveLength(0);
      expect(warningAllDrafts).toBe(true);
    });
  });

  describe('Cofre de Versões / Backups (até 10 versões por arquivo)', () => {
    it('armazena até 10 versões distintas por arquivo e descarta apenas as mais antigas além do limite', async () => {
      for (let i = 1; i <= 12; i++) {
        await saveRecentDocument(
          makeDoc({
            docId: 'doc-versioned',
            oneDriveItemId: 'od-versioned',
            title: 'Arquivo.md',
            content: `Conteúdo versão ${i}`,
          }),
          i === 1 ? 'open' : 'sync'
        );
      }

      const versions = await getDocumentVersions('onedrive:od-versioned');
      expect(versions).toHaveLength(MAX_VERSIONS_PER_DOCUMENT);
      expect(versions[0].content).toBe('Conteúdo versão 12');
      expect(versions[versions.length - 1].content).toBe('Conteúdo versão 3');

      const index = await getRecentDocuments();
      expect(index[0].versionCount).toBe(MAX_VERSIONS_PER_DOCUMENT);
    });

    it('deduplica conteúdo idêntico ao topo sem gerar versões repetidas', async () => {
      await saveDocumentVersionSnapshot(
        makeDoc({ docId: 'doc-dedupe', content: 'Mesmo texto' }),
        'edit'
      );
      await saveDocumentVersionSnapshot(
        makeDoc({ docId: 'doc-dedupe', content: 'Mesmo texto' }),
        'sync'
      );

      const versions = await getDocumentVersions('draft:doc-dedupe');
      expect(versions).toHaveLength(1);
      expect(versions[0].reason).toBe('sync');
    });

    it('trava anti-apagão preserva versão íntegra anterior ao detectar queda brusca (>70%) ou conteúdo vazio', async () => {
      const longText = 'Texto jurídico completo e detalhado. '.repeat(20);
      await saveRecentDocument(
        makeDoc({ docId: 'doc-antiwipe', content: longText }),
        'edit'
      );

      // Edição abrupta que apaga quase tudo dentro da janela de coalescência
      await saveRecentDocument(
        makeDoc({ docId: 'doc-antiwipe', content: 'x' }),
        'edit'
      );

      // E depois fica completamente vazio
      await saveRecentDocument(
        makeDoc({ docId: 'doc-antiwipe', content: '' }),
        'edit'
      );

      const versions = await getDocumentVersions('draft:doc-antiwipe');
      expect(versions.length).toBeGreaterThanOrEqual(2);
      expect(versions.some((v) => v.content === longText)).toBe(true);
    });

    it('sintetiza versão para documento legado sem chave doc_versions e permite excluir versão individual', async () => {
      idb.set('doc:draft:doc-legacy', makeDoc({ docId: 'doc-legacy', content: 'Conteúdo legado' }));

      const legacyVersions = await getDocumentVersions('draft:doc-legacy');
      expect(legacyVersions).toHaveLength(1);
      expect(legacyVersions[0].content).toBe('Conteúdo legado');

      await saveRecentDocument(makeDoc({ docId: 'doc-del', content: 'V1' }), 'open');
      await saveRecentDocument(makeDoc({ docId: 'doc-del', content: 'V2' }), 'sync');
      const all = await getDocumentVersions('draft:doc-del');
      expect(all).toHaveLength(2);

      const afterDelete = await deleteDocumentVersion('draft:doc-del', all[0].versionId);
      expect(afterDelete).toHaveLength(1);
      expect(afterDelete[0].content).toBe('V1');
    });

    it('suporta Google Drive como fonte permanente (identificador googledrive:<id>, promoção de rascunho e proteção na eviction)', async () => {
      const draftDoc = makeDoc({
        docId: 'promo-gd',
        title: 'Rascunho.md',
        content: 'Texto inicial',
      });
      await saveRecentDocument(draftDoc, 'edit');

      const promotedList = await saveRecentDocument(
        makeDoc({
          docId: 'promo-gd',
          cloudProvider: 'googledrive',
          cloudItemId: 'gd-item-99',
          title: 'Promovido.md',
          content: 'Texto promovido',
        }),
        'sync'
      );

      expect(promotedList[0].id).toBe('googledrive:gd-item-99');
      expect(promotedList[0].sourceType).toBe('googledrive');
      expect(promotedList[0].isOneDrive).toBe(false);
      expect(promotedList.some((i) => i.id === 'draft:promo-gd')).toBe(false);

      const versions = await getDocumentVersions('googledrive:gd-item-99');
      expect(versions.length).toBeGreaterThanOrEqual(2);
    });
  });
});

