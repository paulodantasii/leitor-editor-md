import { CloudItem } from '../../types';
import { cloudFetch } from './cloudHttpClient';
import {
  CloudBatchDeleteResult,
  CloudBatchItemsResult,
  CloudError,
  CloudRequestOptions,
} from './cloudTypes';
import {
  areGoogleVersionTagsEquivalent,
  computeNextAvailableFileName,
  decomposeNumberedFileName,
  isSupportedCloudItem,
  normalizeMarkdownFileName,
  runBatchWithConcurrency,
  validateCloudItemName,
} from './cloudUtils';
import { getGoogleAccessToken, markGoogleTokenExpired } from './googleAuthService';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const GOOGLE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const FILE_FIELDS = 'id,name,mimeType,size,modifiedTime,headRevisionId,md5Checksum,parents,trashed';
const MAX_LIST_PAGES = 10;
const LIST_PAGE_SIZE = 200;

interface GoogleDriveFileResource {
  id: string;
  name: string;
  mimeType?: string;
  size?: string | number;
  modifiedTime?: string;
  version?: string;
  headRevisionId?: string;
  md5Checksum?: string;
  parents?: string[];
  trashed?: boolean;
}

export function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function buildGoogleVersionTag(
  md5Checksum?: string,
  headRevisionId?: string
): string | undefined {
  if (md5Checksum) {
    return `gdmd5:${md5Checksum}`;
  }
  if (headRevisionId) {
    return `gdrev:${headRevisionId}`;
  }
  return undefined;
}

export function mapGoogleFileToCloudItem(
  file: GoogleDriveFileResource,
  parentPath?: string
): CloudItem {
  const isFolder = file.mimeType === GOOGLE_FOLDER_MIME;
  const parsedSize =
    file.size !== undefined && file.size !== null ? Number(file.size) : undefined;

  return {
    id: file.id,
    name: file.name,
    provider: 'googledrive',
    size: typeof parsedSize === 'number' && Number.isFinite(parsedSize) ? parsedSize : undefined,
    folder: isFolder ? {} : undefined,
    file: !isFolder ? { mimeType: file.mimeType || 'text/markdown' } : undefined,
    lastModifiedDateTime: file.modifiedTime || new Date().toISOString(),
    eTag: buildGoogleVersionTag(file.md5Checksum, file.headRevisionId),
    parentReference: {
      id: file.parents?.[0],
      path: parentPath,
    },
  };
}

async function driveFetch(
  url: string,
  init: RequestInit = {},
  options: CloudRequestOptions & { allowedStatuses?: number[]; maxRetries?: number } = {}
): Promise<Response> {
  return cloudFetch({
    provider: 'googledrive',
    url,
    init,
    getToken: (tokenOpts) =>
      getGoogleAccessToken({
        interactive: options.interactive !== false && tokenOpts?.interactive !== false,
        forceRefresh: tokenOpts?.forceRefresh,
      }),
    interactive: options.interactive !== false,
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    onAuthExpired: markGoogleTokenExpired,
    allowedStatuses: options.allowedStatuses,
  });
}

async function listFolderRawNames(
  folderId: string | undefined,
  options: CloudRequestOptions = {}
): Promise<Array<{ id: string; name: string; isFolder: boolean }>> {
  const parent = folderId && folderId !== 'root' ? escapeDriveQuery(folderId) : 'root';
  const query = encodeURIComponent(`'${parent}' in parents and trashed = false`);
  const fields = encodeURIComponent('nextPageToken,files(id,name,mimeType)');
  const results: Array<{ id: string; name: string; isFolder: boolean }> = [];
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `${DRIVE_API_BASE}/files?q=${query}&fields=${fields}&pageSize=${LIST_PAGE_SIZE}${tokenParam}`;
    const res = await driveFetch(url, { method: 'GET' }, options);
    const data = await res.json();
    const files: GoogleDriveFileResource[] = data.files || [];
    for (const f of files) {
      results.push({
        id: f.id,
        name: f.name,
        isFolder: f.mimeType === GOOGLE_FOLDER_MIME,
      });
    }
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }

  return results;
}

/**
 * Lista pastas e arquivos suportados (.md, .markdown, .txt) no Google Drive com paginação completa.
 */
