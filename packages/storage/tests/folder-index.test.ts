import {
  FOLDER_META_KEY, clearFolder, loadFolderHandle, loadFolderMeta, loadFolderRecords, patchFolderMeta, saveFolder,
} from '@mbd/storage/folder-index';

const meta = { name: 'Pics', count: 1, scannedAt: 5 };
const records = [{ path: 'a.jpg', size: 1, mtime: 1, hash: 'h' }];

describe('folder index store', () => {
  beforeEach(() => clearFolder());

  it('round-trips the summary, list and handle, keeping only the summary in chrome.storage', async () => {
    const handle = { kind: 'directory', name: 'Pics' } as FileSystemDirectoryHandle;
    await saveFolder(meta, records, handle);
    expect(await loadFolderMeta()).toEqual({ ...meta, auto: true });
    expect(await loadFolderRecords()).toEqual(records);
    expect(await loadFolderHandle()).toEqual(handle);
    expect(JSON.stringify(await chrome.storage.local.get(null))).not.toContain('a.jpg');
  });

  it('forgets an earlier handle when saved without one', async () => {
    await saveFolder(meta, records, { name: 'x' } as FileSystemDirectoryHandle);
    await saveFolder(meta, records);
    expect(await loadFolderHandle()).toBeUndefined();
    expect((await loadFolderMeta())?.auto).toBe(false);
  });

  it('clears everything, and a late patch cannot bring the folder back', async () => {
    await saveFolder(meta, records);
    await clearFolder();
    await patchFolderMeta({ needsReconnect: true });
    expect(await loadFolderMeta()).toBeUndefined();
    expect(await loadFolderRecords()).toEqual([]);
    expect((await chrome.storage.local.get(FOLDER_META_KEY))[FOLDER_META_KEY] ?? null).toBeNull();
  });
});
