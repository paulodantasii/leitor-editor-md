import { CloudProviderId } from '../../types';
import { CloudError, isCloudError } from './cloudTypes';

export interface CloudFetchOptions {
  provider: CloudProviderId;
  url: string;
  init?: RequestInit;
  getToken: (opts?: { interactive?: boolean; forceRefresh?: boolean }) => Promise<string>;
  interactive?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
  onAuthExpired?: () => void;
  allowedStatuses?: number[];
}

const DEFAULT_TIMEOUT_MS = 20_000;
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_RETRY_DELAY_MS = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(response: Response): number | undefined {
  const raw = response.headers?.get?.('Retry-After');
  if (!raw) return undefined;

  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
  }

  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    if (delta > 0) {
      return Math.min(delta, MAX_RETRY_DELAY_MS);
    }
  }

  return undefined;
}

function computeBackoffDelayMs(attempt: number, retryAfterMs?: number): number {
  if (typeof retryAfterMs === 'number' && retryAfterMs > 0) {
    return retryAfterMs;
  }
  const base = 500 * Math.pow(2, attempt);
  const jitter = Math.floor(Math.random() * 200);
  return Math.min(base + jitter, MAX_RETRY_DELAY_MS);
}

async function extractErrorMessage(response: Response, status: number): Promise<string> {
  try {
    if (typeof response.text === 'function') {
      const rawText = await response.text();
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText);
          const apiMsg =
            parsed?.error?.message ||
            parsed?.error_description ||
            (typeof parsed?.error === 'string' ? parsed.error : null) ||
            parsed?.message;
          if (apiMsg && typeof apiMsg === 'string') {
            return apiMsg;
          }
        } catch {
          // Não é JSON; usa trecho de texto puro se curto
          if (rawText.length <= 240) {
            return rawText;
          }
        }
      }
    } else if (typeof response.json === 'function') {
      const parsed = await response.json();
      const apiMsg = parsed?.error?.message || parsed?.error_description || parsed?.message;
      if (apiMsg && typeof apiMsg === 'string') {
        return apiMsg;
      }
    }
  } catch {
    // ignore parsing failure
  }

  return response.statusText || `HTTP ${status}`;
}

function mapStatusToCloudError(
  provider: CloudProviderId,
  status: number,
  message: string,
  retryAfterMs?: number
): CloudError {
  if (status === 401) {
    return new CloudError('AUTH_REQUIRED', provider, message, { status });
  }
  if (status === 412) {
    return new CloudError('CONFLICT', provider, message, { status });
  }
  if (status === 404) {
    return new CloudError('NOT_FOUND', provider, message, { status });
  }
  if (status === 403) {
    return new CloudError('FORBIDDEN', provider, message, { status });
  }
  if (status === 429) {
    return new CloudError('RATE_LIMITED', provider, message, {
      status,
      retryable: true,
      retryAfterMs,
    });
  }
  if (status >= 500) {
    return new CloudError('NETWORK', provider, message, {
      status,
      retryable: true,
    });
  }
  return new CloudError('UNKNOWN', provider, message, { status });
}

function getDefaultMaxRetries(method?: string): number {
  const normalized = (method || 'GET').toUpperCase();
  return normalized === 'GET' || normalized === 'HEAD' || normalized === 'DELETE' ? 2 : 1;
}

/**
 * Executa requisição HTTP autenticada contra APIs de nuvem com:
 * - Timeout via AbortController (compatível com Safari/iPadOS)
 * - Recuperação automática de HTTP 401 via forceRefresh (1 tentativa)
 * - Retry com backoff exponencial + jitter e suporte a Retry-After em 429/5xx/falha de rede
 * - Parsing seguro de mensagens de erro (mesmo com HTTP/2 sem statusText ou mocks parciais)
 */
export async function cloudFetch(options: CloudFetchOptions): Promise<Response> {
  const {
    provider,
    url,
    init = {},
    getToken,
    interactive = true,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxRetries = getDefaultMaxRetries(init.method),
    onAuthExpired,
    allowedStatuses = [],
  } = options;

  let refreshedAfter401 = false;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let token: string;
    try {
      token = await getToken({
        interactive,
        forceRefresh: refreshedAfter401,
      });
    } catch (err: any) {
      if (isCloudError(err)) {
        if (err.code === 'AUTH_REQUIRED') {
          onAuthExpired?.();
        }
        throw err;
      }
      const msg = String(err?.message || '');
      if (msg === 'CLIENT_ID_REQUIRED') {
        throw new CloudError('CLIENT_ID_REQUIRED', provider, msg, { cause: err });
      }
      if (
        msg === 'NOT_LOGGED_IN' ||
        msg.includes('401') ||
        msg.includes('login') ||
        msg.includes('token')
      ) {
        onAuthExpired?.();
        throw new CloudError('AUTH_REQUIRED', provider, msg || 'Sessão expirada.', {
          status: 401,
          cause: err,
        });
      }
      throw new CloudError('UNKNOWN', provider, msg || 'Falha ao obter credencial.', { cause: err });
    }

    const controller = new AbortController();
    const externalSignal = init.signal;
    let timedOut = false;

    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        throw new CloudError('CANCELLED', provider, 'Operação cancelada.');
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const headers: Record<string, string> = {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${token}`,
      };

      const response = await fetch(url, {
        ...init,
        headers,
        signal: controller.signal,
      });

      const status = typeof response.status === 'number' ? response.status : response.ok ? 200 : 500;

      if (response.ok || allowedStatuses.includes(status)) {
        return response;
      }

      // Recuperação single-attempt de HTTP 401
      if (status === 401 && !refreshedAfter401) {
        refreshedAfter401 = true;
        attempt--; // Não consome tentativa de rede ao tentar renovar o token 1 vez
        continue;
      }

      if (status === 401) {
        onAuthExpired?.();
      }

      const retryAfterMs = parseRetryAfterMs(response);

      if (RETRYABLE_STATUSES.has(status) && attempt < maxRetries) {
        await sleep(computeBackoffDelayMs(attempt, retryAfterMs));
        continue;
      }

      const message = await extractErrorMessage(response, status);
      throw mapStatusToCloudError(provider, status, message, retryAfterMs);
    } catch (err: any) {
      if (isCloudError(err)) {
        throw err;
      }

      if (timedOut) {
        if (attempt < maxRetries) {
          await sleep(computeBackoffDelayMs(attempt));
          continue;
        }
        throw new CloudError(
          'TIMEOUT',
          provider,
          'Tempo limite de conexão excedido ao comunicar com a nuvem.',
          { retryable: true, cause: err }
        );
      }

      if (err?.name === 'AbortError') {
        throw new CloudError('CANCELLED', provider, 'Operação cancelada.', { cause: err });
      }

      // Erro transitório de rede (TypeError: Failed to fetch, etc.)
      if (attempt < maxRetries) {
        await sleep(computeBackoffDelayMs(attempt));
        continue;
      }

      throw new CloudError(
        'NETWORK',
        provider,
        err?.message || 'Erro de rede ao comunicar com a nuvem.',
        { retryable: true, cause: err }
      );
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  throw new CloudError('UNKNOWN', provider, 'Falha inesperada na requisição.');
}
