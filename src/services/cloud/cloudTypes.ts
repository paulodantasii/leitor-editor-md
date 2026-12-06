import { CloudAuthStatus, CloudItem, CloudProviderId, UserProfile } from '../../types';

export type CloudErrorCode =
  | 'AUTH_REQUIRED'
  | 'CLIENT_ID_REQUIRED'
  | 'CONFLICT'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'VALIDATION'
  | 'CANCELLED'
  | 'UNKNOWN';

export interface CloudErrorOptions {
  status?: number;
  retryable?: boolean;
  retryAfterMs?: number;
  cause?: unknown;
}

/**
 * Erro tipado para operações de provedores em nuvem (Google Drive / OneDrive).
 */
export class CloudError extends Error {
  public readonly code: CloudErrorCode;
  public readonly provider: CloudProviderId;
  public readonly status?: number;
  public readonly retryable: boolean;
  public readonly retryAfterMs?: number;
  public readonly cause?: unknown;

  constructor(
    code: CloudErrorCode,
    provider: CloudProviderId,
    message: string,
    options: CloudErrorOptions = {}
  ) {
    super(message);
    this.name = 'CloudError';
    this.code = code;
    this.provider = provider;
    this.status = options.status;
    this.retryable = Boolean(options.retryable);
    this.retryAfterMs = options.retryAfterMs;
    this.cause = options.cause;
  }
}

export function isCloudError(err: unknown): err is CloudError {
  return err instanceof CloudError || (
    typeof err === 'object' &&
    err !== null &&
    (err as any).name === 'CloudError' &&
    typeof (err as any).code === 'string' &&
    typeof (err as any).provider === 'string'
  );
}

export interface CloudRequestOptions {
  interactive?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface CloudSessionRestoreResult {
  profile: UserProfile | null;
  authStatus: CloudAuthStatus;
}

export interface CloudBatchDeleteResult {
  succeeded: string[];
  failed: Array<{ id: string; error: string }>;
}

export interface CloudBatchItemsResult {
  succeeded: CloudItem[];
  failed: Array<{ id: string; error: string }>;
}

export interface CloudProviderAdapter {
  readonly id: CloudProviderId;
  readonly displayName: string;
  readonly rootFolderLabel: string;

  getStoredClientId: () => string;
  setStoredClientId: (clientId: string) => void;
  restoreSession: () => Promise<CloudSessionRestoreResult>;
  login: () => Promise<UserProfile | null>;
  reconnect: () => Promise<UserProfile | null>;
  logout: () => Promise<void>;
  getAccessToken: (options?: { interactive?: boolean; forceRefresh?: boolean }) => Promise<string>;

  listItems: (folderId?: string, options?: CloudRequestOptions) => Promise<CloudItem[]>;
  downloadFile: (fileId: string, options?: CloudRequestOptions) => Promise<string>;
  getItemMetadata: (fileId: string, options?: CloudRequestOptions) => Promise<CloudItem>;
  saveFile: (
    fileId: string,
    content: string,
    eTag?: string | null,
    options?: CloudRequestOptions
  ) => Promise<CloudItem>;
  createFile: (
    folderId: string | undefined,
    desiredFileName: string,
    content: string,
    existingFolderNames?: string[],
    options?: CloudRequestOptions
  ) => Promise<CloudItem>;
  createFolder: (
    parentFolderId: string | undefined,
    folderName: string,
    options?: CloudRequestOptions
  ) => Promise<CloudItem>;
  renameFile: (
    fileId: string,
    desiredFileName: string,
    options?: CloudRequestOptions
  ) => Promise<CloudItem>;
  renameItem: (
    itemId: string,
    desiredName: string,
    isFolder?: boolean,
    options?: CloudRequestOptions
  ) => Promise<CloudItem>;
  deleteItem: (itemId: string, options?: CloudRequestOptions) => Promise<void>;
  deleteItemsBatch: (
    itemIds: string[],
    options?: CloudRequestOptions
  ) => Promise<CloudBatchDeleteResult>;
  moveItem: (
    itemId: string,
    targetFolderId: string | undefined,
    options?: CloudRequestOptions
  ) => Promise<CloudItem>;
  moveItemsBatch: (
    itemIds: string[],
    targetFolderId: string | undefined,
    options?: CloudRequestOptions
  ) => Promise<CloudBatchItemsResult>;
  copyFile: (
    sourceItemId: string,
    sourceItemName: string,
    targetFolderId: string | undefined,
    existingTargetNames?: string[],
    options?: CloudRequestOptions
  ) => Promise<CloudItem>;
  copyFilesBatch: (
    sourceItems: Array<{ id: string; name: string }>,
    targetFolderId: string | undefined,
    existingTargetNames?: string[],
    options?: CloudRequestOptions
  ) => Promise<CloudBatchItemsResult>;
  searchItems: (query: string, options?: CloudRequestOptions) => Promise<CloudItem[]>;
}
