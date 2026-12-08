import { getAccessToken } from './msalService';
import { OneDriveItem } from '../types';
import { cloudFetch } from './cloud/cloudHttpClient';
import { CloudRequestOptions } from './cloud/cloudTypes';
import {
  validateCloudItemName,
  isSupportedCloudItem,
  normalizeMarkdownFileName,
  computeNextAvailableFileName,
  decomposeNumberedFileName,
  runBatchWithConcurrency,
} from './cloud/cloudUtils';

const GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0';
const MAX_GRAPH_PAGES = 10;

export {
  validateCloudItemName as validateOneDriveName,
  isSupportedCloudItem as isSupportedOneDriveItem,
  normalizeMarkdownFileName,
  computeNextAvailableFileName,
};

async function graphFetch(
  url: string,
  init: RequestInit = {},
  options: CloudRequestOptions & { allowedStatuses?: number[]; maxRetries?: number } = {}
): Promise<Response> {
  return cloudFetch({
    provider: 'onedrive',
    url,
    init,
    getToken: (tokenOpts) =>
      getAccessToken({
        interactive: options.interactive !== false && tokenOpts?.interactive !== false,
        forceRefresh: tokenOpts?.forceRefresh,
      }),
    interactive: options.interactive !== false,
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    allowedStatuses: options.allowedStatuses,
  });
}

/**
 * Lists items in OneDrive folder (root or specified folderId) with pagination support.
 */
export async function listOneDriveItems(
  folderId?: string,
  options: CloudRequestOptions = {}
): Promise<OneDriveItem[]> {
  let nextUrl: string | undefined = folderId
    ? `${GRAPH_BASE_URL}/me/drive/items/${folderId}/children`
    : `${GRAPH_BASE_URL}/me/drive/root/children`;

  const collected: OneDriveItem[] = [];

  for (let page = 0; page < MAX_GRAPH_PAGES && nextUrl; page++) {
    const response = await graphFetch(nextUrl, { method: 'GET' }, options);
    const data = await response.json();
    const items: OneDriveItem[] = data.value || [];
    for (const item of items) {
      if (isSupportedCloudItem(item)) {
        collected.push({ ...item, provider: 'onedrive' });
      }
    }
    nextUrl = data['@odata.nextLink'];
  }

  return collected;
}

/**
 * Downloads text content of a file from OneDrive.
 */
export async function downloadOneDriveFile(
  fileId: string,
  options: CloudRequestOptions = {}
): Promise<string> {
  const response = await graphFetch(
    `${GRAPH_BASE_URL}/me/drive/items/${fileId}/content`,
    { method: 'GET', cache: 'no-store' },
    { ...options, timeoutMs: options.timeoutMs ?? 45_000 }
  );
  return await response.text();
}

/**
 * Gets lightweight metadata (lastModifiedDateTime, eTag) for a specific file in OneDrive.
 */
export async function getOneDriveItemMetadata(
  fileId: string,
  options: CloudRequestOptions = {}
): Promise<OneDriveItem> {
  const response = await graphFetch(
    `${GRAPH_BASE_URL}/me/drive/items/${fileId}?select=id,name,lastModifiedDateTime,eTag,size`,
    { method: 'GET', cache: 'no-store' },
    options
  );
  const data: OneDriveItem = await response.json();
  return { ...data, provider: 'onedrive' };
}

/**
 * Overwrites an existing file in OneDrive with new Markdown content and returns updated metadata.
 * Optionally uses eTag with `If-Match` to detect real remote cloud conflicts (HTTP 412).
 */
export async function saveOneDriveFile(
  fileId: string,
  content: string,
  eTag?: string | null,
  options: CloudRequestOptions = {}
): Promise<OneDriveItem> {
  const headers: Record<string, string> = {
    'Content-Type': 'text/markdown; charset=utf-8',
  };

  if (eTag) {
    headers['If-Match'] = eTag;
  }

  const response = await graphFetch(
    `${GRAPH_BASE_URL}/me/drive/items/${fileId}/content`,
    {
      method: 'PUT',
      headers,
      body: content,
    },
    { ...options, timeoutMs: options.timeoutMs ?? 45_000 }
  );

  try {
    const data: OneDriveItem = await response.json();
    return { ...data, provider: 'onedrive' };
  } catch {
    return {
      id: fileId,
      name: 'document.md',
      provider: 'onedrive',
      lastModifiedDateTime: new Date().toISOString(),
    };
  }
}

/**
 * Cria um novo arquivo no OneDrive via Microsoft Graph API.
 * Suporta resolução automática de colisão com sufixo (1), (2)...
 * Envia @microsoft.graph.conflictBehavior=fail para evitar geração nativa de "nome 1.md".
 * Se houver 409 (outro cliente gravou ao mesmo tempo), tenta o próximo número candidato automaticamente.
 */
