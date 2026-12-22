import {
  buildFolderIndex, createFolderMatcher, findInFolder, sha256Hex, FOLDER_CHECK_MAX_BYTES,
  type FolderRecord, type ScanFile,
} from '@mbd/core/collection/folder-index';
import { isImagePath } from '@mbd/core/collection/media-formats';

const bytes = (s: string) => new TextEncoder().encode(s);
const scanFile = (path: string, content: string, lastModified = 1): ScanFile => ({
  path,
  file: async () => new File([content], path.split('/').pop()!, { lastModified }),
});
const record = async (path: string, content: string, mtime = 1): Promise<FolderRecord> => ({
  path, size: bytes(content).length, mtime, hash: await sha256Hex(bytes(content)),
});
const respond = (body: string, headers: Record<string, string> = {}, status = 200) =>
  vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(body, { status, headers }));

describe('sha256Hex / isImagePath', () => {
  it('hashes to lowercase hex', async () => {
    expect(await sha256Hex(bytes('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('recognises image extensions in any case and rejects everything else', () => {
    expect(['a.jpg', 'x/B.PNG', 'c.jfif', 'd.svgz'].every(isImagePath)).toBe(true);
    expect(['a.mp4', 'jpg', 'a.jpg.txt', '.png/readme'].some(isImagePath)).toBe(false);
  });
});

describe('buildFolderIndex', () => {
  it('records path, size, mtime and hash for images only', async () => {
    const out = await buildFolderIndex([scanFile('sub/a.jpg', 'one', 7), scanFile('notes.txt', 'x')], []);
    expect(out).toEqual([await record('sub/a.jpg', 'one', 7)]);
  });

  it('reuses the stored hash while size and mtime match, and rehashes when either changes', async () => {
    const previous = [
      { path: 'a.jpg', size: 3, mtime: 1, hash: 'kept' },
      { path: 'b.jpg', size: 3, mtime: 1, hash: 'stale' },
    ];
    const out = await buildFolderIndex([scanFile('a.jpg', 'one', 1), scanFile('b.jpg', 'two', 2)], previous);
    expect(out[0].hash).toBe('kept');
    expect(out[1]).toEqual(await record('b.jpg', 'two', 2));
  });

  it('drops files that are gone, empty, too large or unreadable', async () => {
    const huge = { path: 'huge.png', file: async () => ({ size: FOLDER_CHECK_MAX_BYTES + 1, lastModified: 1 }) as File };
    const broken = { path: 'broken.png', file: async () => { throw new Error('locked'); } };
    const out = await buildFolderIndex(
      [scanFile('empty.png', ''), huge, broken, scanFile('ok.png', 'ok')],
      [await record('gone.png', 'gone')],
    );
    expect(out.map((r) => r.path)).toEqual(['ok.png']);
  });

  it('reports progress and rejects once aborted', async () => {
    const ctl = new AbortController();
    const seen: number[] = [];
    const run = buildFolderIndex([scanFile('a.png', 'a'), scanFile('b.png', 'b')], [], {
      signal: ctl.signal,
      onProgress: (n) => { seen.push(n); ctl.abort(); },
    });
    await expect(run).rejects.toThrow();
    expect(seen).toEqual([1]);
  });
});

describe('findInFolder', () => {
  const matcher = async () => createFolderMatcher([await record('old/name.jpg', 'same')]);

  it('returns the matching path for identical bytes', async () => {
    const fetch = respond('same', { 'content-length': '4' });
    expect(await findInFolder('https://x.test/other.jpg', await matcher(), { fetch })).toBe('old/name.jpg');
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: 'error', credentials: 'include' });
  });

  it('does not match same-sized different bytes', async () => {
    expect(await findInFolder('u', await matcher(), { fetch: respond('diff') })).toBeUndefined();
  });

  it('aborts without reading the body when the reported size matches nothing', async () => {
    let signal: AbortSignal | undefined;
    const read = vi.fn();
    const fetch = async (_u: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return { ok: true, headers: new Headers({ 'content-length': '999' }), get body() { return read(); } } as unknown as Response;
    };
    expect(await findInFolder('u', await matcher(), { fetch })).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(signal?.aborted).toBe(true);
  });

  it('ignores the reported size of a compressed response', async () => {
    const fetch = respond('same', { 'content-length': '999', 'content-encoding': 'gzip' });
    expect(await findInFolder('u', await matcher(), { fetch })).toBe('old/name.jpg');
  });

  it('answers "not found" for an error status, a rejected request and a timeout', async () => {
    const m = await matcher();
    expect(await findInFolder('u', m, { fetch: respond('same', {}, 403) })).toBeUndefined();
    expect(await findInFolder('u', m, { fetch: async () => { throw new TypeError('blocked'); } })).toBeUndefined();
    const hang = (_u: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    expect(await findInFolder('u', m, { fetch: hang, timeoutMs: 5 })).toBeUndefined();
  });

  it('stops reading a response over the size limit', async () => {
    const chunk = new Uint8Array(20 * 1024 * 1024);
    let sent = 0;
    const body = new ReadableStream({ pull(c) { sent++; c.enqueue(chunk); } });
    expect(await findInFolder('u', await matcher(), { fetch: async () => new Response(body) })).toBeUndefined();
    expect(sent).toBeLessThan(6);
  });

  it('makes no request when the list is empty', async () => {
    const fetch = respond('same');
    expect(await findInFolder('u', createFolderMatcher([]), { fetch })).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });
});
