import { clearFolder, loadFolderMeta, loadFolderRecords, saveFolder } from '@mbd/storage/folder-index';
import * as store from '@mbd/storage/folder-index';
import { canRead, filesFromInput, rescanStoredFolder, scanFolder, walkFolder } from '@/extension/folder/scan';

type Tree = { [name: string]: string | Tree };
const dir = (name: string, tree: Tree, permission: () => Promise<string> = async () => 'granted') => ({
  kind: 'directory', name, queryPermission: permission, isSameEntry: async () => true,
  async *values(): AsyncGenerator<unknown> {
    for (const [n, v] of Object.entries(tree)) {
      yield typeof v === 'string' ? { kind: 'file', name: n, getFile: async () => new File([v], n, { lastModified: 1 }) } : dir(n, v);
    }
  },
}) as unknown as FileSystemDirectoryHandle;

const useHandle = (h: FileSystemDirectoryHandle) => vi.spyOn(store, 'loadFolderHandle').mockResolvedValue(h);

describe('folder scanning', () => {
  afterEach(async () => { vi.restoreAllMocks(); vi.useRealTimers(); await clearFolder(); });

  it('walks subfolders and builds relative paths', async () => {
    const paths: string[] = [];
    for await (const f of walkFolder(dir('Pics', { 'a.jpg': 'a', sub: { deep: { 'b.png': 'b' } } }))) paths.push(f.path);
    expect(paths).toEqual(['a.jpg', 'sub/deep/b.png']);
  });

  it('skips a subfolder that cannot be read, but fails when the folder itself cannot', async () => {
    const broken = dir('sub', {});
    (broken as unknown as { values: () => unknown }).values = () => { throw new Error('denied'); };
    const root = dir('Pics', { 'b.jpg': 'b' });
    const inner = root.values.bind(root);
    (root as unknown as { values: () => AsyncGenerator }).values = async function* () { yield broken; yield* inner() as AsyncIterable<unknown>; };
    const paths: string[] = [];
    for await (const f of walkFolder(root)) paths.push(f.path);
    expect(paths).toEqual(['b.jpg']);
    await expect(walkFolder(broken).next()).rejects.toThrow('denied');
  });

  it('does not restore a list the user cleared during a manual scan', async () => {
    await saveFolder({ name: 'Pics', count: 0, scannedAt: 1 }, []);
    const files = (async function* () { await clearFolder(); yield* []; })();
    expect(await scanFolder({ name: 'Pics', files })).toBe(false);
    expect(await loadFolderMeta()).toBeUndefined();
  });

  it('drops the folder name from file input paths', () => {
    const file = new File(['a'], 'a.jpg');
    Object.defineProperty(file, 'webkitRelativePath', { value: 'Pics/sub/a.jpg' });
    expect(filesFromInput([file]).map((f) => f.path)).toEqual(['sub/a.jpg']);
  });

  it('saves the scan, and an aborted scan leaves the old list alone', async () => {
    await scanFolder({ name: 'Pics', files: walkFolder(dir('Pics', { 'a.jpg': 'a' })) });
    const ctl = new AbortController();
    ctl.abort();
    await expect(scanFolder({ name: 'New', files: walkFolder(dir('New', { 'b.jpg': 'b' })), signal: ctl.signal })).rejects.toThrow();
    expect(await loadFolderMeta()).toMatchObject({ name: 'Pics', count: 1 });
    expect((await loadFolderRecords()).map((r) => r.path)).toEqual(['a.jpg']);
  });

  it('treats a permission query that never settles as no access', async () => {
    vi.useFakeTimers();
    const result = canRead(dir('Pics', {}, () => new Promise(() => {})));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await result).toBe(false);
  });

  describe('background rescan, in an offscreen document without chrome.storage', () => {
    const old = [{ path: 'a.jpg', size: 1, mtime: 1, hash: 'h' }];
    let storage: typeof chrome.storage;
    beforeEach(async () => {
      await saveFolder({ name: 'Pics', count: 1, scannedAt: 1 }, old);
      storage = chrome.storage;
      (chrome as { storage?: unknown }).storage = undefined;
    });
    afterEach(() => { (chrome as { storage: unknown }).storage = storage; });

    it('replaces the list and reports the count', async () => {
      useHandle(dir('Pics', { 'a.jpg': 'a', 'b.jpg': 'b' }));
      expect(await rescanStoredFolder()).toEqual({ status: 'scanned', count: 2 });
      expect(await loadFolderRecords()).toHaveLength(2);
    });

    it('reports lost access and keeps the list', async () => {
      useHandle(dir('Pics', {}, async () => 'prompt'));
      expect(await rescanStoredFolder()).toEqual({ status: 'denied' });
      expect(await loadFolderRecords()).toEqual(old);
    });

    it('does not overwrite the list of a folder replaced or forgotten meanwhile', async () => {
      useHandle(dir('Pics', { 'b.jpg': 'b' })).mockResolvedValueOnce(dir('Pics', { 'b.jpg': 'b' })).mockResolvedValueOnce(undefined);
      expect(await rescanStoredFolder()).toEqual({ status: 'gone' });
      const replaced = dir('Other', {});
      (replaced as unknown as { isSameEntry: unknown }).isSameEntry = async () => false;
      useHandle(dir('Pics', { 'b.jpg': 'b' })).mockResolvedValueOnce(dir('Pics', { 'b.jpg': 'b' })).mockResolvedValueOnce(replaced);
      expect(await rescanStoredFolder()).toEqual({ status: 'gone' });
      expect(await loadFolderRecords()).toEqual(old);
    });
  });
});