export async function createOneDriveFile(
  folderId: string | undefined,
  desiredFileName: string,
  content: string,
  existingFolderNames: string[] = [],
  options: CloudRequestOptions = {}
): Promise<OneDriveItem> {
  let candidateName = computeNextAvailableFileName(desiredFileName, existingFolderNames);
  const { base, currentNum: initialNum, ext } = decomposeNumberedFileName(candidateName);
  let currentNum = initialNum;

  const maxRetries = 15;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const encodedName = encodeURIComponent(candidateName);
    const endpoint =
      folderId && folderId !== 'root'
        ? `${GRAPH_BASE_URL}/me/drive/items/${folderId}:/${encodedName}:/content?@microsoft.graph.conflictBehavior=fail`
        : `${GRAPH_BASE_URL}/me/drive/root:/${encodedName}:/content?@microsoft.graph.conflictBehavior=fail`;

    const response = await graphFetch(
      endpoint,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
        },
        body: content,
      },
      { ...options, timeoutMs: options.timeoutMs ?? 45_000, allowedStatuses: [409] }
    );

    if (response.ok) {
      const data: OneDriveItem = await response.json();
      return { ...data, provider: 'onedrive' };
    }

    if (response.status === 409) {
      currentNum = currentNum > 0 ? currentNum + 1 : 1;
      candidateName = `${base} (${currentNum})${ext}`;
      continue;
    }

    throw new Error(`Falha ao criar arquivo no OneDrive: ${response.statusText || response.status}`);
  }

  throw new Error('Não foi possível gerar um nome de arquivo exclusivo no OneDrive.');
}

/**
 * Renomeia um arquivo existente no OneDrive via Microsoft Graph API (PATCH /me/drive/items/{fileId}).
 * Caso ocorra conflito de nome na mesma pasta (HTTP 409), tenta automaticamente sufixos (1), (2)...
 */
export async function renameOneDriveFile(
  fileId: string,
  desiredFileName: string,
  options: CloudRequestOptions = {}
): Promise<OneDriveItem> {
  let candidateName = normalizeMarkdownFileName(desiredFileName);
  const { base, currentNum: initialNum, ext } = decomposeNumberedFileName(candidateName);
  let currentNum = initialNum;

  const maxRetries = 15;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const response = await graphFetch(
      `${GRAPH_BASE_URL}/me/drive/items/${fileId}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: candidateName }),
      },
      { ...options, allowedStatuses: [409] }
    );

    if (response.ok) {
      const data: OneDriveItem = await response.json();
      return { ...data, provider: 'onedrive' };
    }

    if (response.status === 409) {
      currentNum = currentNum > 0 ? currentNum + 1 : 1;
      candidateName = `${base} (${currentNum})${ext}`;
      continue;
    }

    throw new Error(`Falha ao renomear arquivo no OneDrive: ${response.statusText || response.status}`);
  }

  throw new Error('Não foi possível renomear o arquivo no OneDrive após múltiplas tentativas.');
}

/**
 * Cria uma nova pasta no OneDrive via Microsoft Graph API.
 */
export async function createOneDriveFolder(
  parentFolderId: string | undefined,
  folderName: string,
  options: CloudRequestOptions = {}
): Promise<OneDriveItem> {
  const validation = validateCloudItemName(folderName);
  if (!validation.valid) {
    throw new Error(validation.error || 'Nome de pasta inválido.');
  }

  const endpoint =
    parentFolderId && parentFolderId !== 'root'
      ? `${GRAPH_BASE_URL}/me/drive/items/${parentFolderId}/children`
      : `${GRAPH_BASE_URL}/me/drive/root/children`;

  const response = await graphFetch(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: validation.sanitized,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'fail',
      }),
    },
    { ...options, allowedStatuses: [409] }
  );

  if (response.status === 409) {
    throw new Error(`Já existe uma pasta ou arquivo chamado "${validation.sanitized}" neste local.`);
  }

  const data: OneDriveItem = await response.json();
  return { ...data, provider: 'onedrive' };
}

/**
 * Renomeia um arquivo ou pasta no OneDrive via Microsoft Graph API.
 */
export async function renameOneDriveItem(
  itemId: string,
  desiredName: string,
  isFolder: boolean = false,
  options: CloudRequestOptions = {}
): Promise<OneDriveItem> {
  const validation = validateCloudItemName(desiredName);
  if (!validation.valid) {
    throw new Error(validation.error || 'Nome inválido.');
  }

  if (!isFolder) {
    return renameOneDriveFile(itemId, validation.sanitized, options);
  }

  const response = await graphFetch(
    `${GRAPH_BASE_URL}/me/drive/items/${itemId}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: validation.sanitized }),
    },
    { ...options, allowedStatuses: [409] }
  );

  if (response.status === 409) {
    throw new Error(`Já existe uma pasta ou arquivo chamado "${validation.sanitized}" neste local.`);
  }

  const data: OneDriveItem = await response.json();
  return { ...data, provider: 'onedrive' };
}

/**
 * Exclui um item (arquivo ou pasta) no OneDrive movendo para a lixeira.
 * Trata status 404 e 204 como sucesso idempotente.
 */
