import type { HashRequest } from '@/extension/popup/workers/phash.worker';

type Scope = { onmessage: (e: { data: HashRequest }) => Promise<void>; postMessage: unknown };

const load = async (pixel: (i: number) => number) => {
  const close = vi.fn();
  const context = {
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    getImageData: () => ({ data: Uint8ClampedArray.from({ length: 32 * 32 * 4 }, (_, i) => pixel(i >> 2)) }),
  };
  vi.stubGlobal('OffscreenCanvas', class { getContext() { return context; } });
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close })));
  const post = vi.fn();
  vi.stubGlobal('postMessage', post);
  vi.resetModules();
  await import('@/extension/popup/workers/phash.worker');
  const hash = (id: string) => (self as unknown as Scope).onmessage({ data: { type: 'HASH', id, bytes: new ArrayBuffer(4) } });
  return { hash, post, close };
};

describe('phash worker', () => {
  afterEach(() => { vi.unstubAllGlobals(); (self as unknown as { onmessage: null }).onmessage = null; });

  it('answers with the hash under the same id and frees the bitmap', async () => {
    const { hash, post, close } = await load((i) => (i % 32) * 8);
    await hash('a.jpg');
    expect(post).toHaveBeenCalledWith({ type: 'HASHED', id: 'a.jpg', pHash: expect.stringMatching(/^[0-9a-f]+$/) });
    expect(close).toHaveBeenCalled();
  });

  it('gives different pictures different hashes', async () => {
    const across = await load((i) => (i % 32) * 8);
    await across.hash('a');
    const down = await load((i) => (i >> 5) * 8);
    await down.hash('a');
    expect(across.post.mock.calls[0][0].pHash).not.toBe(down.post.mock.calls[0][0].pHash);
  });

  it('reports a file that is not an image', async () => {
    const { hash, post } = await load(() => 0);
    vi.mocked(createImageBitmap).mockRejectedValue(new Error('decode'));
    await hash('broken');
    expect(post).toHaveBeenCalledWith({ type: 'HASH_ERROR', id: 'broken' });
  });
});
