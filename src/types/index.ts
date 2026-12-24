export type HighlightColor = 'yellow' | 'blue' | 'red' | 'pink' | 'green' | 'purple' | 'orange' | 'gray';

export interface HighlightColorOption {
  id: HighlightColor;
  name: string;
  bgClass: string;
  borderClass: string;
  hex: string;
}

export type FontFamily = 'sans' | 'serif';
export type TextWidth = 'narrow' | 'normal' | 'wide' | 'full'; // 65ch, 80ch, 100ch, 100%
export type ReadingSpeedMode = 'adaptive' | 'fixed';

export interface UserPreferences {
  theme: 'light' | 'dark';
  fontSize: number; // 14 to 24 px
  fontFamily: FontFamily;
  textWidth: TextWidth;
  autoSync?: boolean;
  readingSpeedMode?: ReadingSpeedMode;
  fixedReadingWpm?: number;
  enabledCloudProviders?: Partial<Record<CloudProviderId, boolean>>;
}

export type SyncStatus = 'idle' | 'saving' | 'saved' | 'offline-pending' | 'auth-expired' | 'error';

export type CloudProviderId = 'onedrive' | 'googledrive';
export type CloudAuthStatus = 'disconnected' | 'connected' | 'expired';

export type SaveResultStatus = 'ok' | 'conflict' | 'offline' | 'auth' | 'error' | 'cancelled';

export interface SaveResult {
  status: SaveResultStatus;
  message?: string;
  sourceRevision?: number;
}

export interface DocumentState {
  title: string;
  content: string;
  oneDriveItemId: string | null;
  cloudProvider?: CloudProviderId | null;
  cloudItemId?: string | null;
  lastSavedAt: string | null;
  isDirty: boolean;
  revision: number;
  draftRevision: number;
  sourceRevision: number;
  docId?: string;
  storedInDb?: boolean;
  cloudLastModified?: string | null;
  cloudETag?: string | null;
  localLastModified?: number | null;
  lastModifiedAt?: number | null;
  fileHandle?: any;
}

export interface TabGroup {
  id: string;
  title: string;
  color: HighlightColor;
  collapsed?: boolean;
}

export interface TabItem {
  id: string; // Identificador único da aba (UUID)
  title: string;
  isDirty: boolean;
  docId: string;
  oneDriveItemId?: string | null;
  cloudProvider?: CloudProviderId | null;
  cloudItemId?: string | null;
  fileHandle?: any | null;
  groupId?: string | null;
  kind?: 'doc' | 'home'; // undefined = 'doc'. 'home' = aba Início (sem documento)
  snapshot?: DocumentState; // Snapshot completo do documento quando a aba está inativa
}

export interface OpenTabsSession {
  activeTabId: string | null;
  tabs: Array<{
    id: string;
    title: string;
    docId: string;
    oneDriveItemId: string | null;
    cloudProvider?: CloudProviderId | null;
    cloudItemId?: string | null;
    isDirty: boolean;
    groupId?: string | null;
    kind?: 'doc' | 'home';
  }>;
  groups?: TabGroup[];
}

export interface CloudItem {
  id: string;
  name: string;
  provider?: CloudProviderId;
  size?: number;
  folder?: { childCount?: number };
  file?: { mimeType: string };
  lastModifiedDateTime: string;
  eTag?: string;
  parentReference?: { id?: string; path?: string };
}

export type OneDriveItem = CloudItem;

export interface UserProfile {
  name: string;
  email: string;
  avatarUrl?: string;
}

export type DocumentSourceType = 'onedrive' | 'googledrive' | 'local_file' | 'draft';

export type VersionSnapshotReason = 'open' | 'sync' | 'edit' | 'conflict';

export interface DocumentVersionSnapshot {
  versionId: string;
  timestamp: number;
  title: string;
  content: string;
  charCount: number;
  reason: VersionSnapshotReason;
}

export interface RecentDocumentItem {
  id: string;
  title: string;
  content: string;
  sourceType?: DocumentSourceType;
  oneDriveItemId: string | null;
  cloudProvider?: CloudProviderId | null;
  cloudItemId?: string | null;
  lastSavedAt: string | null;
  lastOpenedAt: number;
  lastModifiedAt?: number;
  isOneDrive: boolean;
  cloudLastModified?: string | null;
  cloudETag?: string | null;
  localLastModified?: number | null;
  fileHandle?: any;
  revision?: number;
  draftRevision?: number;
  sourceRevision?: number;
  versionCount?: number;
}
