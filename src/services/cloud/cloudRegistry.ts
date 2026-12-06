import { CloudProviderId } from '../../types';
import { CloudProviderAdapter, CloudRequestOptions } from './cloudTypes';
import {
  getStoredClientId as getAzureClientId,
  setStoredClientId as setAzureClientId,
  restoreOneDriveSession,
  loginWithOneDrive,
  reconnectOneDrive,
  logoutOneDrive,
  getAccessToken as getOneDriveToken,
} from '../msalService';
import {
  listOneDriveItems,
  downloadOneDriveFile,
  getOneDriveItemMetadata,
  saveOneDriveFile,
  createOneDriveFile,
  createOneDriveFolder,
  renameOneDriveFile,
  renameOneDriveItem,
  deleteOneDriveItem,
  deleteOneDriveItemsBatch,
  moveOneDriveItem,
  moveOneDriveItemsBatch,
  copyOneDriveFile,
  copyOneDriveFilesBatch,
  searchOneDriveItems,
} from '../oneDriveService';
import {
  getStoredGoogleClientId,
  setStoredGoogleClientId,
  restoreGoogleSession,
  loginWithGoogleDrive,
  reconnectGoogleDrive,
  logoutGoogleDrive,
  getGoogleAccessToken,
} from './googleAuthService';
import {
  listGoogleDriveItems,
  downloadGoogleDriveFile,
  getGoogleDriveItemMetadata,
  saveGoogleDriveFile,
  createGoogleDriveFile,
  createGoogleDriveFolder,
  renameGoogleDriveFile,
  renameGoogleDriveItem,
  deleteGoogleDriveItem,
  deleteGoogleDriveItemsBatch,
  moveGoogleDriveItem,
  moveGoogleDriveItemsBatch,
  copyGoogleDriveFile,
  copyGoogleDriveFilesBatch,
  searchGoogleDriveItems,
} from './googleDriveService';

function hasCustomRequestOptions(options?: CloudRequestOptions): boolean {
  return Boolean(
    options &&
      (options.interactive === false || options.signal !== undefined || options.timeoutMs !== undefined)
  );
}