export async function listGoogleDriveItems(
  folderId?: string,
  options: CloudRequestOptions = {}
): Promise<CloudItem[]> {
  const parent = folderId && folderId !== 'root' ? escapeDriveQuery(folderId) : 'root';
  const query = encodeURIComponent(`'${parent}' in parents and trashed = false`);
  const fields = encodeURIComponent(`nextPageToken,files(${FILE_FIELDS})`);

  const collected: CloudItem[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `${DRIVE_API_BASE}/files?q=${query}&fields=${fields}&pageSize=${LIST_PAGE_SIZE}&orderBy=folder,name_natural${tokenParam}`;
    const response = await driveFetch(url, { method: 'GET' }, options);
    const data = await response.json();
    const files: GoogleDriveFileResource[] = data.files || [];

    for (const file of files) {
      const mapped = mapGoogleFileToCloudItem(file);
      if (isSupportedCloudItem(mapped)) {
        collected.push(mapped);
      }
    }

    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }

  return collected;
}

/**
 * Baixa o conteúdo textual UTF-8 de um arquivo no Google Drive.
 */
export async function downloadGoogleDriveFile(
  fileId: string,
  options: CloudRequestOptions = {}
): Promise<string> {
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`;
  const response = await driveFetch(
    url,
    { method: 'GET', cache: 'no-store' },
    { ...options, timeoutMs: options.timeoutMs ?? 45_000 }
  );
  return await response.text();
}

/**
 * Obtém metadados leves (modifiedTime, headRevisionId, md5Checksum, trashed) de um arquivo no Google Drive.
 */
export async function getGoogleDriveItemMetadata(
  fileId: string,
  options: CloudRequestOptions = {}
): Promise<CloudItem> {
  const fields = encodeURIComponent(FILE_FIELDS);
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=${fields}`;
  const response = await driveFetch(url, { method: 'GET', cache: 'no-store' }, options);
  const data: GoogleDriveFileResource = await response.json();

  if (data.trashed) {
    throw new CloudError(
      'NOT_FOUND',
      'googledrive',
      'O arquivo foi movido para a lixeira no Google Drive.',
      { status: 404 }
    );
  }

  return mapGoogleFileToCloudItem(data);
}

/**
 * Sobrescreve o conteúdo de um arquivo existente no Google Drive.
 * Quando `expectedETag` é informado, valida `version`/`md5Checksum` antes de gravar para detectar conflitos (412).
 */
export async function saveGoogleDriveFile(
  fileId: string,
  content: string,
  expectedETag?: string | null,
  options: CloudRequestOptions = {}
): Promise<CloudItem> {
  if (expectedETag) {
    const remoteMeta = await getGoogleDriveItemMetadata(fileId, options);
    if (remoteMeta.eTag && !areGoogleVersionTagsEquivalent(expectedETag, remoteMeta.eTag)) {
      throw new CloudError(
        'CONFLICT',
        'googledrive',
        '412 Precondition Failed - O arquivo foi modificado no Google Drive em outro dispositivo.',
        { status: 412 }
      );
    }
  }

  const fields = encodeURIComponent(FILE_FIELDS);
  const url = `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=${fields}`;
  const response = await driveFetch(
    url,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
      },
      body: content,
    },
    { ...options, timeoutMs: options.timeoutMs ?? 45_000 }
  );

  const updated: GoogleDriveFileResource = await response.json();
  return mapGoogleFileToCloudItem(updated);
}

function buildMultipartBody(
  metadata: Record<string, unknown>,
  content: string,
  boundary: string
): string {
  return (
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: text/markdown; charset=UTF-8\r\n\r\n` +
    `${content}\r\n` +
    `--${boundary}--`
  );
}

/**
 * Cria um novo arquivo no Google Drive via upload multipart, resolvendo colisões com sufixo (1), (2)...
 * (o Google Drive permite nomes duplicados por padrão; aqui evitamos duplicatas explicitamente).
 */
export async function createGoogleDriveFile(
  folderId: string | undefined,
  desiredFileName: string,
  content: string,
  existingFolderNames: string[] = [],
  options: CloudRequestOptions = {}
): Promise<CloudItem> {
  let folderNames = existingFolderNames;
  if (folderNames.length === 0) {
    try {
      const remoteEntries = await listFolderRawNames(folderId, options);
      folderNames = remoteEntries.filter((e) => !e.isFolder).map((e) => e.name);
    } catch {
      folderNames = existingFolderNames;
    }
  }

  const candidateName = computeNextAvailableFileName(desiredFileName, folderNames);
  const boundary = `leitor_md_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const parentId = folderId && folderId !== 'root' ? folderId : 'root';

  const metadata = {
    name: candidateName,
    mimeType: 'text/markdown',
    parents: [parentId],
  };

  const body = buildMultipartBody(metadata, content, boundary);
  const fields = encodeURIComponent(FILE_FIELDS);
  const url = `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=${fields}`;

  const response = await driveFetch(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    },
    { ...options, timeoutMs: options.timeoutMs ?? 45_000 }
  );

  const created: GoogleDriveFileResource = await response.json();
  return mapGoogleFileToCloudItem(created);
}

