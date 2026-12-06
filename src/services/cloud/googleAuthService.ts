import { CloudAuthStatus, UserProfile } from '../../types';
import { CloudError, CloudSessionRestoreResult, isCloudError } from './cloudTypes';

const GOOGLE_CLIENT_ID_KEY = 'leitor_md_google_client_id';
const GOOGLE_SESSION_KEY = 'leitor_md_google_session_v1';
const GSI_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

export const GOOGLE_DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'openid',
  'email',
  'profile',
].join(' ');

const TOKEN_EXPIRY_SAFETY_MARGIN_MS = 90_000;
const SCRIPT_LOAD_TIMEOUT_MS = 15_000;
const POPUP_TIMEOUT_MS = 90_000;

interface StoredGoogleSession {
  accessToken: string;
  expiresAt: number;
  profile: UserProfile | null;
  clientId: string;
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
  error_description?: string;
}

interface GoogleErrorResponse {
  type?: string;
  message?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            hint?: string;
            callback: (resp: GoogleTokenResponse) => void;
            error_callback?: (err: GoogleErrorResponse) => void;
          }) => GoogleTokenClient;
          revoke?: (token: string, done?: () => void) => void;
        };
      };
    };
  }
}

let cachedSession: StoredGoogleSession | null = null;
let scriptLoadPromise: Promise<void> | null = null;
let inFlightTokenPromise: Promise<StoredGoogleSession> | null = null;
let storageListenerRegistered = false;
const sessionListeners = new Set<(result: CloudSessionRestoreResult) => void>();

function readStoredSession(expectedClientId?: string): StoredGoogleSession | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(GOOGLE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredGoogleSession;
    if (!parsed || typeof parsed !== 'object') return null;
    if (expectedClientId && parsed.clientId && parsed.clientId !== expectedClientId) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeStoredSession(session: StoredGoogleSession | null): void {
  cachedSession = session;
  try {
    if (typeof localStorage === 'undefined') return;
    if (!session) {
      localStorage.removeItem(GOOGLE_SESSION_KEY);
    } else {
      localStorage.setItem(GOOGLE_SESSION_KEY, JSON.stringify(session));
    }
  } catch {
    // ignore storage quota errors
  }
}

function computeSessionRestoreResult(session: StoredGoogleSession | null): CloudSessionRestoreResult {
  if (!session) {
    return { profile: null, authStatus: 'disconnected' };
  }
  const hasValidToken =
    Boolean(session.accessToken) &&
    typeof session.expiresAt === 'number' &&
    Date.now() < session.expiresAt - TOKEN_EXPIRY_SAFETY_MARGIN_MS;

  if (hasValidToken) {
    return {
      profile: session.profile,
      authStatus: 'connected',
    };
  }

  if (session.profile) {
    return {
      profile: session.profile,
      authStatus: 'expired',
    };
  }

  return { profile: null, authStatus: 'disconnected' };
}

function ensureStorageSyncListener(): void {
  if (storageListenerRegistered || typeof window === 'undefined') return;
  storageListenerRegistered = true;

  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key !== GOOGLE_SESSION_KEY) return;
    const nextSession = readStoredSession(getStoredGoogleClientId());
    cachedSession = nextSession;
    const result = computeSessionRestoreResult(nextSession);
    sessionListeners.forEach((listener) => {
      try {
        listener(result);
      } catch {
        // ignore listener failure
      }
    });
  });
}

export function subscribeGoogleSessionChange(
  listener: (result: CloudSessionRestoreResult) => void
): () => void {
  ensureStorageSyncListener();
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function getStoredGoogleClientId(): string {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(GOOGLE_CLIENT_ID_KEY) : null;
    return stored || import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
  } catch {
    return import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
  }
}

export function setStoredGoogleClientId(clientId: string): void {
  const trimmed = clientId.trim();
  const prev = getStoredGoogleClientId();
  try {
    if (typeof localStorage !== 'undefined') {
      if (trimmed) {
        localStorage.setItem(GOOGLE_CLIENT_ID_KEY, trimmed);
      } else {
        localStorage.removeItem(GOOGLE_CLIENT_ID_KEY);
      }
    }
  } catch {
    // ignore
  }
  if (prev !== trimmed) {
    writeStoredSession(null);
  }
}

/**
 * Carrega sob demanda o SDK oficial Google Identity Services (GIS).
 */
