import { CloudItem, CloudProviderId } from '../../types';

const INVALID_CLOUD_NAME_CHARS = /[\\/:*?"<>|]/;
const RESERVED_DOS_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

/**
 * Valida se um nome de pasta ou arquivo é permitido (compatível com OneDrive, Google Drive e Windows).
 */
export function validateCloudItemName(rawName: string): {
  valid: boolean;
  sanitized: string;
  error?: string;
} {
  const sanitized = rawName.trim().replace(/\.+$/, '').trim();
  if (!sanitized || /^[.\s]+$/.test(sanitized)) {
    return { valid: false, sanitized: '', error: 'O nome não pode ficar vazio.' };
  }
  if (INVALID_CLOUD_NAME_CHARS.test(sanitized)) {
    return {
      valid: false,
      sanitized,
      error: 'O nome contém caracteres inválidos (\\ / : * ? " < > |).',
    };
  }
  if (RESERVED_DOS_NAMES.test(sanitized)) {
    return {
      valid: false,
      sanitized,
      error: 'Este nome é reservado pelo sistema e não pode ser utilizado.',
    };
  }
  return { valid: true, sanitized };
}

/**
 * Verifica se o item retornado por um provedor em nuvem é uma pasta ou documento Markdown/texto suportado.
 */
export function isSupportedCloudItem(item: CloudItem): boolean {
  if (Boolean(item.folder)) return true;
  if (item.file || !item.folder) {
    const name = (item.name || '').toLowerCase();
    return name.endsWith('.md') || name.endsWith('.markdown') || name.endsWith('.txt');
  }
  return false;
}

/**
 * Normaliza o nome do arquivo garantindo a extensão .md ou preservando .markdown / .txt.
 */
export function normalizeMarkdownFileName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'Sem Título.md';
  if (/\.(md|markdown|txt)$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}.md`;
}

/**
 * Decompõe um nome de arquivo em base, sufixo numérico entre parênteses e extensão.
 */
export function decomposeNumberedFileName(fileName: string): {
  base: string;
  currentNum: number;
  ext: string;
} {
  const match = fileName.match(/^(.*?)(?: \((\d+)\))?(\.[^.]*)?$/);
  return {
    base: match && match[1] ? match[1] : fileName,
    currentNum: match && match[2] ? parseInt(match[2], 10) : 0,
    ext: match && match[3] ? match[3] : '.md',
  };
}

/**
 * Calcula o próximo nome disponível em uma lista de nomes existentes,
 * adicionando ou incrementando sufixo numérico com parênteses: nome (1).md, nome (2).md...
 */
export function computeNextAvailableFileName(desiredName: string, existingNames: string[] = []): string {
  const normalized = normalizeMarkdownFileName(desiredName);
  const existingSet = new Set(existingNames.map((n) => n.toLowerCase().trim()));

  if (!existingSet.has(normalized.toLowerCase())) {
    return normalized;
  }

  const { base, currentNum, ext } = decomposeNumberedFileName(normalized);
  let n = currentNum > 0 ? currentNum + 1 : 1;
  while (existingSet.has(`${base} (${n})${ext}`.toLowerCase())) {
    n++;
  }
  return `${base} (${n})${ext}`;
}

/**
 * Executa operações em lote com concorrência limitada sem mutar o array original.
 */
export async function runBatchWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
  getId: (item: T) => string,
  fallbackError: string
): Promise<{ succeeded: R[]; failed: Array<{ id: string; error: string }> }> {
  const succeeded: R[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  const safeConcurrency = Math.max(1, concurrency);

  for (let i = 0; i < items.length; i += safeConcurrency) {
    const chunk = items.slice(i, i + safeConcurrency);
    const results = await Promise.allSettled(chunk.map((item) => worker(item)));

    results.forEach((res, idx) => {
      if (res.status === 'fulfilled') {
        succeeded.push(res.value);
      } else {
        failed.push({
          id: getId(chunk[idx]),
          error: res.reason?.message || fallbackError,
        });
      }
    });
  }

  return { succeeded, failed };
}

/**
 * Extrai o hash MD5 de conteúdo de uma tag de versão do Google Drive
 * (suporta o formato atual `gdmd5:<md5>` e o legado `gdv:<version>:<md5>`).
 */
export function extractGoogleContentHash(tag?: string | null): string | null {
  if (!tag) return null;
  if (tag.startsWith('gdmd5:')) {
    return tag.slice('gdmd5:'.length) || null;
  }
  if (tag.startsWith('gdv:')) {
    const parts = tag.split(':');
    return parts[2] || null;
  }
  return null;
}

/**
 * Compara duas tags de versão do Google Drive ignorando o contador volátil `version`
 * e garantindo migração suave de tags legadas `gdv:<version>:<md5>`.
 */
export function areGoogleVersionTagsEquivalent(
  expectedTag?: string | null,
  remoteTag?: string | null
): boolean {
  if (!expectedTag || !remoteTag) return true;
  if (expectedTag === remoteTag) return true;

  const expectedHash = extractGoogleContentHash(expectedTag);
  const remoteHash = extractGoogleContentHash(remoteTag);
  if (expectedHash && remoteHash) {
    return expectedHash === remoteHash;
  }

  // Migração suave: tag legada sem hash (ex.: `gdv:8:`) para novo formato (`gdmd5:` / `gdrev:`)
  if (expectedTag.startsWith('gdv:') && !expectedHash && !remoteTag.startsWith('gdv:')) {
    return true;
  }

  return false;
}

/**
 * Verifica se dois eTags representam a mesma versão de conteúdo.
 * Retorna `true` apenas quando ambos existem e são equivalentes para o provedor.
 */
export function areCloudETagsEqual(
  provider: CloudProviderId,
  localETag?: string | null,
  remoteETag?: string | null
): boolean {
  if (!localETag || !remoteETag) return false;
  if (provider === 'googledrive') {
    return areGoogleVersionTagsEquivalent(localETag, remoteETag);
  }
  return localETag === remoteETag;
}