export const oneDriveProvider: CloudProviderAdapter = {
  id: 'onedrive',
  displayName: 'OneDrive',
  rootFolderLabel: 'Raiz',

  getStoredClientId: () => getAzureClientId(),
  setStoredClientId: (clientId) => setAzureClientId(clientId),
  restoreSession: () => restoreOneDriveSession(),
  login: () => loginWithOneDrive(),
  reconnect: () => reconnectOneDrive(),
  logout: () => logoutOneDrive(),
  getAccessToken: (opts) => getOneDriveToken(opts),

  listItems: (folderId, options) =>
    hasCustomRequestOptions(options)
      ? listOneDriveItems(folderId, options)
      : listOneDriveItems(folderId),
  downloadFile: (fileId, options) =>
    hasCustomRequestOptions(options)
      ? downloadOneDriveFile(fileId, options)
      : downloadOneDriveFile(fileId),
  getItemMetadata: (fileId, options) =>
    hasCustomRequestOptions(options)
      ? getOneDriveItemMetadata(fileId, options)
      : getOneDriveItemMetadata(fileId),
  saveFile: (fileId, content, eTag, options) =>
    hasCustomRequestOptions(options)
      ? saveOneDriveFile(fileId, content, eTag, options)
      : saveOneDriveFile(fileId, content, eTag),
  createFile: (folderId, desiredFileName, content, existingFolderNames, options) =>
    hasCustomRequestOptions(options)
      ? createOneDriveFile(folderId, desiredFileName, content, existingFolderNames, options)
      : createOneDriveFile(folderId, desiredFileName, content, existingFolderNames),
  createFolder: (parentFolderId, folderName, options) =>
    hasCustomRequestOptions(options)
      ? createOneDriveFolder(parentFolderId, folderName, options)
      : createOneDriveFolder(parentFolderId, folderName),
  renameFile: (fileId, desiredFileName, options) =>
    hasCustomRequestOptions(options)
      ? renameOneDriveFile(fileId, desiredFileName, options)
      : renameOneDriveFile(fileId, desiredFileName),
  renameItem: (itemId, desiredName, isFolder, options) =>
    hasCustomRequestOptions(options)
      ? renameOneDriveItem(itemId, desiredName, isFolder, options)
      : renameOneDriveItem(itemId, desiredName, isFolder),
  deleteItem: (itemId, options) =>
    hasCustomRequestOptions(options)
      ? deleteOneDriveItem(itemId, options)
      : deleteOneDriveItem(itemId),
  deleteItemsBatch: (itemIds, options) =>
    hasCustomRequestOptions(options)
      ? deleteOneDriveItemsBatch(itemIds, options)
      : deleteOneDriveItemsBatch(itemIds),
  moveItem: (itemId, targetFolderId, options) =>
    hasCustomRequestOptions(options)
      ? moveOneDriveItem(itemId, targetFolderId, options)
      : moveOneDriveItem(itemId, targetFolderId),
  moveItemsBatch: (itemIds, targetFolderId, options) =>
    hasCustomRequestOptions(options)
      ? moveOneDriveItemsBatch(itemIds, targetFolderId, options)
      : moveOneDriveItemsBatch(itemIds, targetFolderId),
  copyFile: (sourceItemId, sourceItemName, targetFolderId, existingTargetNames, options) =>
    hasCustomRequestOptions(options)
      ? copyOneDriveFile(sourceItemId, sourceItemName, targetFolderId, existingTargetNames, options)
      : copyOneDriveFile(sourceItemId, sourceItemName, targetFolderId, existingTargetNames),
  copyFilesBatch: (sourceItems, targetFolderId, existingTargetNames, options) =>
    hasCustomRequestOptions(options)
      ? copyOneDriveFilesBatch(sourceItems, targetFolderId, existingTargetNames, options)
      : copyOneDriveFilesBatch(sourceItems, targetFolderId, existingTargetNames),
  searchItems: (query, options) =>
    hasCustomRequestOptions(options)
      ? searchOneDriveItems(query, options)
      : searchOneDriveItems(query),
};

export const googleDriveProvider: CloudProviderAdapter = {
  id: 'googledrive',
  displayName: 'Google Drive',
  rootFolderLabel: 'Meu Drive',

  getStoredClientId: () => getStoredGoogleClientId(),
  setStoredClientId: (clientId) => setStoredGoogleClientId(clientId),
  restoreSession: () => restoreGoogleSession(),
  login: () => loginWithGoogleDrive(),
  reconnect: () => reconnectGoogleDrive(),
  logout: () => logoutGoogleDrive(),
  getAccessToken: (opts) => getGoogleAccessToken(opts),

  listItems: listGoogleDriveItems,
  downloadFile: downloadGoogleDriveFile,
  getItemMetadata: getGoogleDriveItemMetadata,
  saveFile: saveGoogleDriveFile,
  createFile: createGoogleDriveFile,
  createFolder: createGoogleDriveFolder,
  renameFile: renameGoogleDriveFile,
  renameItem: renameGoogleDriveItem,
  deleteItem: deleteGoogleDriveItem,
  deleteItemsBatch: deleteGoogleDriveItemsBatch,
  moveItem: moveGoogleDriveItem,
  moveItemsBatch: moveGoogleDriveItemsBatch,
  copyFile: copyGoogleDriveFile,
  copyFilesBatch: copyGoogleDriveFilesBatch,
  searchItems: searchGoogleDriveItems,
};

export const CLOUD_PROVIDERS: CloudProviderId[] = ['googledrive', 'onedrive'];

export function getCloudProvider(id: CloudProviderId): CloudProviderAdapter {
  return id === 'googledrive' ? googleDriveProvider : oneDriveProvider;
}
