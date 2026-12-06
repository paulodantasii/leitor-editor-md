import { CloudItem } from '../../types';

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
