import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cloudFetch } from './cloudHttpClient';
import { isCloudError } from './cloudTypes';

describe('cloudHttpClient', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('injeta Bearer token e retorna resposta em caso de sucesso', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const getToken = vi.fn().mockResolvedValue('tok-1');
    const res = await cloudFetch({
      provider: 'googledrive',
      url: 'https://www.googleapis.com/drive/v3/files',
      getToken,
    });

    expect(res.ok).toBe(true);
    expect(getToken).toHaveBeenCalledWith({ interactive: true, forceRefresh: false });
    const [, init] = mockFetch.mock.calls[0];
    expect(init.headers.Authorization).toBe('Bearer tok-1');
  });

  it('recupera automaticamente de HTTP 401 chamando forceRefresh uma única vez', async () => {
    let callNum = 0;
    const mockFetch = vi.fn().mockImplementation(() => {
      callNum++;
      if (callNum === 1) {
        return Promise.resolve({
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
          text: async () => JSON.stringify({ error: { message: 'Invalid Credentials' } }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ id: 'ok' }),
      });
    });
    vi.stubGlobal('fetch', mockFetch);

    const getToken = vi
      .fn()
      .mockResolvedValueOnce('expired-tok')
      .mockResolvedValueOnce('fresh-tok');

    const res = await cloudFetch({
      provider: 'googledrive',
      url: 'https://www.googleapis.com/drive/v3/files/1',
      getToken,
    });

    expect(res.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(getToken).toHaveBeenNthCalledWith(1, { interactive: true, forceRefresh: false });
    expect(getToken).toHaveBeenNthCalledWith(2, { interactive: true, forceRefresh: true });
  });

  it('dispara onAuthExpired e lança CloudError AUTH_REQUIRED se persistir 401', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: '',
      text: async () => JSON.stringify({ error: { message: 'Token revoked' } }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const onAuthExpired = vi.fn();
    const getToken = vi.fn().mockResolvedValue('bad-tok');

    let caught: unknown;
    try {
      await cloudFetch({
        provider: 'onedrive',
        url: 'https://graph.microsoft.com/v1.0/me/drive/root',
        getToken,
        onAuthExpired,
      });
    } catch (err) {
      caught = err;
    }

    expect(isCloudError(caught)).toBe(true);
    if (isCloudError(caught)) {
      expect(caught.code).toBe('AUTH_REQUIRED');
      expect(caught.message).toBe('Token revoked');
      expect(caught.status).toBe(401);
    }
    expect(onAuthExpired).toHaveBeenCalledTimes(1);
  });

  it('faz retry em HTTP 429 respeitando header Retry-After e depois sucede', async () => {
    let attempts = 0;
    const mockFetch = vi.fn().mockImplementation(() => {
      attempts++;
      if (attempts === 1) {
        return Promise.resolve({
          ok: false,
          status: 429,
          statusText: 'Too Many Requests',
          headers: new Headers({ 'Retry-After': '0' }),
          text: async () => JSON.stringify({ error: { message: 'Rate limit exceeded' } }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ value: [] }),
      });
    });
    vi.stubGlobal('fetch', mockFetch);

    const res = await cloudFetch({
      provider: 'googledrive',
      url: 'https://www.googleapis.com/drive/v3/files',
      getToken: vi.fn().mockResolvedValue('tok'),
      maxRetries: 1,
    });

    expect(res.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('lança CloudError TIMEOUT quando excede timeoutMs via AbortController', async () => {
    vi.useFakeTimers();
    const mockFetch = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });
    });
    vi.stubGlobal('fetch', mockFetch);

    const promise = cloudFetch({
      provider: 'googledrive',
      url: 'https://www.googleapis.com/drive/v3/files',
      getToken: vi.fn().mockResolvedValue('tok'),
      timeoutMs: 100,
      maxRetries: 0,
    });

    const expectation = expect(promise).rejects.toMatchObject({
      name: 'CloudError',
      code: 'TIMEOUT',
      retryable: true,
    });

    await vi.advanceTimersByTimeAsync(150);
    await expectation;
  });

  it('extrai mensagem JSON da API mesmo quando statusText está vazio (HTTP/2)', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      statusText: '',
      text: async () => JSON.stringify({ error: { message: 'Insufficient Permission' } }),
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(
      cloudFetch({
        provider: 'googledrive',
        url: 'https://www.googleapis.com/drive/v3/files',
        getToken: vi.fn().mockResolvedValue('tok'),
        maxRetries: 0,
      })
    ).rejects.toMatchObject({
      name: 'CloudError',
      code: 'FORBIDDEN',
      message: 'Insufficient Permission',
      status: 403,
    });
  });
});