export async function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new CloudError('NETWORK', 'googledrive', 'Ambiente sem navegador para autenticação Google.');
  }

  if (window.google?.accounts?.oauth2?.initTokenClient) {
    return;
  }

  if (scriptLoadPromise) {
    return scriptLoadPromise;
  }

  scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GSI_SCRIPT_URL}"]`) as HTMLScriptElement | null;
    if (existing && window.google?.accounts?.oauth2?.initTokenClient) {
      resolve();
      return;
    }

    const script = existing || document.createElement('script');
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      scriptLoadPromise = null;
      reject(
        new CloudError(
          'TIMEOUT',
          'googledrive',
          'Tempo esgotado ao carregar o serviço de login do Google. Verifique sua conexão.',
          { retryable: true }
        )
      );
    }, SCRIPT_LOAD_TIMEOUT_MS);

    const onReady = () => {
      if (settled) return;
      if (window.google?.accounts?.oauth2?.initTokenClient) {
        settled = true;
        clearTimeout(timer);
        resolve();
      } else {
        settled = true;
        clearTimeout(timer);
        scriptLoadPromise = null;
        reject(
          new CloudError(
            'NETWORK',
            'googledrive',
            'Serviço de autenticação Google indisponível no momento.'
          )
        );
      }
    };

    const onError = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      scriptLoadPromise = null;
      reject(
        new CloudError(
          'NETWORK',
          'googledrive',
          'Não foi possível carregar o login do Google. Verifique sua conexão com a internet.',
          { retryable: true }
        )
      );
    };

    script.addEventListener('load', onReady, { once: true });
    script.addEventListener('error', onError, { once: true });

    if (!existing) {
      script.src = GSI_SCRIPT_URL;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
  });

  return scriptLoadPromise;
}

async function fetchGoogleUserProfile(
  accessToken: string,
  fallbackProfile: UserProfile | null
): Promise<UserProfile | null> {
  try {
    const res = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return fallbackProfile;
    const info = await res.json();
    const email = info?.email || fallbackProfile?.email || '';
    const name = info?.name || email || fallbackProfile?.name || 'Usuário Google';
    return {
      name,
      email,
      avatarUrl: info?.picture || fallbackProfile?.avatarUrl,
    };
  } catch {
    return fallbackProfile;
  }
}

async function requestGoogleTokenInternal(
  prompt: '' | 'select_account' | 'consent',
  hint?: string
): Promise<StoredGoogleSession> {
  const clientId = getStoredGoogleClientId();
  if (!clientId) {
    throw new CloudError(
      'CLIENT_ID_REQUIRED',
      'googledrive',
      'CLIENT_ID_REQUIRED'
    );
  }

  await loadGoogleIdentityScript();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2?.initTokenClient) {
    throw new CloudError(
      'NETWORK',
      'googledrive',
      'Biblioteca de autenticação Google não foi inicializada.'
    );
  }

  const tokenResp = await new Promise<GoogleTokenResponse>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(
        new CloudError(
          'TIMEOUT',
          'googledrive',
          'Tempo limite excedido aguardando confirmação de login no Google.'
        )
      );
    }, POPUP_TIMEOUT_MS);

    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_DRIVE_SCOPES,
      ...(hint ? { hint } : {}),
      callback: (resp: GoogleTokenResponse) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (resp?.error || !resp?.access_token) {
          const errCode = resp?.error || 'unknown_error';
          if (errCode === 'access_denied') {
            reject(
              new CloudError(
                'CANCELLED',
                'googledrive',
                'Permissão de acesso ao Google Drive foi cancelada.'
              )
            );
            return;
          }
          reject(
            new CloudError(
              'AUTH_REQUIRED',
              'googledrive',
              resp?.error_description || `Falha na autenticação Google (${errCode}).`,
              { status: 401 }
            )
          );
          return;
        }
        resolve(resp);
      },
      error_callback: (err: GoogleErrorResponse) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err?.type === 'popup_closed') {
          reject(
            new CloudError(
              'CANCELLED',
              'googledrive',
              'Janela de login do Google fechada antes de concluir.'
            )
          );
          return;
        }
        if (err?.type === 'popup_failed_to_open') {
          reject(
            new CloudError(
              'AUTH_REQUIRED',
              'googledrive',
              'Pop-up bloqueado pelo navegador. Permita pop-ups para conectar ao Google Drive.',
              { status: 401 }
            )
          );
          return;
        }
        reject(
          new CloudError(
            'AUTH_REQUIRED',
            'googledrive',
            err?.message || 'Não foi possível abrir o login do Google.',
            { status: 401 }
          )
        );
      },
    });

    client.requestAccessToken({
      prompt,
      ...(hint ? { hint } : {}),
    });
  });

  const expiresInSec = Number(tokenResp.expires_in || 3600);
  const expiresAt = Date.now() + Math.max(60, expiresInSec) * 1000;
  const previousProfile = cachedSession?.profile || readStoredSession(clientId)?.profile || null;
  const profile = await fetchGoogleUserProfile(tokenResp.access_token!, previousProfile);

  const nextSession: StoredGoogleSession = {
    accessToken: tokenResp.access_token!,
    expiresAt,
    profile,
    clientId,
  };

  writeStoredSession(nextSession);
  return nextSession;
}

