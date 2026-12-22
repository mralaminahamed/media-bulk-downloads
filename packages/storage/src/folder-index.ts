import type { FolderRecord } from '@mbd/core/collection/folder-index';
import { idbDelete, idbGet, idbSet } from '@mbd/storage/idb';

/**
 * The folder the user chose for duplicate checking. The file list and the folder
 * handle live in IndexedDB only. A small summary lives in chrome.storage.local, so
 * the on-page bubble, which cannot open the extension's IndexedDB, can show it.
 * None of it is part of backup or sync.
 */
export const FOLDER_META_KEY = 'folderIndexMeta';
const RECORDS_KEY = 'folderIndexRecords';
const HANDLE_KEY = 'folderIndexHandle';

export interface FolderMeta {
  name: string;
  count: number;
  scannedAt: number;
  /** A handle is stored, so the folder can be rescanned without the user. */
  auto: boolean;
  /** The browser withdrew access; only a click can restore it. */
  needsReconnect?: boolean;
}

export async function loadFolderMeta(): Promise<FolderMeta | undefined> {
  return (await chrome.storage.local.get(FOLDER_META_KEY))[FOLDER_META_KEY] as FolderMeta | undefined ?? undefined;
}

export const loadFolderRecords = async (): Promise<FolderRecord[]> =>
  (await idbGet<FolderRecord[]>(RECORDS_KEY)) ?? [];

export const saveFolderRecords = (records: FolderRecord[]): Promise<void> => idbSet(RECORDS_KEY, records);

export const loadFolderHandle = (): Promise<FileSystemDirectoryHandle | undefined> => idbGet(HANDLE_KEY);

/** Replace the stored folder. The summary goes last: readers reload when it changes. */
export async function saveFolder(
  meta: Omit<FolderMeta, 'auto' | 'needsReconnect'>,
  records: FolderRecord[],
  handle?: FileSystemDirectoryHandle,
): Promise<void> {
  await saveFolderRecords(records);
  await (handle ? idbSet(HANDLE_KEY, handle) : idbDelete(HANDLE_KEY));
  await chrome.storage.local.set({ [FOLDER_META_KEY]: { ...meta, auto: handle !== undefined } });
}

export async function patchFolderMeta(patch: Partial<FolderMeta>): Promise<void> {
  const meta = await loadFolderMeta();
  if (meta) await chrome.storage.local.set({ [FOLDER_META_KEY]: { ...meta, ...patch } });
}

export async function clearFolder(): Promise<void> {
  await chrome.storage.local.set({ [FOLDER_META_KEY]: null });
  await idbDelete(HANDLE_KEY);
  await idbDelete(RECORDS_KEY);
}
