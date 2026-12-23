import type { Mock } from 'vitest';

vi.mock('@mbd/core/resolvers/sniffers/response-sniffer', () => ({
  installResponseSniffer: vi.fn(),
  installReplayOnReady: vi.fn(),
}));

import { installResponseSniffer, installReplayOnReady } from '@mbd/core/resolvers/sniffers/response-sniffer';
import sniffer from '@/entrypoints/mangadex-media-sniffer.content';

const CHAPTER = '0aaf8b27-0013-4ae0-8935-91a089466874';
const API = `https://api.mangadex.org/at-home/server/${CHAPTER}`;
const chapter = (pages: number) => JSON.stringify({
  result: 'ok',
  baseUrl: 'https://cmdxd98sb0x3yprd.mangadex.network',
  chapter: {
    hash: '7c07a7fecb2fe3868aa22aae2edf0e5a',
    data: Array.from({ length: pages }, (_, i) => `${i + 1}-${'a'.repeat(64)}.png`),
    dataSaver: [],
  },
});

describe('mangadex-media-sniffer entrypoint', () => {
  let post: Mock;
  let emit: (text: string, url: string) => void;
  let isApi: (url: string) => boolean;
  let relayReady: () => void;

  beforeEach(() => {
    vi.clearAllMocks();
    post = vi.spyOn(window, 'postMessage').mockImplementation(() => {}) as unknown as Mock;
    (sniffer.main as () => void)();
    ({ emit, isApi } = (installResponseSniffer as Mock).mock.calls[0][0]);
    relayReady = (installReplayOnReady as Mock).mock.calls[0][1];
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('runs in the page itself, before the reader loads', () => {
    expect(sniffer.world).toBe('MAIN');
    expect(sniffer.runAt).toBe('document_start');
  });

  it('listens to the chapter request only', () => {
    expect(isApi(API)).toBe(true);
    expect(isApi('https://api.mangadex.org/manga/1')).toBe(false);
  });

  it('posts the pages of a chapter to its own origin', () => {
    emit(chapter(2), API);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toMatchObject({
      source: 'mbd-mangadex-media', entries: [{ chapterId: CHAPTER, page: 1 }, { chapterId: CHAPTER, page: 2 }],
    });
    expect(post.mock.calls[0][1]).toBe(location.origin);
  });

  it.each([
    ['an empty body', '', API],
    ['another JSON body', '{"a":1}', API],
    ['a broken body', '{"baseUrl": ', API],
    ['a chapter without pages', chapter(0), API],
    ['a URL without a chapter', chapter(1), 'https://api.mangadex.org/at-home/server/'],
  ])('posts nothing for %s', (_name, text, url) => {
    expect(() => emit(text, url)).not.toThrow();
    expect(post).not.toHaveBeenCalled();
  });

  it('replays early pages once when the relay is ready, and keeps none after that', () => {
    emit(chapter(1), API);
    post.mockClear();
    relayReady();
    expect(post.mock.calls[0][0].entries).toHaveLength(1);
    post.mockClear();
    emit(chapter(1), API);
    expect(post).toHaveBeenCalledTimes(1);
    relayReady();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('keeps only the newest 8000 pages while it waits', () => {
    emit(chapter(8001), API);
    post.mockClear();
    relayReady();
    const { entries } = post.mock.calls[0][0];
    expect(entries).toHaveLength(8000);
    expect(entries.at(-1).page).toBe(8001);
  });
});
