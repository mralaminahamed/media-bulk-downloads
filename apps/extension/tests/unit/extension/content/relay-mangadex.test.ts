/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://mangadex.org/" }
 *
 * The MAIN-world MangaDex media relay in src/extension/content/index.ts only
 * wires on mangadex.org, so this file pins jsdom's location to
 * mangadex.org (jsdom's `location` is immutable at runtime — LegacyUnforgeable
 * — so the host has to be fixed per file via `@vitest-environment-options`). Only
 * the resolver entry point the relay forwards to is spied on; the rest of the
 * module stays real. Handlers are captured and driven directly so assertions
 * never depend on listeners left on `window` by an earlier import.
 */
import type { Mock } from 'vitest';

vi.mock('@mbd/core/resolvers/sites/mangadex', async () => ({
  ...(await vi.importActual<typeof import('@mbd/core/resolvers/sites/mangadex')>('@mbd/core/resolvers/sites/mangadex')),
  ingestSniffedMangadexMedia: vi.fn(),
}));

export {};

type Handler = (event: unknown) => void;

const loadContent = async (): Promise<{ messageHandlers: Handler[]; ingestSniffedMangadexMedia: Mock }> => {
  vi.resetModules();
  const addSpy = vi.spyOn(window, 'addEventListener');
  vi.spyOn(window, 'postMessage').mockImplementation(() => {});

  await import('@/extension/content');

  const messageHandlers = addSpy.mock.calls
    .filter((c) => c[0] === 'message')
    .map((c) => c[1] as Handler);
  addSpy.mockRestore();

  const mangadexMod = await import('@mbd/core/resolvers/sites/mangadex');
  const ingestSniffedMangadexMedia = mangadexMod.ingestSniffedMangadexMedia as unknown as Mock;
  ingestSniffedMangadexMedia.mockClear();
  return { messageHandlers, ingestSniffedMangadexMedia };
};

const fire = (handlers: Handler[], event: unknown): void => handlers.forEach((h) => h(event));

const message = (data: unknown, over: { source?: unknown; origin?: string } = {}): unknown => ({
  source: 'source' in over ? over.source : window,
  origin: 'origin' in over ? over.origin : window.location.origin,
  data,
});

describe('Mangadex media relay (mangadex.org)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(() => {
    vi.resetModules();
  });

  it('feeds a valid mbd-mangadex-media envelope to ingestSniffedMangadexMedia', async () => {
    const { messageHandlers, ingestSniffedMangadexMedia } = await loadContent();
    const entries = [{ chapterId: 'c', page: 1, url: 'https://a.mangadex.network/data/b/1.png', ext: 'png' }];
    fire(messageHandlers, message({ source: 'mbd-mangadex-media', entries }));
    expect(ingestSniffedMangadexMedia).toHaveBeenCalledWith(entries);
  });

  it('wires both the Mangadex and HLS relays on mangadex.org', async () => {
    expect((await loadContent()).messageHandlers).toHaveLength(2);
  });

  it('ignores a foreign window source, a foreign origin, a wrong tag, and a non-array entries', async () => {
    const { messageHandlers, ingestSniffedMangadexMedia } = await loadContent();
    fire(messageHandlers, message({ source: 'mbd-mangadex-media', entries: [] }, { source: {} }));
    fire(messageHandlers, message({ source: 'mbd-mangadex-media', entries: [] }, { origin: 'https://evil.example' }));
    fire(messageHandlers, message({ source: 'mbd-not-mangadex', entries: [] }));
    fire(messageHandlers, message({ source: 'mbd-mangadex-media', entries: 'nope' }));
    fire(messageHandlers, message(null));
    expect(ingestSniffedMangadexMedia).not.toHaveBeenCalled();
  });

  it('announces mbd-mangadex-ready so the MAIN sniffer can replay early chapter responses', async () => {
    vi.resetModules();
    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined as never);
    await import('@/extension/content');
    expect(postSpy).toHaveBeenCalledWith({ source: 'mbd-mangadex-ready' }, window.location.origin);
  });
});