function getEffectiveSession(): StoredGoogleSession | null {
  const clientId = getStoredGoogleClientId();
  if (!clientId) return null;
  if (cachedSession && cachedSession.clientId === clientId) {
    return cachedSession;
  }
  const fromStorage = readStoredSession(clientId);
  cachedSession = fromStorage;
  return fromStorage;
}

/**
 * Obtém o access token do Google Drive.
 * Quando `interactive === false` (ex.: autosave/polling em segundo plano), nunca abre pop-up.
 */
export async function getGoogleAccessToken(options?: {
  interactive?: boolean;
  forceRefresh?: boolean;
}): Promise<string> {
  ensureStorageSyncListener();
  const clientId = getStoredGoogleClientId();
  if (!clientId) {
    throw new CloudError('CLIENT_ID_REQUIRED', 'googledrive', 'CLIENT_ID_REQUIRED');
  }

  const session = getEffectiveSession();
  const isTokenValid =
    Boolean(session?.accessToken) &&
    typeof session?.expiresAt === 'number' &&
    Date.now() < session.expiresAt - TOKEN_EXPIRY_SAFETY_MARGIN_MS;

  if (!options?.forceRefresh && isTokenValid && session) {
    return session.accessToken;
  }

  if (options?.interactive === false) {
    throw new CloudError(
      'AUTH_REQUIRED',
      'googledrive',
      'Sessão do Google Drive expirada. Clique para reconectar.',
      { status: 401 }
    );
  }

  if (inFlightTokenPromise) {
    const joined = await inFlightTokenPromise;
    return joined.accessToken;
  }

  const hint = session?.profile?.email || undefined;
  inFlightTokenPromise = (async () => {
    try {
      // Tenta renovação suave com hint quando já existe sessão anterior
      if (hint) {
        try {
          return await requestGoogleTokenInternal('', hint);
        } catch (err) {
          if (isCloudError(err) && (err.code === 'CANCELLED' || err.code === 'TIMEOUT')) {
            throw err;
          }
          // Fallback para seleção explícita de conta se o Google exigir interação
        }
      }
      return await requestGoogleTokenInternal('select_account', hint);
    } finally {
      inFlightTokenPromise = null;
    }
  })();

  const result = await inFlightTokenPromise;
  return result.accessToken;
}

/**
 * Restaura estado da sessão do Google Drive no boot sem disparar popups.
 */
export async function restoreGoogleSession(): Promise<CloudSessionRestoreResult> {
  ensureStorageSyncListener();
  const clientId = getStoredGoogleClientId();
  if (!clientId) {
    return { profile: null, authStatus: 'disconnected' };
  }
  const session = getEffectiveSession();
  return computeSessionRestoreResult(session);
}

/**
 * Inicia login interativo explícito no Google Drive.
 */
export async function loginWithGoogleDrive(): Promise<UserProfile | null> {
  ensureStorageSyncListener();
  const clientId = getStoredGoogleClientId();
  if (!clientId) {
    throw new CloudError('CLIENT_ID_REQUIRED', 'googledrive', 'CLIENT_ID_REQUIRED');
  }

  if (inFlightTokenPromise) {
    const joined = await inFlightTokenPromise;
    return joined.profile;
  }

  inFlightTokenPromise = (async () => {
    try {
      return await requestGoogleTokenInternal('select_account');
    } finally {
      inFlightTokenPromise = null;
    }
  })();

  const session = await inFlightTokenPromise;
  return session.profile;
}

/**
 * Reconecta uma sessão expirada do Google Drive.
 */
export async function reconnectGoogleDrive(): Promise<UserProfile | null> {
  await getGoogleAccessToken({ interactive: true, forceRefresh: true });
  return getEffectiveSession()?.profile || null;
}

/**
 * Marca o token atual como expirado mantendo o perfil salvo para reconexão em 1 clique.
 */
export function markGoogleTokenExpired(): void {
  const session = getEffectiveSession();
  if (!session) return;
  writeStoredSession({
    ...session,
    accessToken: '',
    expiresAt: 0,
  });
}

/**
 * Desconecta a conta do Google Drive e revoga o token atual (best-effort).
 */
export async function logoutGoogleDrive(): Promise<void> {
  const session = getEffectiveSession();
  const token = session?.accessToken;
  writeStoredSession(null);

  if (!token) return;

  try {
    if (typeof window !== 'undefined' && window.google?.accounts?.oauth2?.revoke) {
      await new Promise<void>((resolve) => {
        window.google!.accounts!.oauth2!.revoke!(token, () => resolve());
      });
    } else if (typeof fetch === 'function') {
      await fetch(`${GOOGLE_REVOKE_URL}?token=${encodeURIComponent(token)}`, {
        method: 'POST',
      }).catch(() => {});
    }
  } catch {
    // ignore revoke errors
  }
}

export function getGoogleAuthStatus(): CloudAuthStatus {
  return computeSessionRestoreResult(getEffectiveSession()).authStatus;
}
