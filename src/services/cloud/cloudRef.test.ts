import { describe, expect, it } from 'vitest';
import { isCloudProviderEnabled } from './cloudRef';

const mockProfile = {
  name: 'Teste',
  email: 'teste@example.com',
};

describe('isCloudProviderEnabled', () => {
  it('returns true by default when enabledCloudProviders is undefined', () => {
    expect(isCloudProviderEnabled({}, {}, 'googledrive')).toBe(true);
    expect(isCloudProviderEnabled({}, {}, 'onedrive')).toBe(true);
    expect(isCloudProviderEnabled(undefined, undefined, 'onedrive')).toBe(true);
  });

  it('returns false when explicitly disabled and disconnected', () => {
    const prefs = { enabledCloudProviders: { onedrive: false } };
    expect(isCloudProviderEnabled(prefs, {}, 'onedrive')).toBe(false);
    expect(isCloudProviderEnabled(prefs, { onedrive: null }, 'onedrive')).toBe(false);
  });

  it('does not affect the other provider when only one is disabled', () => {
    const prefs = { enabledCloudProviders: { onedrive: false } };
    expect(isCloudProviderEnabled(prefs, {}, 'googledrive')).toBe(true);
    expect(isCloudProviderEnabled(prefs, {}, 'onedrive')).toBe(false);
  });

  it('returns true when an account is connected even if disabled in preferences', () => {
    const prefs = { enabledCloudProviders: { onedrive: false } };
    expect(isCloudProviderEnabled(prefs, { onedrive: mockProfile }, 'onedrive')).toBe(true);
  });
});
