import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getStoredGoogleClientId,
  setStoredGoogleClientId,
  restoreGoogleSession,
  getGoogleAccessToken,
  logoutGoogleDrive,
  markGoogleTokenExpired,
} from './googleAuthService';
import { isCloudError } from './cloudTypes';

describe('googleAuthService', () => {
  let mockStorage: Record<string, string>;

  beforeEach(() => {
    vi.restoreAllMocks();
    mockStorage = {};
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((k: string) => mockStorage[k] ?? null),
      setItem: vi.fn((k: string, v: string) => {
        mockStorage[k] = v;
      }),
      removeItem: vi.fn((k: string) => {
        delete mockStorage[k];
      }),
    });
    setStoredGoogleClientId('');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('restaura sessão como disconnected quando não há Client ID configurado', async () => {
    const res = await restoreGoogleSession();
    expect(res).toEqual({ profile: null, authStatus: 'disconnected' });
  });

  it('restaura sessão como connected quando token salvo ainda é válido', async () => {
    setStoredGoogleClientId('google-client-123');
    mockStorage['leitor_md_google_session_v1'] = JSON.stringify({
      accessToken: 'valid-token',
      expiresAt: Date.now() + 3600_000,
      profile: { name: 'Ana', email: 'ana@gmail.com' },
      clientId: 'google-client-123',
    });

    const res = await restoreGoogleSession();
    expect(res.authStatus).toBe('connected');
    expect(res.profile?.email).toBe('ana@gmail.com');

    const token = await getGoogleAccessToken({ interactive: false });
    expect(token).toBe('valid-token');
  });

  it('restaura sessão como expired quando token expirou mas perfil existe', async () => {
    setStoredGoogleClientId('google-client-123');
    mockStorage['leitor_md_google_session_v1'] = JSON.stringify({
      accessToken: 'old-token',
      expiresAt: Date.now() - 10_000,
      profile: { name: 'Ana', email: 'ana@gmail.com' },
      clientId: 'google-client-123',
    });

    const res = await restoreGoogleSession();
    expect(res.authStatus).toBe('expired');
    expect(res.profile?.email).toBe('ana@gmail.com');
  });

  it('nunca abre popup quando interactive === false e token expirou', async () => {
    setStoredGoogleClientId('google-client-123');
    mockStorage['leitor_md_google_session_v1'] = JSON.stringify({
      accessToken: 'old-token',
      expiresAt: Date.now() - 10_000,
      profile: { name: 'Ana', email: 'ana@gmail.com' },
      clientId: 'google-client-123',
    });

    let caught: unknown;
    try {
      await getGoogleAccessToken({ interactive: false });
    } catch (err) {
      caught = err;
    }

    expect(isCloudError(caught)).toBe(true);
    if (isCloudError(caught)) {
      expect(caught.code).toBe('AUTH_REQUIRED');
    }
  });

  it('markGoogleTokenExpired invalida token mantendo perfil para reconexão', async () => {
    setStoredGoogleClientId('google-client-123');
    mockStorage['leitor_md_google_session_v1'] = JSON.stringify({
      accessToken: 'valid-token',
      expiresAt: Date.now() + 3600_000,
      profile: { name: 'Ana', email: 'ana@gmail.com' },
      clientId: 'google-client-123',
    });

    markGoogleTokenExpired();
    const res = await restoreGoogleSession();
    expect(res.authStatus).toBe('expired');
    expect(res.profile?.email).toBe('ana@gmail.com');
  });

  it('logoutGoogleDrive limpa sessão e revoga token', async () => {
    setStoredGoogleClientId('google-client-123');
    mockStorage['leitor_md_google_session_v1'] = JSON.stringify({
      accessToken: 'tok-revoke',
      expiresAt: Date.now() + 3600_000,
      profile: { name: 'Ana', email: 'ana@gmail.com' },
      clientId: 'google-client-123',
    });

    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', mockFetch);

    await logoutGoogleDrive();
    expect(mockStorage['leitor_md_google_session_v1']).toBeUndefined();
    expect(getStoredGoogleClientId()).toBe('google-client-123');
  });
});
