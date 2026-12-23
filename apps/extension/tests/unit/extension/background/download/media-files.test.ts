import type { DownloadResponse, ImageInfo } from '@mbd/core/types';
import { DEFAULT_SETTINGS } from '@mbd/storage/settings';

vi.mock('@/extension/background/download/enqueue-media', () => ({ enqueueMedia: vi.fn() }));
vi.mock('@/extension/background/download/download-queue', { spy: true });
vi.mock('@/extension/background/download/sidecar-writer', () => ({ scheduleSidecar: vi.fn() }));
vi.mock('@mbd/storage/history', { spy: true });

import { recordDownloads } from '@mbd/storage/history';
import { isQueueUnsaved } from '@/extension/background/download/download-queue';
import { resolveSettingsGate } from '@/extension/background/state';
import { enqueueMedia } from '@/extension/background/download/enqueue-media';
import { messageRouter } from '@/extension/background/message-router';
import { platform } from '@/extension/platform';

const image = (src: string, over: Partial<ImageInfo> = {}): ImageInfo =>
  ({ src, alt: 'a cat', width: 800, height: 600, type: 'webp', fileSize: 9, isBase64: false, kind: 'image', ...over });
const page = { url: 'https://site.test/p', title: 'P' };
const queued = () => vi.mocked(enqueueMedia).mock.calls.map(([images]) => images.map((i) => i.src));

const send = (type: 'DOWNLOAD_ZIP' | 'DOWNLOAD_CONVERTED', images: ImageInfo[], tabId?: number) =>
  new Promise<DownloadResponse>((respond) => {
    const message = { type, runId: 'r1', images, target: 'png', settings: DEFAULT_SETTINGS, sourcePage: page };
    (messageRouter[type] as (m: unknown, s: unknown, r: unknown) => true)(message, tabId ? { tab: { id: tabId } } : {}, respond);
  });

let runJob: ReturnType<typeof vi.spyOn>;
let download: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resolveSettingsGate();
  vi.mocked(enqueueMedia).mockReset().mockImplementation(async (images) => ({ queued: images.length, skipped: 0 }));
  vi.mocked(recordDownloads).mockReset().mockResolvedValue(undefined as never);
  vi.mocked(isQueueUnsaved).mockReturnValue(false);
  vi.mocked(chrome.tabs.sendMessage).mockReset().mockResolvedValue(undefined as never);
  runJob = vi.spyOn(platform, 'runMediaJob');
  download = vi.spyOn(platform.downloader, 'download').mockResolvedValue(5);
});
afterEach(() => { runJob.mockRestore(); download.mockRestore(); });

describe('DOWNLOAD_ZIP', () => {
  it('saves the archive from a blob URL and queues what could not be added', async () => {
    runJob.mockResolvedValue({ blobUrl: 'blob:ext/zip', failed: [image('https://c/b.webp')] });
    const { message } = await send('DOWNLOAD_ZIP', [image('https://c/a.webp'), image('https://c/b.webp')]);
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ url: 'blob:ext/zip', filename: expect.stringMatching(/^site\.test-media-.*\.zip$/) }));
    expect(queued()).toEqual([['https://c/b.webp']]);
    expect(message).toMatch(/^Saved site\.test-media-.*\.zip\. 1 file couldn’t be added\. Queued 1 download\.$/);
  });

  it.each([
    ['nothing could be fetched', () => Promise.resolve({ failed: [] })],
    ['the builder failed', () => Promise.resolve(null)],
    ['the builder is gone', () => Promise.reject(new Error('no receiver'))],
  ])('downloads every file by itself when %s', async (_name, result) => {
    runJob.mockImplementation(result);
    const { message } = await send('DOWNLOAD_ZIP', [image('https://c/a.webp'), image('https://c/b.webp')]);
    expect(download).not.toHaveBeenCalled();
    expect(queued()).toEqual([['https://c/a.webp', 'https://c/b.webp']]);
    expect(message).toBe('Couldn’t build the ZIP, so the files download one by one. Queued 2 downloads.');
  });

  it('reports a file the browser would not save', async () => {
    runJob.mockResolvedValue({ blobUrl: 'blob:ext/zip', failed: [] });
    download.mockResolvedValue(undefined);
    expect(await send('DOWNLOAD_ZIP', [image('https://c/a.webp')])).toMatchObject({ status: 'error', message: expect.stringMatching(/^Couldn’t save/) });
  });
});

describe('DOWNLOAD_CONVERTED', () => {
  it('saves converted images, records the original address, and relays progress to the bubble', async () => {
    runJob.mockResolvedValue({ blobUrl: 'blob:ext/1', ext: 'png' });
    const { message } = await send('DOWNLOAD_CONVERTED', [image('https://c/a.webp')], 7);
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ url: 'blob:ext/1', filename: 'a.png' }));
    expect(recordDownloads).toHaveBeenCalledWith([expect.objectContaining({ src: 'https://c/a.webp', filename: 'a.png', downloadId: 5, sourcePageUrl: page.url })]);
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(7, { type: 'CAPTURE_PROGRESS', runId: 'r1', done: 1, total: 1 });
    expect(message).toBe('Converted 1 image to PNG.');
  });

  it('accounts for every image: converted, unconvertible, failed and blocked', async () => {
    runJob.mockImplementation(async (job: { src: string }) => (job.src.includes('bad') ? null : { blobUrl: 'blob:ext/1', ext: 'png' }));
    const { message } = await send('DOWNLOAD_CONVERTED', [
      image('https://c/a.webp'), image('https://c/bad.webp'), image('https://c/icon.svg', { type: 'svg' }), image('http://169.254.169.254/x.webp'),
    ]);
    expect(runJob).toHaveBeenCalledTimes(2);
    expect(queued()).toEqual([['https://c/icon.svg'], ['https://c/bad.webp']]);
    expect(message).toBe('Converted 1 image to PNG. 1 couldn’t convert — saving the original instead. Queued 1 download. 1 blocked. Other files: Queued 1 download.');
  });

  it('only queues when nothing can be converted', async () => {
    expect((await send('DOWNLOAD_CONVERTED', [image('https://c/v.mp4', { kind: 'video', type: 'mp4' })])).message).toBe('Queued 1 download.');
    expect(runJob).not.toHaveBeenCalled();
  });
});

it('DOWNLOAD_IMAGES says to keep the browser open when the queue could not be stored', async () => {
  vi.mocked(isQueueUnsaved).mockReturnValue(true);
  const respond = vi.fn();
  messageRouter.DOWNLOAD_IMAGES!({ type: 'DOWNLOAD_IMAGES', images: [image('https://c/a.webp')], explicit: true }, {}, respond);
  await vi.waitFor(() => expect(respond).toHaveBeenCalledWith({
    status: 'success', message: 'Queued 1 download. Browser storage is full, so keep the browser open until they finish.',
  }));
});

it('HASH_IMAGE answers with the hash, or null when the host is gone', async () => {
  const ask = () => new Promise((respond) => { messageRouter.HASH_IMAGE!({ type: 'HASH_IMAGE', src: 'https://c/a.webp' }, {}, respond); });
  runJob.mockResolvedValue('ff00ff00ff00ff00');
  expect(await ask()).toBe('ff00ff00ff00ff00');
  runJob.mockRejectedValue(new Error('gone'));
  expect(await ask()).toBeNull();
});
