import { chromeDownloader, chromeRunMediaJob } from '@/extension/platform/chrome';

afterEach(() => { vi.restoreAllMocks(); });

describe('chromeDownloader', () => {
  it('cancel() forwards the id to chrome.downloads.cancel', () => {
    chromeDownloader.cancel(42);
    expect(chrome.downloads.cancel).toHaveBeenCalledWith(42, expect.any(Function));
  });

  it('download() resolves to the id, or undefined on lastError', async () => {
    (chrome.downloads.download as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (_req: unknown, cb: (id?: number) => void) => cb(7),
    );
    expect(await chromeDownloader.download({ url: 'https://x/y.jpg', filename: 'y.jpg' })).toBe(7);
  });

  it('download() resolves to undefined when the browser throws', async () => {
    vi.mocked(chrome.downloads.download).mockImplementation(() => { throw new Error('Access denied for URL data:'); });
    expect(await chromeDownloader.download({ url: 'data:,x', filename: 'x.txt' })).toBeUndefined();
  });
});

it('simultaneous first jobs all wait until the offscreen document has loaded', async () => {
  let loaded = false;
  let exists = false;
  vi.stubGlobal('chrome', {
    ...chrome,
    offscreen: {
      Reason: { BLOBS: 'BLOBS' },
      hasDocument: async () => exists,
      createDocument: async () => {
        exists = true;
        await new Promise((r) => setTimeout(r, 5));
        loaded = true;
      },
    },
    runtime: { ...chrome.runtime, sendMessage: async () => (loaded ? 'ff' : undefined) },
  });
  const jobs = [1, 2, 3].map(async (n) => {
    await new Promise((r) => setTimeout(r, n));
    return chromeRunMediaJob({ kind: 'hash', src: `https://cdn.test/${n}.jpg` });
  });
  expect(await Promise.all(jobs)).toEqual(['ff', 'ff', 'ff']);
  vi.unstubAllGlobals();
});