/**
 * Cria uma nova pasta no Google Drive, bloqueando nomes inválidos ou duplicados no mesmo diretório.
 */
export async function createGoogleDriveFolder(
  parentFolderId: string | undefined,
  folderName: string,
  options: CloudRequestOptions = {}
): Promise<CloudItem> {
  const validation = validateCloudItemName(folderName);
  if (!validation.valid) {
    throw new CloudError(
      'VALIDATION',
      'googledrive',
      validation.error || 'Nome de pasta inválido.'
    );
  }

  const existing = await listFolderRawNames(parentFolderId, options);
  const hasDuplicate = existing.some(
    (entry) => entry.name.toLowerCase().trim() === validation.sanitized.toLowerCase()
  );
  if (hasDuplicate) {
    throw new CloudError(
      'CONFLICT',
      'googledrive',
      `Já existe uma pasta ou arquivo chamado "${validation.sanitized}" neste local.`,
      { status: 409 }
    );
  }

  const parentId = parentFolderId && parentFolderId !== 'root' ? parentFolderId : 'root';
  const fields = encodeURIComponent(FILE_FIELDS);
  const url = `${DRIVE_API_BASE}/files?fields=${fields}`;

  const response = await driveFetch(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: validation.sanitized,
        mimeType: GOOGLE_FOLDER_MIME,
        parents: [parentId],
      }),
    },
    options
  );

  const created: GoogleDriveFileResource = await response.json();
  return mapGoogleFileToCloudItem(created);
}

/**
 * Renomeia um arquivo existente no Google Drive evitando colisões de nome na mesma pasta.
 */
export async function renameGoogleDriveFile(
  fileId: string,
  desiredFileName: string,
  options: CloudRequestOptions = {}
): Promise<CloudItem> {
  let candidateName = normalizeMarkdownFileName(desiredFileName);

  try {
    const meta = await getGoogleDriveItemMetadata(fileId, options);
    const parentId = meta.parentReference?.id || 'root';
    const siblings = await listFolderRawNames(parentId, options);
    const siblingNames = siblings
      .filter((s) => s.id !== fileId && !s.isFolder)
      .map((s) => s.name);
    candidateName = computeNextAvailableFileName(candidateName, siblingNames);
  } catch {
    // Se não for possível consultar irmãos, prossegue com o nome normalizado
  }

  const fields = encodeURIComponent(FILE_FIELDS);
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=${fields}`;
  const response = await driveFetch(
    url,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: candidateName }),
    },
    options
  );

  const updated: GoogleDriveFileResource = await response.json();
  return mapGoogleFileToCloudItem(updated);
}

/**
 * Renomeia um arquivo ou pasta no Google Drive.
 */
export async function renameGoogleDriveItem(
  itemId: string,
  desiredName: string,
  isFolder: boolean = false,
  options: CloudRequestOptions = {}
): Promise<CloudItem> {
  const validation = validateCloudItemName(desiredName);
  if (!validation.valid) {
    throw new CloudError(
      'VALIDATION',
      'googledrive',
      validation.error || 'Nome inválido.'
    );
  }

  if (!isFolder) {
    return renameGoogleDriveFile(itemId, validation.sanitized, options);
  }

  const meta = await getGoogleDriveItemMetadata(itemId, options);
  const parentId = meta.parentReference?.id || 'root';
  const siblings = await listFolderRawNames(parentId, options);
  const hasDuplicate = siblings.some(
    (s) => s.id !== itemId && s.name.toLowerCase().trim() === validation.sanitized.toLowerCase()
  );
  if (hasDuplicate) {
    throw new CloudError(
      'CONFLICT',
      'googledrive',
      `Já existe uma pasta ou arquivo chamado "${validation.sanitized}" neste local.`,
      { status: 409 }
    );
  }

  const fields = encodeURIComponent(FILE_FIELDS);
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(itemId)}?fields=${fields}`;
  const response = await driveFetch(
    url,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: validation.sanitized }),
    },
    options
  );

  const updated: GoogleDriveFileResource = await response.json();
  return mapGoogleFileToCloudItem(updated);
}

