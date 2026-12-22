import { buildFolderIndex, type ScanFile } from '@mbd/core/collection/folder-index';
import type { FolderRescanResult } from '@mbd/core/types';
import {
  loadFolderHandle, loadFolderMeta, loadFolderRecords, saveFolder, saveFolderRecords,
} from '@mbd/storage/folder-index';

/** Handle methods that TypeScript's DOM library does not declare. */
interface PermissionedHandle {
  queryPermission(d: { mode: 'read' }): Promise<string>;
  requestPermission(d: { mode: 'read' }): Promise<string>;
}

const PERMISSION_TIMEOUT_MS = 5_000;

export async function* walkFolder(dir: FileSystemDirectoryHandle, prefix = ''): AsyncGenerator<ScanFile> {
  for await (const entry of dir.values()) {
    const path = prefix + entry.name;
    if (entry.kind === 'file') {
      yield { path, file: () => (entry as FileSystemFileHandle).getFile() };
      continue;
    }
    try {
      yield* walkFolder(entry as FileSystemDirectoryHandle, `${path}/`);
    } catch {
      console.warn('[mbd] skipped a subfolder that could not be read.');
    }
  }
}

/** Files from an `<input webkitdirectory>`, whose paths start with the folder's own name. */
export const filesFromInput = (files: Iterable<File>): ScanFile[] =>
  Array.from(files, (f) => ({ path: f.webkitRelativePath.split('/').slice(1).join('/'), file: async () => f }));

/** Whether a stored handle is still readable. Chrome has been seen to leave this
 *  query pending for good, so no answer counts as no access. */
export async function canRead(dir: FileSystemDirectoryHandle): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const state = await Promise.race([
    (dir as unknown as PermissionedHandle).queryPermission({ mode: 'read' }),
    new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), PERMISSION_TIMEOUT_MS); }),
  ]).finally(() => clearTimeout(timer));
  return state === 'granted';
}

/** Ask for access again. Needs a user gesture. */
export const requestRead = async (dir: FileSystemDirectoryHandle): Promise<boolean> =>
  (await (dir as unknown as PermissionedHandle).requestPermission({ mode: 'read' })) === 'granted';

interface ScanOptions {
  name: string;
  files: AsyncIterable<ScanFile> | Iterable<ScanFile>;
  handle?: FileSystemDirectoryHandle;
  signal?: AbortSignal;
  onProgress?: (count: number) => void;
}

/** Scan a folder and replace the stored list. An aborted scan rejects and changes
 *  nothing. Resolves to `false` if the user cleared the stored folder meanwhile. */
export async function scanFolder({ name, files, handle, signal, onProgress }: ScanOptions): Promise<boolean> {
  const before = await loadFolderMeta();
  const previous = before?.name === name ? await loadFolderRecords() : [];
  const records = await buildFolderIndex(files, previous, { signal, onProgress });
  if (before && !(await loadFolderMeta())) return false;
  await saveFolder({ name, count: records.length, scannedAt: Date.now() }, records, handle);
  return true;
}

/** Rescan the stored folder without the user, keeping the old list if access is
 *  gone. Runs in the offscreen document, which has IndexedDB but no chrome.storage,
 *  so the caller updates the summary from the result. */
export async function rescanStoredFolder(): Promise<FolderRescanResult> {
  const handle = await loadFolderHandle();
  if (!handle) return { status: 'gone' };
  if (!(await canRead(handle))) return { status: 'denied' };
  const records = await buildFolderIndex(walkFolder(handle), await loadFolderRecords());
  const current = await loadFolderHandle();
  if (!current || !(await current.isSameEntry(handle))) return { status: 'gone' };
  await saveFolderRecords(records);
  return { status: 'scanned', count: records.length };
}
