import { sha256Hex } from '@mbd/core/collection/folder-index';
import { clearFolder, loadFolderMeta, saveFolder } from '@mbd/storage/folder-index';

const { ensureReady } = vi.hoisted(() => ({ ensureReady: vi.fn(async () => {}) }));
vi.mock('@/extension/platform', () => ({ platform: { captureHost: { kind: 'offscreen', ensureReady } } }));

const handle = { name: 'Pics' } as FileSystemDirectoryHandle;
const realFetch = globalThis.fetch;
const HOUR = 3_600_000;
const record = async (path: string, content: string) => {
  const data = new TextEncoder().encode(content);
  return { path, size: data.length, mtime: 1, hash: await sha256Hex(data) };
};
const send = () => chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;

describe('checkFolder', () => {
  let checkFolder: typeof import('@/extension/background/download/folder-check').checkFolder;
  let applyRescan: typeof import('@/extension/background/download/folder-check').applyRescan;
  beforeEach(async () => {
    vi.resetModules();
    ensureReady.mockClear();
    send().mockReset().mockResolvedValue(true);
    globalThis.fetch = vi.fn(async () => new Response('same'));
    ({ checkFolder, applyRescan } = await import('@/extension/background/download/folder-check'));
  });
  afterEach(async () => { vi.useRealTimers(); globalThis.fetch = realFetch; await clearFolder(); });

  it('makes no request without a folder', async () => {
    await clearFolder();
    expect(await checkFolder('u')).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('matches against a fresh list without rescanning, and picks up a replaced list', async () => {
    await saveFolder({ name: 'Pics', count: 1, scannedAt: Date.now() }, [await record('a.jpg', 'same')], handle);
    expect(await checkFolder('u')).toBe('a.jpg');
    await saveFolder({ name: 'Pics', count: 1, scannedAt: Date.now() + 1 }, [await record('b.jpg', 'other')], handle);
    expect(await checkFolder('u')).toBeUndefined();
    expect(send()).not.toHaveBeenCalled();
  });

  it('rescans a stale folder once for a whole batch', async () => {
    await saveFolder({ name: 'Pics', count: 1, scannedAt: Date.now() - HOUR }, [await record('a.jpg', 'same')], handle);
    expect(await Promise.all([checkFolder('u'), checkFolder('v')])).toEqual(['a.jpg', 'a.jpg']);
    await checkFolder('w');
    expect(send().mock.calls).toEqual([[{ type: 'FOLDER_RESCAN', scannedAt: expect.any(Number) }]]);
  });

  it('records a finished rescan, and flags withdrawn access', async () => {
    await saveFolder({ name: 'Pics', count: 0, scannedAt: 1 }, [], handle);
    await applyRescan({ type: 'FOLDER_RESCANNED', scannedAt: 1, result: { status: 'denied' } });
    expect(await loadFolderMeta()).toMatchObject({ count: 0, scannedAt: 1, needsReconnect: true });
    await applyRescan({ type: 'FOLDER_RESCANNED', scannedAt: 1, result: { status: 'scanned', count: 4 } });
    const meta = await loadFolderMeta();
    expect(meta).toMatchObject({ count: 4, needsReconnect: false });
    expect(meta!.scannedAt).toBeGreaterThan(1);
  });

  it('ignores a rescan of a folder that was replaced or forgotten meanwhile', async () => {
    await saveFolder({ name: 'New', count: 9, scannedAt: 2 }, [], handle);
    await applyRescan({ type: 'FOLDER_RESCANNED', scannedAt: 1, result: { status: 'scanned', count: 4 } });
    expect(await loadFolderMeta()).toMatchObject({ name: 'New', count: 9, scannedAt: 2 });
    await clearFolder();
    await applyRescan({ type: 'FOLDER_RESCANNED', scannedAt: 2, result: { status: 'scanned', count: 4 } });
    expect(await loadFolderMeta()).toBeUndefined();
  });

  it('recovers after one failed read of the list', async () => {
    await saveFolder({ name: 'Pics', count: 1, scannedAt: Date.now() }, [await record('a.jpg', 'same')], handle);
    const store = await import('@mbd/storage/folder-index');
    const read = vi.spyOn(store, 'loadFolderRecords').mockRejectedValueOnce(new Error('idb'));
    expect(await checkFolder('u')).toBeUndefined();
    read.mockRestore();
    expect(await checkFolder('u')).toBe('a.jpg');
  });

  it('does not try to rescan a folder chosen through the file input', async () => {
    await saveFolder({ name: 'Pics', count: 1, scannedAt: Date.now() - HOUR }, [await record('a.jpg', 'same')]);
    expect(await checkFolder('u')).toBe('a.jpg');
    expect(send()).not.toHaveBeenCalled();
  });

  it('uses the old list when the rescan hangs past 10 seconds, waiting once per batch', async () => {
    await saveFolder({ name: 'Pics', count: 1, scannedAt: Date.now() - HOUR }, [await record('a.jpg', 'same')], handle);
    send().mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const first = checkFolder('u');
    await vi.waitFor(() => expect(send()).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await first).toBe('a.jpg');
    // The clock is frozen here, so a second wait would hang the test.
    expect(await checkFolder('v')).toBe('a.jpg');
    vi.useRealTimers();
    expect(send()).toHaveBeenCalledTimes(1);
  });

  it('uses the old list when the rescan fails', async () => {
    await saveFolder({ name: 'Pics', count: 1, scannedAt: Date.now() - HOUR }, [await record('a.jpg', 'same')], handle);
    ensureReady.mockRejectedValueOnce(new Error('no document'));
    expect(await checkFolder('u')).toBe('a.jpg');
  });
});
