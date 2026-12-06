# Leitor & Editor de Markdown PWA

Aplicação web progressiva (PWA) de alta performance desenvolvida para leitura, estudo, grifos multicor e edição de documentos Markdown jurídicos e textos estruturados, com sincronização bidirecional resiliente para **Google Drive**, **Microsoft OneDrive** e arquivos locais (**File System Access API**).

---

## 1. Arquitetura do Sistema e Fluxo de Dados

```
+-------------------------------------------------------------------------------+
|                                 TiptapEditor                                  |
|     (ProseMirror, Grifos Multicor, Comentários e Serialização Incremental)    |
+---------------------------------------+---------------------------------------+
                                        |
                            updateDocumentContent / revision++
                                        v
+-------------------------------------------------------------------------------+
|                          Zustand Store (useAppStore)                          |
|  - document: DocumentState | null        - tabs / tabGroups / activeTabId     |
|  - cloudAccounts / cloudAuthStatus       - syncStatus: SyncStatus             |
|  - revision, draftRevision, sourceRevision                                    |
+-------------------+-----------------------------------+-----------------------+
                    |                                   |
         saveCoordinator.saveDraft()           saveCoordinator.save()
                    |                          (Fila serializada + coalescência)
                    v                                   v
+---------------------------------------+   +-----------------------------------+
|        IndexedDB (idb-keyval)         |   | Destinos Permanentes:             |
| - Documento integral: doc:<id>        |   | 1. Multi-Nuvem (src/services/cloud)|
| - Cofre de versões: doc_versions:<id> |   |    - cloudRegistry + cloudHttpClient|
| - Índice leve: leitor_md_recents_...  |   |    - Google Drive API v3 (GIS)    |
| - Backup de índice no localStorage    |   |    - OneDrive / Graph API (MSAL)  |
+---------------------------------------+   | 2. Arquivo Local (FS Access API)  |
                                            |    - Sobrescrita com createWritable|
                                            +-----------------------------------+
```

---

## 2. Integração Multi-Nuvem (Google Drive & OneDrive)

O aplicativo suporta **Google Drive** e **Microsoft OneDrive** simultaneamente, com contas, tokens e histórico de pastas independentes:

### Camada de Conexão Resiliente (`src/services/cloud/`)
- **`cloudHttpClient.ts`**: motor HTTP compartilhado com timeout via `AbortController` (20 s para metadados/listagem e 45 s para upload/download), retry com backoff exponencial + *jitter* (respeitando `Retry-After` em HTTP `429` e erros `5xx`/rede), recuperação automática de HTTP `401` (*single-flight*) e extração de mensagens JSON reais mesmo em respostas HTTP/2 sem `statusText`.
- **`cloudRegistry.ts` & `cloudRef.ts`**: registro unificado de adaptadores (`googledrive` e `onedrive`) com retrocompatibilidade integral para documentos legados vinculados via `oneDriveItemId`.
- **Proteção contra Pop-ups em Segundo Plano**: operações automáticas (`interactive: false`) nunca disparam pop-ups bloqueáveis pelo navegador. Quando um token expira, a sessão passa para `expired` e exibe um botão clicável **`Sessão expirada — reconectar`** no cabeçalho.

### Explorador Unificado (`CloudBrowserModal`)
- Seletor rápido **Google Drive | OneDrive** no cabeçalho com histórico de pastas independente.
- Navegação por pastas com paginação completa (`nextPageToken` no Google Drive / `@odata.nextLink` no OneDrive), ordenação (A–Z, Z–A, mais recentes) e busca local ou global em toda a nuvem.
- Gerenciamento completo de arquivos e pastas: criar pasta (sem duplicatas), renomear inline (sincronizando abas abertas e histórico), mover individualmente ou em lote (com proteção contra ciclos em subpastas), duplicar/copiar arquivos e exclusão reversível para a **Lixeira**.
- **Resolução Automática de Nomes**: ao salvar um novo arquivo, colisões na pasta de destino são resolvidas automaticamente com sufixo numérico (`nome (1).md`, `nome (2).md`).

