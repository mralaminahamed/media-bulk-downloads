import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { RefObject } from 'react';
import { ImageInfo, SettingsData } from '@mbd/core/types';
import { ExcludedMatchers } from '@mbd/core/collection/filters';
import { DEFAULT_SETTINGS } from '@mbd/storage/settings';
import { requestMediaMeta } from '@/extension/shared/active-tab/probe-media-meta';
import { useMediaEngine } from '@/extension/popup/hooks/useMediaEngine';

vi.mock('@/extension/shared/active-tab/resolve-originals-active', () => ({
  requestResolveOriginals: vi.fn(async () => ({})),
}));
vi.mock('@/extension/shared/active-tab/probe-media-meta', () => ({ requestMediaMeta: vi.fn(async () => ({})) }));
vi.mock('@/extension/shared/active-tab/collect-active-tab', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPageType: vi.fn(async () => 'other'),
}));

const img = (src: string, extra: Partial<ImageInfo> = {}): ImageInfo => ({
  src, alt: '', width: 100, height: 100, type: 'jpeg',
  fileSize: 100, isBase64: false, kind: 'image', ...extra,
});

/** A deferred promise whose resolve is exposed, to hold a deep scan pending. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function harness(initial: Partial<SettingsData>, collectResult: ImageInfo[], deep: Promise<ImageInfo[]>) {
  let settings = { ...DEFAULT_SETTINGS, ...initial };
  const settingsRef = { current: settings } as RefObject<SettingsData>;
  const excludedRef = { current: { urls: { size: 0, has: () => false }, hosts: new Set<string>() } as unknown as ExcludedMatchers };
  const excludedMatch = excludedRef.current;
  const view = renderHook(
    ({ s }: { s: SettingsData }) =>
      useMediaEngine({
        settings: s,
        settingsRef,
        loadSettings: async () => s,
        excludedRef,
        excludedMatch,
        isDownloaded: () => false,
        downloadedSrcs: new Set<string>() as never,
        collect: async () => collectResult,
        deepScan: () => deep,
        abortDeepScan: () => {},
      }),
    { initialProps: { s: settings } },
  );
  return {
    view,
    changeSettings: (patch: Partial<SettingsData>) => {
      settings = { ...settings, ...patch };
      settingsRef.current = settings;
      view.rerender({ s: settings });
    },
  };
}

beforeEach(() => vi.clearAllMocks());

describe('useMediaEngine — generation guards', () => {
  it('does NOT discard a deep-scan result when a mid-scan settings change fires enrichOriginals (resolveOriginals on)', async () => {
    const deep = deferred<ImageInfo[]>();
    const { view, changeSettings } = harness(
      { resolveOriginals: true, minimumImageSize: 0 },
      [img('https://x/a.jpg')],
      deep.promise,
    );

    await act(async () => { await Promise.resolve(); });

    let scan!: Promise<void>;
    act(() => { scan = view.result.current.handleDeepScan(); });

    await act(async () => { changeSettings({ minimumImageSize: 5 }); await Promise.resolve(); });

    await act(async () => {
      deep.resolve([img('https://x/deep.jpg')]);
      await scan;
    });

    expect(view.result.current.state.images.map((i) => i.src)).toContain('https://x/deep.jpg');
  });

  it('DOES discard a deep-scan result when an actual rescan (fetchImages) supersedes it', async () => {
    const deep = deferred<ImageInfo[]>();
    const { view } = harness(
      { resolveOriginals: true },
      [img('https://x/a.jpg')],
      deep.promise,
    );
    await act(async () => { await Promise.resolve(); });

    let scan!: Promise<void>;
    act(() => { scan = view.result.current.handleDeepScan(); });

    await act(async () => { await view.result.current.fetchImages(); });

    await act(async () => {
      deep.resolve([img('https://x/deep.jpg')]);
      await scan;
    });

    expect(view.result.current.state.images.map((i) => i.src)).not.toContain('https://x/deep.jpg');
  });
});

describe('useMediaEngine — fetchImages self-supersession', () => {
  it('a stale fetchImages call does not clobber a newer overlapping one (double Rescan click)', async () => {
    const settingsRef = { current: DEFAULT_SETTINGS } as RefObject<SettingsData>;
    const excludedRef = {
      current: { urls: { size: 0, has: () => false }, hosts: new Set<string>() } as unknown as ExcludedMatchers,
    };

    const pending: Array<(v: ImageInfo[]) => void> = [];
    const collect = vi.fn(() => new Promise<ImageInfo[]>((resolve) => { pending.push(resolve); }));

    const view = renderHook(() =>
      useMediaEngine({
        settings: DEFAULT_SETTINGS,
        settingsRef,
        loadSettings: async () => DEFAULT_SETTINGS,
        excludedRef,
        excludedMatch: excludedRef.current,
        isDownloaded: () => false,
        downloadedSrcs: new Set<string>() as never,
        collect,
        deepScan: () => new Promise<ImageInfo[]>(() => {}),
        abortDeepScan: () => {},
      }),
    );

    await act(async () => { await Promise.resolve(); });
    expect(pending).toHaveLength(1);
    await act(async () => { pending.shift()!([]); await Promise.resolve(); });

    let callA!: Promise<void>;
    let callB!: Promise<void>;
    act(() => {
      callA = view.result.current.fetchImages();
      callB = view.result.current.fetchImages();
    });
    expect(pending).toHaveLength(2);

    await act(async () => {
      pending[1]([img('https://x/fresh.jpg')]);
      await callB;
    });
    await act(async () => {
      pending[0]([img('https://x/stale.jpg')]);
      await callA;
    });

    const srcs = view.result.current.state.images.map((i) => i.src);
    expect(srcs).toContain('https://x/fresh.jpg');
    expect(srcs).not.toContain('https://x/stale.jpg');
  });
});

describe('useMediaEngine: checking sizes', () => {
  const never = new Promise<ImageInfo[]>(() => {});
  const ready = async (images: ImageInfo[]) => {
    const { view } = harness({ minimumImageSize: 0 }, images, never);
    await act(async () => { await Promise.resolve(); });
    return view.result;
  };
  const unsized = (src: string, extra: Partial<ImageInfo> = {}) => img(src, { fileSize: 0, ...extra });

  it('fills sizes and unknown types, and never replaces a known type', async () => {
    vi.mocked(requestMediaMeta).mockResolvedValue({
      'https://x/a': { ok: true, bytes: 500, type: 'png' },
      'https://x/b.jpg': { ok: true, bytes: 700, type: 'webp' },
      'https://x/c.jpg': { ok: false },
    } as never);
    const engine = await ready([unsized('https://x/a', { type: 'unknown' }), unsized('https://x/b.jpg'), unsized('https://x/c.jpg'), img('https://x/known.jpg')]);
    await act(() => engine.current.handleProbeSizes());

    expect(requestMediaMeta).toHaveBeenCalledWith(['https://x/a', 'https://x/b.jpg', 'https://x/c.jpg']);
    const bySrc = Object.fromEntries(engine.current.state.images.map((i) => [i.src, [i.fileSize, i.type]]));
    expect(bySrc).toEqual({
      'https://x/a': [500, 'png'], 'https://x/b.jpg': [700, 'jpeg'], 'https://x/c.jpg': [0, 'jpeg'], 'https://x/known.jpg': [100, 'jpeg'],
    });
    expect(engine.current.state.status).toBe('Checked 3 sizes — 1 still unknown.');
    expect(engine.current.probingSizes).toBe(false);
  });

  it('asks nothing when every size is known', async () => {
    const engine = await ready([img('https://x/a.jpg'), unsized('data:image/png;base64,AQ==')]);
    await act(() => engine.current.handleProbeSizes());
    expect(requestMediaMeta).not.toHaveBeenCalled();
  });

  it('drops an answer that arrives after a rescan', async () => {
    const answer = deferred<never>();
    vi.mocked(requestMediaMeta).mockReturnValue(answer.promise);
    const engine = await ready([unsized('https://x/a.jpg')]);
    let probing!: Promise<void>;
    act(() => { probing = engine.current.handleProbeSizes(); });
    await act(() => engine.current.fetchImages());
    await act(async () => { answer.resolve({ 'https://x/a.jpg': { ok: true, bytes: 9 } } as never); await probing; });
    expect(engine.current.state.images[0].fileSize).toBe(0);
  });
});
