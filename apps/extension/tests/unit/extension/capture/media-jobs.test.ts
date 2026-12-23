import { unzipSync } from 'fflate';
import type { ImageInfo } from '@mbd/core/types';
import { DEFAULT_SETTINGS } from '@mbd/storage/settings';
import { runMediaJob } from '@/extension/capture/media-jobs';

const image = (src: string): ImageInfo => ({ src, alt: '', width: 1, height: 1, type: 'jpeg', fileSize: 0, isBase64: false, kind: 'image' });
const jpeg = () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
const published: Blob[] = [];
let pixel: (i: number) => number;

beforeEach(() => {
  published.length = 0;
  pixel = (i) => (i % 32) * 8;
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { published.push(b as Blob); return 'blob:ext/1'; });
  vi.stubGlobal('fetch', vi.fn(async () => jpeg()));
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4, height: 2, close: vi.fn() })));
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return {
        drawImage: vi.fn(), fillRect: vi.fn(),
        getImageData: () => ({ data: Uint8ClampedArray.from({ length: 32 * 32 * 4 }, (_, i) => pixel(i >> 2)) }),
      };
    }
    convertToBlob = async ({ type }: { type: string }) => ({ type, arrayBuffer: async () => new Uint8Array([7, 7]).buffer });
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

const zip = (images: ImageInfo[], onProgress = vi.fn()) =>
  runMediaJob({ kind: 'zip', runId: 'r', images, settings: DEFAULT_SETTINGS }, onProgress);

describe('zip', () => {
  it('publishes the archive, reports what failed, and sends cookies like a normal download', async () => {
    vi.mocked(fetch).mockImplementation(async (url) => (String(url).includes('gone') ? new Response('', { status: 404 }) : jpeg()));
    const onProgress = vi.fn();
    const result = await zip([image('https://cdn.test/a.jpg'), image('https://cdn.test/gone.jpg')], onProgress);
    expect(result).toEqual({ blobUrl: 'blob:ext/1', failed: [image('https://cdn.test/gone.jpg')] });
    expect(Object.keys(unzipSync(new Uint8Array(await published[0].arrayBuffer())))).toEqual(['a.jpg']);
    expect(onProgress).toHaveBeenLastCalledWith(2, 2);
    expect(fetch).toHaveBeenCalledWith('https://cdn.test/a.jpg', expect.objectContaining({ credentials: 'include', redirect: 'error' }));
  });

  it('gives up on a server that stops sending, instead of never finishing', async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockResolvedValue(new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([1])) })));
    const result = zip([image('https://slow.test/a.jpg')]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await result).toEqual({ blobUrl: undefined, failed: [image('https://slow.test/a.jpg')] });
  });

  it('gives up on a server that never answers', async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation((_url, init) => new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
    }));
    const result = zip([image('https://slow.test/a.jpg')]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect((await result)?.failed).toHaveLength(1);
  });
});

describe('convert', () => {
  const convert = (src: string) => runMediaJob({ kind: 'convert', src, target: 'png', preserveMetadata: false }, vi.fn());

  it('publishes the converted image', async () => {
    expect(await convert('https://cdn.test/a.jpg')).toEqual({ blobUrl: 'blob:ext/1', ext: 'png' });
    expect(published[0].type).toBe('image/png');
  });

  it('is null for an unreadable image, an internal address, or a redirect to one', async () => {
    vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error('decode'));
    expect(await convert('https://cdn.test/broken.jpg')).toBeNull();
    vi.mocked(fetch).mockClear();
    expect(await convert('http://169.254.169.254/latest')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    vi.mocked(fetch).mockResolvedValue(Object.defineProperty(jpeg(), 'url', { value: 'http://192.168.0.1/cam.jpg' }));
    expect(await convert('https://cdn.test/redirects.jpg')).toBeNull();
  });
});

describe('hash', () => {
  const hash = () => runMediaJob({ kind: 'hash', src: 'https://cdn.test/a.jpg' }, vi.fn());

  it('gives different pictures different hashes', async () => {
    const across = await hash();
    pixel = (i) => (i >> 5) * 8;
    const down = await hash();
    expect(across).toMatch(/^[0-9a-f]{16}$/);
    expect(down).not.toBe(across);
  });

  it('is null for a file that is not an image', async () => {
    vi.mocked(createImageBitmap).mockRejectedValue(new Error('decode'));
    expect(await hash()).toBeNull();
  });
});