### Configuração de Credenciais (Client ID)
Você pode configurar os Client IDs diretamente em **Configurações** (com botão **Copiar** em 1 clique para a Origem JavaScript / URI de Redirecionamento) ou por variáveis de ambiente (`.env`):
- **Google Drive (`VITE_GOOGLE_CLIENT_ID`)**: no [Google Cloud Console](https://console.cloud.google.com/), ative a **Google Drive API**, configure a tela de consentimento OAuth (adicionando seu e-mail em *Usuários de teste* se estiver em modo Teste) e crie um **ID do cliente OAuth 2.0 (Aplicativo da Web)** informando apenas a origem do site (ex.: `https://usuario.github.io` ou `http://localhost:3000`).
- **OneDrive (`VITE_AZURE_CLIENT_ID`)**: no portal **Microsoft Entra ID (Azure AD)**, registre um aplicativo SPA com a URI de redirecionamento exibida em **Configurações**.

---

## 3. Salvamento, Sincronização Bidirecional e Conflitos

### Coordenador Central (`saveCoordinator.ts`)
1. **Fila Serializada e Coalescência**: garante no máximo uma gravação física por vez; edições feitas durante o envio são coalescidas em uma única gravação subsequente com o conteúdo mais recente.
2. **Revisões Monotônicas**:
   - `revision`: incrementada a cada alteração no editor ou título.
   - `sourceRevision`: última revisão confirmada no destino permanente (Google Drive, OneDrive ou arquivo local).
   - `draftRevision`: última revisão confirmada no cache local (IndexedDB).
   - `isDirty`: verdadeiro sempre que `revision > sourceRevision`.
3. **Sincronização Bidirecional (Pull & Push)**:
   - Se o documento está sem alterações locais (`!isDirty`), o comando **Sincronizar** (`Ctrl+S` / `Cmd+S`) verifica e puxa a versão mais recente da fonte (**Pull**).
   - Se há alterações locais (`isDirty`), envia as mudanças para a fonte (**Push**), preservando o novo `eTag` mesmo em caso de falha parcial ao renomear.
4. **Detecção e Resolução de Conflitos (`CloudConflictModal`)**:
   - **Google Drive**: compara `version` e `md5Checksum` remotos antes de sobrescrever (`412`).
   - **OneDrive**: envia `If-Match: <cloudETag>` para detectar alteração remota (`412 Precondition Failed`).
   - **Arquivo Local**: verifica `existingFile.lastModified` antes de gravar com `createWritable()`.
   - Em qualquer conflito, o `CloudConflictModal` permite carregar a versão da nuvem/disco, baixar uma cópia local antes de aceitar ou manter as alterações locais.

### Política de Salvamento Automático (`useAutoSaveAndSync.ts`)
- **Debounce Inteligente**: `1,5 s` após grifos no Modo Leitura; `3 s` após pausa na digitação no Modo Edição; `1,2 s` para confirmar rascunhos locais no IndexedDB.
- **Max-Wait de 30 s**: durante digitação contínua, força gravação periódica a cada 30 segundos.
- **Flush em Eventos de Saída**: `visibilitychange`, `pagehide` e `beforeunload` descarregam edições pendentes imediatamente.
- **Retentativas e Polling Ativo**: falhas de rede sofrem backoff progressivo (`5 s` → `15 s` → `60 s`) e sincronizam ao voltar online; enquanto o documento em nuvem está aberto, um polling a cada `10 s` (com proteção contra *race conditions* pós-download) mantém a cópia sincronizada e pausa automaticamente se a sessão expirar.
- **Toggle Global**: a **Sincronização Automática** pode ser ativada/desativada em **Configurações**.

---

## 4. Abas, Grupos, Tela Inicial e Destinos

- **Barra de Abas (`TabBar`)**: múltiplas abas simultâneas, grupos coloridos e recolhíveis, reorganização por *drag & drop* (mouse e toque no iPad), renomeação inline com sincronização na nuvem e botão **+** abrindo a aba `Nova guia` (Tela Inicial).
- **Tela Inicial (`HomeScreen`)**:
  - **Abrir Arquivo (`OpenSourceModal`)**: escolha direta entre **Google Drive**, **OneDrive** ou **Dispositivo**.
  - **Novo Documento**: cria folha em branco efêmera (`Sem Título.md`), que não polui o histórico se fechada sem conteúdo.
- **Menu de Destino (`SaveDestinationModal`)**: ao salvar um rascunho sem vínculo (`Ctrl+S` / **Sincronizar**), permite escolher entre **Google Drive**, **OneDrive** ou **Dispositivo**, destacando a última opção usada.
- **Guarda de Fechamento (`UnsavedChangesModal`)**: ao fechar uma aba com alterações não salvas, oferece salvar antes de prosseguir ou descartar.

---

## 5. Cofre de Backups e Regra de Descarte Seguro

Acessível via **Configurações → Ver Backups** (`RecentDocumentsModal`):
- **Armazenamento por Documento**: conteúdo integral em `doc:<id>` e histórico em `doc_versions:<id>` no IndexedDB (até **30 documentos** × até **10 versões** cada).
- **Trava Anti-Apagão**: quedas bruscas de conteúdo (`> 70%` ou texto vazio) preservam automaticamente a versão íntegra anterior no cofre.
- **Regra de Descarte Seguro (Cota de 30 itens)**:
  1. Itens sincronizados com fonte permanente (**Google Drive**, **OneDrive** ou **Arquivo Local**) saem do cache local primeiro; o arquivo original na nuvem/disco permanece intacto.
  2. Itens com alterações locais pendentes nunca são removidos.
  3. Rascunhos locais sem fonte permanente nunca são apagados silenciosamente.

---

## 6. Leitura, Grifos, Edição e Atalhos

- **Grifos Multicor e Comentários**: 8 cores configuráveis, comentários anexados por grifo e botão no cabeçalho para copiar todos os comentários de uma vez.
- **Seletor Flutuante de Grifos (`HighlightPopover`)**: desacoplado de `<BubbleMenu>` / `tippy.js` para consistência total entre desktop (Windows) e toque (iPad). Consulte [`docs/HIGHLIGHT_POPOVER_GOTCHAS.md`](./docs/HIGHLIGHT_POPOVER_GOTCHAS.md) antes de alterar comportamentos de grifos ou popovers.
- **Navegação e Produtividade**:
  - **Sumário Contextual (`DocumentOutlineBar`)**: breadcrumb de títulos (`H1 > H2 > H3`) com navegação rápida e rolagem automática.
  - **Barra de Leitura (`ReadingStatusBar`)**: progresso de leitura, contagem de palavras/grifos e ritmo adaptativo ou WPM fixo.
  - **Localizar & Substituir (`FindReplaceBar`)**: busca e substituição em tempo real tanto no modo visual quanto no código-fonte.
  - **Modo Código-Fonte**: editor Markdown bruto com sincronização bidirecional de rolagem (`sourceScrollSyncService`) e serialização incremental (`incrementalMarkdownSerializer`).
  - **Exportação**: download em `.md` e impressão/exportação em PDF.

| Atalho | Ação |
| :--- | :--- |
| `Ctrl+S` / `Cmd+S` | Salvar / Sincronizar documento ativo (ou escolher destino) |
| `Ctrl+F` / `Ctrl+H` | Abrir Localizar / Substituir |
| `G` | Alternar Modo Grifar (fora de campos de texto) |
| `J` | Rolar até o último grifo |
| `K` | Rolar até o último comentário |
| `Esc` | Fechar seletor/modal/busca ativa |

---

## 7. Indicadores de Status no Header

O indicador no canto superior esquerdo do `Header` reflete em tempo real o estado do documento ativo:
- `Editando…`: alterações locais em andamento.
- `Sincronizando…`: leitura ou gravação em andamento na nuvem/arquivo local.
- `Sincronizado no Google Drive`: sincronizado com o Google Drive (com horário).
- `Sincronizado no OneDrive`: sincronizado com o OneDrive (com horário).
- `Sincronizado no arquivo`: sincronizado com arquivo local via File System Access API.
- `Rascunho salvo`: documento armazenado no cache local (IndexedDB).
- `Não sincronizado`: alterações pendentes com Sincronização Automática desativada (clique para sincronizar).
- `Pendente (offline)`: alterações salvas localmente aguardando conexão.
- `Sessão expirada — reconectar`: botão interativo em 1 clique para renovar a autenticação e retomar a sincronização.
- `Conflito`: alteração remota/externa detectada.
- `Erro — repetir`: botão interativo para tentar sincronizar novamente.

---

## 8. PWA, Deploy e Desenvolvimento

### PWA e Atualização Zero-Stale
- Service Worker em [`public/sw.js`](./public/sw.js) com estratégia *network-first* para navegação HTML (ignorando APIs e domínios de autenticação Google/Microsoft) e cache busting por `BUILD_ID` (`version.json`).
- Opção **Recarregar App** em **Configurações** limpa caches estáticos preservando documentos salvos no IndexedDB.
- Workflow de deploy para GitHub Pages em [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml) via disparo manual (`workflow_dispatch`).

### Variáveis de Ambiente (Opcional)
Veja [`.env.example`](./.env.example). Nenhuma variável é obrigatória no build — as chaves também podem ser configuradas na interface do aplicativo em **Configurações**.

### Scripts (Windows PowerShell)
No ambiente Windows PowerShell, utilize sempre `npm.cmd`:

```powershell
# Instalar dependências
npm.cmd install

# Iniciar servidor de desenvolvimento (Vite)
npm.cmd run dev

# Checagem de tipos TypeScript
npm.cmd run lint

# Executar suíte de testes unitários (Vitest)
npm.cmd test

# Compilar para produção (TypeScript + Vite)
npm.cmd run build

# Visualizar build de produção localmente
npm.cmd run preview
```