/**
 * Move um item (arquivo ou pasta) para a lixeira do Google Drive (reversível).
 * Trata HTTP 404 como sucesso idempotente.
 */
export async function deleteGoogleDriveItem(
  itemId: string,
  options: CloudRequestOptions = {}
): Promise<void> {
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(itemId)}`;
  const response = await driveFetch(
    url,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ trashed: true }),
    },
    { ...options, allowedStatuses: [404] }
  );

  if (response.status === 404 || response.ok) {
    return;
  }
}

/**
 * Envia múltiplos itens para a lixeira do Google Drive com concorrência controlada.
 */
export async function deleteGoogleDriveItemsBatch(
  itemIds: string[],
  options: CloudRequestOptions = {}
): Promise<CloudBatchDeleteResult> {
  return runBatchWithConcurrency(
    itemIds,
    4,
    async (id) => {
      await deleteGoogleDriveItem(id, options);
      return id;
    },
    (id) => id,
    'Erro ao excluir item.'
  );
}

async function isDescendantFolder(
  candidateFolderId: string,
  ancestorFolderId: string,
  options: CloudRequestOptions
): Promise<boolean> {
  let currentId: string | undefined = candidateFolderId;
  const visited = new Set<string>();

  for (let depth = 0; depth < 25 && currentId && currentId !== 'root'; depth++) {
    if (currentId === ancestorFolderId) return true;
    if (visited.has(currentId)) break;
    visited.add(currentId);

    try {
      const res = await driveFetch(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(currentId)}?fields=id,parents`,
        { method: 'GET' },
        options
      );
      const data: GoogleDriveFileResource = await res.json();
      currentId = data.parents?.[0];
    } catch {
      break;
    }
  }
  return false;
}

/**
 * Move um arquivo ou pasta para uma pasta de destino no Google Drive.
 */
export async function moveGoogleDriveItem(
  itemId: string,
  targetFolderId: string | undefined,
  options: CloudRequestOptions = {}
): Promise<CloudItem> {
  const destinationId = targetFolderId && targetFolderId !== 'root' ? targetFolderId : 'root';

  if (itemId === destinationId) {
    throw new CloudError(
      'VALIDATION',
      'googledrive',
      'Não é possível mover uma pasta para dentro de si mesma.'
    );
  }

  // Lê item atual para descobrir parents atuais e se é pasta
  const currentRes = await driveFetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(itemId)}?fields=${encodeURIComponent(FILE_FIELDS)}`,
    { method: 'GET' },
    options
  );
  const currentFile: GoogleDriveFileResource = await currentRes.json();

  if (currentFile.mimeType === GOOGLE_FOLDER_MIME && destinationId !== 'root') {
    const cycle = await isDescendantFolder(destinationId, itemId, options);
    if (cycle) {
      throw new CloudError(
        'VALIDATION',
        'googledrive',
        'Não é possível mover uma pasta para dentro de si mesma.'
      );
    }
  }

  const previousParents = (currentFile.parents || []).join(',');
  const fields = encodeURIComponent(FILE_FIELDS);
  const removeParam = previousParents ? `&removeParents=${encodeURIComponent(previousParents)}` : '';
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(itemId)}?addParents=${encodeURIComponent(destinationId)}${removeParam}&fields=${fields}`;

  const response = await driveFetch(
    url,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    },
    options
  );

  const moved: GoogleDriveFileResource = await response.json();
  return mapGoogleFileToCloudItem(moved);
}

/**
 * Move múltiplos itens no Google Drive com concorrência controlada.
 */
export async function moveGoogleDriveItemsBatch(
  itemIds: string[],
  targetFolderId: string | undefined,
  options: CloudRequestOptions = {}
): Promise<CloudBatchItemsResult> {
  return runBatchWithConcurrency(
    itemIds,
    4,
    (id) => moveGoogleDriveItem(id, targetFolderId, options),
    (id) => id,
    'Erro ao mover item.'
  );
}

