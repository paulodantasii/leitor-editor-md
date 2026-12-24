import { CloudProviderId, UserPreferences, UserProfile } from '../../types';

export interface CloudRef {
  provider: CloudProviderId;
  itemId: string;
}

export interface CloudRefLike {
  cloudProvider?: CloudProviderId | null;
  cloudItemId?: string | null;
  oneDriveItemId?: string | null;
}

/**
 * Resolve a referência de nuvem de um documento, aba ou item de histórico,
 * preservando retrocompatibilidade com registros legados que usam apenas `oneDriveItemId`.
 */
export function getCloudRef(doc: CloudRefLike | null | undefined): CloudRef | null {
  if (!doc) return null;
  if (doc.cloudProvider && doc.cloudItemId) {
    return { provider: doc.cloudProvider, itemId: doc.cloudItemId };
  }
  if (doc.oneDriveItemId) {
    return { provider: 'onedrive', itemId: doc.oneDriveItemId };
  }
  return null;
}

/**
 * Retorna os campos normalizados para vincular um documento/aba a um provedor em nuvem.
 */
export function withCloudRef(
  provider: CloudProviderId,
  itemId: string
): {
  cloudProvider: CloudProviderId;
  cloudItemId: string;
  oneDriveItemId: string | null;
} {
  return {
    cloudProvider: provider,
    cloudItemId: itemId,
    oneDriveItemId: provider === 'onedrive' ? itemId : null,
  };
}

/**
 * Retorna os campos para desvincular um documento/aba da nuvem.
 */
export function clearCloudRef(): {
  cloudProvider: null;
  cloudItemId: null;
  oneDriveItemId: null;
  cloudETag: null;
  cloudLastModified: null;
} {
  return {
    cloudProvider: null,
    cloudItemId: null,
    oneDriveItemId: null,
    cloudETag: null,
    cloudLastModified: null,
  };
}

export function getCloudProviderLabel(provider: CloudProviderId): string {
  return provider === 'googledrive' ? 'Google Drive' : 'OneDrive';
}

export function getCloudDocId(provider: CloudProviderId, itemId: string): string {
  return `${provider}:${itemId}`;
}

export function isSameCloudRef(a: CloudRef | null | undefined, b: CloudRef | null | undefined): boolean {
  if (!a || !b) return false;
  return a.provider === b.provider && a.itemId === b.itemId;
}

/**
 * Indica se um provedor de nuvem deve aparecer nos menus do aplicativo.
 * Provedores com conta conectada (ou sessão expirada) permanecem sempre visíveis.
 * Provedores totalmente desconectados respeitam a preferência `enabledCloudProviders` (padrão: ativo).
 */
export function isCloudProviderEnabled(
  preferences: Pick<UserPreferences, 'enabledCloudProviders'> | undefined | null,
  cloudAccounts: Partial<Record<CloudProviderId, UserProfile | null>> | undefined | null,
  provider: CloudProviderId
): boolean {
  if (cloudAccounts?.[provider]) {
    return true;
  }
  return preferences?.enabledCloudProviders?.[provider] !== false;
}
