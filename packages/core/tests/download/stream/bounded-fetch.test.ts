import { describe, it, expect } from 'vitest';
import { readBounded, readBoundedText, StreamStalledError, StreamTooLargeError } from '@mbd/core/download/stream/bounded-fetch';

/** A Response whose body streams the given chunks; tracks how many were pulled. */
function streamRes(chunks: Uint8Array[]): { res: Response; pulled: () => number } {
  let i = 0;
  const res = {
    body: {
      getReader() {
        return {
          read: async () =>
            i < chunks.length ? { done: false, value: chunks[i++] } : { done: true, value: undefined },
          cancel: async () => {},
          releaseLock: () => {},
        };
      },
    },
  } as unknown as Response;
  return { res, pulled: () => i };
}

/** A Response with no readable body — exercises the arrayBuffer fallback. */
const bufferRes = (bytes: Uint8Array): Response =>
  ({ body: null, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } as unknown as Response);

describe('readBounded', () => {
  it('concatenates streamed chunks that stay under the cap', async () => {
    const { res } = streamRes([new Uint8Array([1, 2]), new Uint8Array([3])]);
    expect(Array.from(await readBounded(res, 10))).toEqual([1, 2, 3]);
  });

  it('aborts mid-stream once the running total exceeds the cap (never reads past it)', async () => {
    const { res, pulled } = streamRes([new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)]);
    await expect(readBounded(res, 6)).rejects.toBeInstanceOf(StreamTooLargeError);
    expect(pulled()).toBe(2);
  });

  it('rejects and cancels the body when it stops sending data', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => c.enqueue(new Uint8Array([1])),
      cancel: () => { cancelled = true; },
    });
    await expect(readBounded(new Response(body), 10, 20)).rejects.toBeInstanceOf(StreamStalledError);
    expect(cancelled).toBe(true);
  });

  it('allows a slow body as long as data keeps arriving', async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 40));
        if (sent++ < 4) c.enqueue(new Uint8Array([sent]));
        else c.close();
      },
    });
    expect(Array.from(await readBounded(new Response(body), 10, 120))).toEqual([1, 2, 3, 4]);
  });

  it('falls back to arrayBuffer when there is no readable body, still size-checked', async () => {
    expect(Array.from(await readBounded(bufferRes(new Uint8Array([9, 9])), 10))).toEqual([9, 9]);
    await expect(readBounded(bufferRes(new Uint8Array(20)), 10)).rejects.toBeInstanceOf(StreamTooLargeError);
  });
});

describe('readBoundedText', () => {
  it('decodes bounded bytes to text', async () => {
    expect(await readBoundedText(bufferRes(new TextEncoder().encode('#EXTM3U')), 100)).toBe('#EXTM3U');
  });

  it('rejects an oversized manifest instead of materializing it', async () => {
    await expect(readBoundedText(bufferRes(new Uint8Array(50)), 10)).rejects.toBeInstanceOf(StreamTooLargeError);
  });
});