/**
 * Duplica/copia um arquivo no Google Drive usando o endpoint nativo `/copy` com resolução de nomes.
 */
export async function copyGoogleDriveFile(
  sourceItemId: string,
  sourceItemName: string,
  targetFolderId: string | undefined,
  existingTargetNames: string[] = [],
  options: CloudRequestOptions = {}
): Promise<CloudItem> {
  let knownNames = existingTargetNames;
  if (knownNames.length === 0) {
    try {
      const siblings = await listFolderRawNames(targetFolderId, options);
      knownNames = siblings.filter((s) => !s.isFolder).map((s) => s.name);
    } catch {
      knownNames = existingTargetNames;
    }
  }

  const resolvedName = computeNextAvailableFileName(sourceItemName, knownNames);
  const destinationId = targetFolderId && targetFolderId !== 'root' ? targetFolderId : 'root';
  const fields = encodeURIComponent(FILE_FIELDS);
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(sourceItemId)}/copy?fields=${fields}`;

  const response = await driveFetch(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: resolvedName,
        parents: [destinationId],
      }),
    },
    options
  );

  const copied: GoogleDriveFileResource = await response.json();
  return mapGoogleFileToCloudItem(copied);
}

/**
 * Copia múltiplos arquivos sequencialmente rastreando colisões de nomes no destino.
 */
export async function copyGoogleDriveFilesBatch(
  sourceItems: Array<{ id: string; name: string }>,
  targetFolderId: string | undefined,
  existingTargetNames: string[] = [],
  options: CloudRequestOptions = {}
): Promise<CloudBatchItemsResult> {
  const succeeded: CloudItem[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  const trackedNames = [...existingTargetNames];

  for (const item of sourceItems) {
    try {
      const created = await copyGoogleDriveFile(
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

async function resolveParentNamesMap(
  parentIds: string[],
  options: CloudRequestOptions
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const uniqueIds = Array.from(new Set(parentIds)).slice(0, 20);
  if (uniqueIds.length === 0) return map;

  await runBatchWithConcurrency(
    uniqueIds,
    4,
    async (parentId) => {
      const res = await driveFetch(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(parentId)}?fields=id,name`,
        { method: 'GET' },
        options
      );
      const data: { id?: string; name?: string } = await res.json();
      if (data?.id && data?.name) {
        map.set(data.id, data.name);
      }
      return data;
    },
    (id) => id,
    ''
  );

  return map;
}

/**
 * Pesquisa arquivos e pastas no Google Drive globalmente (por nome ou conteúdo) e filtra tipos suportados.
 */
export async function searchGoogleDriveItems(
  query: string,
  options: CloudRequestOptions = {}
): Promise<CloudItem[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const escaped = escapeDriveQuery(trimmed);
  const driveQuery = encodeURIComponent(
    `(name contains '${escaped}' or fullText contains '${escaped}') and trashed = false`
  );
  const fields = encodeURIComponent(`nextPageToken,files(${FILE_FIELDS})`);

  const rawFiles: GoogleDriveFileResource[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 3; page++) {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `${DRIVE_API_BASE}/files?q=${driveQuery}&fields=${fields}&pageSize=${LIST_PAGE_SIZE}${tokenParam}`;
    const response = await driveFetch(url, { method: 'GET' }, options);
    const data = await response.json();
    const files: GoogleDriveFileResource[] = data.files || [];
    rawFiles.push(...files);
    pageToken = data.nextPageToken;
    if (!pageToken || rawFiles.length >= 500) break;
  }

  const supported = rawFiles.filter((f) => {
    const mapped = mapGoogleFileToCloudItem(f);
    return isSupportedCloudItem(mapped);
  });

  // Best-effort: resolve nomes das pastas pais para exibir subcaminho nos resultados
  const parentIds = supported
    .map((f) => f.parents?.[0])
    .filter((id): id is string => Boolean(id));
  const parentMap = await resolveParentNamesMap(parentIds, options).catch(() => new Map<string, string>());

  return supported.map((f) => {
    const pid = f.parents?.[0];
    const parentName = pid ? parentMap.get(pid) : undefined;
    return mapGoogleFileToCloudItem(f, parentName ? `/${parentName}` : undefined);
  });
}

export { decomposeNumberedFileName, areGoogleVersionTagsEquivalent };
