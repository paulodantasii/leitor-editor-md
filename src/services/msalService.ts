import { PublicClientApplication, Configuration, AccountInfo } from '@azure/msal-browser';
import { UserProfile } from '../types';
import { CloudError, CloudSessionRestoreResult } from './cloud/cloudTypes';

const AZURE_CLIENT_ID_KEY = 'leitor_md_azure_client_id';
const DEFAULT_CLIENT_ID = '00000000-0000-0000-0000-000000000000'; // Default placeholder, editable by user in Settings

export function getStoredClientId(): string {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(AZURE_CLIENT_ID_KEY) : null;
    return stored || import.meta.env.VITE_AZURE_CLIENT_ID || '';
  } catch {
    return import.meta.env.VITE_AZURE_CLIENT_ID || '';
  }
}

export function setStoredClientId(clientId: string): void {
  const trimmed = clientId.trim();
  try {
    if (typeof localStorage !== 'undefined') {
      if (trimmed) {
        localStorage.setItem(AZURE_CLIENT_ID_KEY, trimmed);
      } else {
        localStorage.removeItem(AZURE_CLIENT_ID_KEY);
      }
    }
  } catch {
    // ignore
  }
  // Re-initialize MSAL instance
  msalInstance = null;
  msalInitPromise = null;
}

export const LOGIN_SCOPES = ['User.Read', 'Files.ReadWrite', 'Files.ReadWrite.All'];

let msalInstance: PublicClientApplication | null = null;
let msalInitPromise: Promise<PublicClientApplication | null> | null = null;
let inFlightTokenPromise: Promise<string> | null = null;

export async function getMsalInstance(): Promise<PublicClientApplication | null> {
  const clientId = getStoredClientId();
  if (!clientId || clientId === DEFAULT_CLIENT_ID) {
    return null;
  }

  if (msalInstance) {
    return msalInstance;
  }

  if (msalInitPromise) {
    return msalInitPromise;
  }

  msalInitPromise = (async () => {
    const msalConfig: Configuration = {
      auth: {
        clientId: clientId,
        authority: 'https://login.microsoftonline.com/common',
        redirectUri: window.location.origin + import.meta.env.BASE_URL,
      },
      cache: {
        cacheLocation: 'localStorage',
        storeAuthStateInCookie: false,
      },
    };

    const instance = new PublicClientApplication(msalConfig);
    await instance.initialize();
    await instance.handleRedirectPromise().catch(() => null);
    msalInstance = instance;
    return instance;
  })();

  try {
    return await msalInitPromise;
  } finally {
    msalInitPromise = null;
  }
}

function accountToProfile(account: AccountInfo): UserProfile {
  return {
    name: account.name || account.username,
    email: account.username,
  };
}

/**
 * Log in user via MSAL popup.
 */
export async function loginWithOneDrive(): Promise<UserProfile | null> {
  const instance = await getMsalInstance();
  if (!instance) {
    throw new Error('CLIENT_ID_REQUIRED');
  }

  const response = await instance.loginPopup({
    scopes: LOGIN_SCOPES,
    prompt: 'select_account',
  });

  if (response.account) {
    return accountToProfile(response.account);
  }

  return null;
}

/**
 * Gets active account if logged in.
 */
export async function getActiveAccount(): Promise<AccountInfo | null> {
  const instance = await getMsalInstance();
  if (!instance) return null;
  const accounts = instance.getAllAccounts();
  return accounts.length > 0 ? accounts[0] : null;
}

/**
 * Restaura sessão do OneDrive no boot e valida se o token silencioso está ativo ou expirado.
 */
export async function restoreOneDriveSession(): Promise<CloudSessionRestoreResult> {
  const instance = await getMsalInstance();
  if (!instance) {
    return { profile: null, authStatus: 'disconnected' };
  }

  const account = await getActiveAccount();
  if (!account) {
    return { profile: null, authStatus: 'disconnected' };
  }

  const profile = accountToProfile(account);

  // Offline: mantém status conectado para não deslogar enquanto estiver sem rede
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { profile, authStatus: 'connected' };
  }

  try {
    await instance.acquireTokenSilent({
      scopes: LOGIN_SCOPES,
      account,
    });
    return { profile, authStatus: 'connected' };
  } catch (err: any) {
    const errName = String(err?.name || '');
    const errCode = String(err?.errorCode || '');
    const isNetwork =
      errName === 'BrowserAuthError' && errCode.includes('network');
    if (isNetwork) {
      return { profile, authStatus: 'connected' };
    }
    return { profile, authStatus: 'expired' };
  }
}

/**
 * Gets access token silently or via popup (apenas quando `interactive !== false`).
 * Usa trava single-flight para evitar múltiplos popups simultâneos.
 */
export async function getAccessToken(options?: {
  interactive?: boolean;
  forceRefresh?: boolean;
}): Promise<string> {
  const interactive = options?.interactive !== false;
  const forceRefresh = Boolean(options?.forceRefresh);

  const instance = await getMsalInstance();
  if (!instance) throw new Error('CLIENT_ID_REQUIRED');

  const account = await getActiveAccount();
  if (!account) throw new Error('NOT_LOGGED_IN');

  if (inFlightTokenPromise) {
    return inFlightTokenPromise;
  }

  inFlightTokenPromise = (async () => {
    try {
      const response = await instance.acquireTokenSilent({
        scopes: LOGIN_SCOPES,
        account: account,
        forceRefresh,
      });
      return response.accessToken;
    } catch (err) {
      if (!interactive) {
        throw new CloudError(
          'AUTH_REQUIRED',
          'onedrive',
          'Sessão do OneDrive expirada. Clique para reconectar.',
          { status: 401, cause: err }
        );
      }
      console.warn('Silent token acquisition failed, attempting popup token request...', err);
      const response = await instance.acquireTokenPopup({
        scopes: LOGIN_SCOPES,
        account: account,
      });
      return response.accessToken;
    } finally {
      inFlightTokenPromise = null;
    }
  })();

  return inFlightTokenPromise;
}

/**
 * Reconecta uma sessão expirada do OneDrive de forma interativa.
 */
export async function reconnectOneDrive(): Promise<UserProfile | null> {
  await getAccessToken({ interactive: true, forceRefresh: true });
  const account = await getActiveAccount();
  return account ? accountToProfile(account) : null;
}

/**
 * Logout user.
 */
export async function logoutOneDrive(): Promise<void> {
  const instance = await getMsalInstance();
  if (!instance) return;

  const account = await getActiveAccount();
  if (account) {
    await instance.logoutPopup({
      account: account,
    });
  }
}