export async function deleteOneDriveItem(
  itemId: string,
  options: CloudRequestOptions = {}
): Promise<void> {
  const response = await graphFetch(
    `${GRAPH_BASE_URL}/me/drive/items/${itemId}`,
    { method: 'DELETE' },
    { ...options, allowedStatuses: [404] }
  );

  if (response.status === 404 || response.status === 204 || response.ok) {
    return;
  }
}

/**
 * Exclui múltiplos itens com concorrência controlada para evitar HTTP 429.
 */
export async function deleteOneDriveItemsBatch(
  itemIds: string[],
  options: CloudRequestOptions = {}
): Promise<{ succeeded: string[]; failed: Array<{ id: string; error: string }> }> {
  return runBatchWithConcurrency(
    itemIds,
    4,
    async (id) => {
      await deleteOneDriveItem(id, options);
      return id;
    },
    (id) => id,
    'Erro ao excluir item.'
  );
}

/**
 * Move um arquivo ou pasta para uma pasta de destino no OneDrive.
 */
export async function moveOneDriveItem(
  itemId: string,
  targetFolderId: string | undefined,
  options: CloudRequestOptions = {}
): Promise<OneDriveItem> {
  if (targetFolderId && itemId === targetFolderId) {
    throw new Error('Não é possível mover uma pasta para dentro de si mesma.');
  }

  let destinationId = targetFolderId;

  if (!destinationId || destinationId === 'root') {
    const rootRes = await graphFetch(
      `${GRAPH_BASE_URL}/me/drive/root?select=id`,
      { method: 'GET' },
      options
    );
    const rootData = await rootRes.json();
    destinationId = rootData.id;
  }

  if (itemId === destinationId) {
    throw new Error('Não é possível mover uma pasta para dentro de si mesma.');
  }

  const response = await graphFetch(
    `${GRAPH_BASE_URL}/me/drive/items/${itemId}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        parentReference: { id: destinationId },
        '@microsoft.graph.conflictBehavior': 'rename',
      }),
    },
    options
  );

  const data: OneDriveItem = await response.json();
  return { ...data, provider: 'onedrive' };
}

/**
 * Move múltiplos itens com concorrência controlada para evitar HTTP 429.
 */
export async function moveOneDriveItemsBatch(
  itemIds: string[],
  targetFolderId: string | undefined,
  options: CloudRequestOptions = {}
): Promise<{ succeeded: OneDriveItem[]; failed: Array<{ id: string; error: string }> }> {
  return runBatchWithConcurrency(
    itemIds,
    4,
    (id) => moveOneDriveItem(id, targetFolderId, options),
    (id) => id,
    'Erro ao mover item.'
  );
}

/**
 * Duplica/copia um arquivo no OneDrive baixando o conteúdo e criando o arquivo com resolução de nomes.
 */
export async function copyOneDriveFile(
  sourceItemId: string,
  sourceItemName: string,
  targetFolderId: string | undefined,
  existingTargetNames: string[] = [],
  options: CloudRequestOptions = {}
): Promise<OneDriveItem> {
  const content = await downloadOneDriveFile(sourceItemId, options);
  return await createOneDriveFile(targetFolderId, sourceItemName, content, existingTargetNames, options);
}

/**
 * Copia múltiplos arquivos sequencialmente para o destino rastreando colisões de nomes.
 */
export async function copyOneDriveFilesBatch(
  sourceItems: Array<{ id: string; name: string }>,
  targetFolderId: string | undefined,
  existingTargetNames: string[] = [],
  options: CloudRequestOptions = {}
): Promise<{ succeeded: OneDriveItem[]; failed: Array<{ id: string; error: string }> }> {
  const succeeded: OneDriveItem[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  const trackedNames = [...existingTargetNames];

  for (const item of sourceItems) {
    try {
      const created = await copyOneDriveFile(
        item.id,
        item.name,
        targetFolderId,
        trackedNames,
        options
      );
      trackedNames.push(created.name);
      succeeded.push(created);
    } catch (err: any) {
      failed.push({ id: item.id, error: err?.message || 'Erro ao copiar arquivo.' });
    }
  }

  return { succeeded, failed };
}

/**
 * Pesquisa itens no OneDrive globalmente via Microsoft Graph API com paginação e filtro de tipos suportados.
 */
export async function searchOneDriveItems(
  query: string,
  options: CloudRequestOptions = {}
): Promise<OneDriveItem[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const safeQuery = encodeURIComponent(trimmed.replace(/'/g, "''"));
  let nextUrl: string | undefined = `${GRAPH_BASE_URL}/me/drive/root/search(q='${safeQuery}')`;
  const collected: OneDriveItem[] = [];

  for (let page = 0; page < 5 && nextUrl; page++) {
    const response = await graphFetch(nextUrl, { method: 'GET' }, options);
    const data = await response.json();
    const items: OneDriveItem[] = data.value || [];
    for (const item of items) {
      if (isSupportedCloudItem(item)) {
        collected.push({ ...item, provider: 'onedrive' });
      }
    }
    nextUrl = data['@odata.nextLink'];
  }

  return collected;
}
