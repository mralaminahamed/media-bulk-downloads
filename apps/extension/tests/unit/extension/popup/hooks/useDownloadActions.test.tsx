import type { Mock } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { AppState, ImageInfo, SettingsData } from '@mbd/core/types';
import { DEFAULT_SETTINGS } from '@mbd/storage/settings';
import { useDownloadActions } from '@/extension/popup/hooks/useDownloadActions';

const image = (over: Partial<ImageInfo>): ImageInfo => ({
  src: 'test.jpg', alt: 'Test', width: 100, height: 100, type: 'jpeg', fileSize: 1024, isBase64: false, kind: 'image', ...over,
});

function harness(settingsPatch: Partial<SettingsData> = {}) {
  let state: AppState = { status: '', images: [], filteredImages: [], isLoading: false };
  const setState = vi.fn((updater: AppState | ((p: AppState) => AppState)) => {
    state = typeof updater === 'function' ? (updater as (p: AppState) => AppState)(state) : updater;
  });
  const setProgress = vi.fn();
  const view = renderHook(() =>
    useDownloadActions({
      settings: { ...DEFAULT_SETTINGS, ...settingsPatch },
      filteredImages: [],
      selectedSrcs: new Set<string>(),
      setState,
      setProgress,
      currentSourcePage: async () => ({ url: 'https://example.com/page' }),
    }),
  );
  return { view, setProgress, getState: () => state };
}

type Reply = (response?: unknown) => void;
const sendMessage = () => vi.mocked(chrome.runtime.sendMessage) as unknown as Mock;

describe('useDownloadActions — files built by the background', () => {
  beforeEach(() => { sendMessage().mockReset(); });

  it('sends the images and effective settings, mirrors progress, and shows the answer', async () => {
    const { view, setProgress, getState } = harness({ convertImagesTo: 'png', fileNamePrefix: 'site-' });
    let reply: Reply = () => {};
    sendMessage().mockImplementation((_m, cb) => { reply = cb; });
    const photo = image({ src: 'https://cdn.example.com/a.jpg' });

    const run = view.result.current.handleDownload([photo]);
    await vi.waitFor(() => expect(sendMessage()).toHaveBeenCalled());
    const message = sendMessage().mock.calls[0][0];
    expect(message).toMatchObject({
      type: 'DOWNLOAD_CONVERTED', target: 'png', images: [photo],
      settings: { fileNamePrefix: 'site-' }, sourcePage: { url: 'https://example.com/page' },
    });

    const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.lastCall![0] as (m: unknown) => void;
    listener({ type: 'CAPTURE_PROGRESS', runId: 'another job', done: 9, total: 9 });
    listener({ type: 'CAPTURE_PROGRESS', runId: message.runId, done: 1, total: 2 });
    expect(setProgress).toHaveBeenLastCalledWith({ label: 'Converting', done: 1, total: 2 });

    await act(async () => { reply({ status: 'success', message: 'Converted 1 image to PNG.' }); await run; });
    expect(setProgress).toHaveBeenLastCalledWith(null);
    expect(getState().status).toBe('Converted 1 image to PNG.');
  });

  it.each([
    ['no answer', (_m: unknown, cb: Reply) => cb(undefined)],
    ['a message Chrome refuses to send', () => { throw new Error('Message length exceeded maximum allowed length.'); }],
  ])('ends the progress bar and says so on %s', async (_name, implementation) => {
    const { view, setProgress, getState } = harness();
    sendMessage().mockImplementation(implementation);
    await act(async () => { await view.result.current.handleDownloadZip([image({})]); });
    expect(setProgress).toHaveBeenLastCalledWith(null);
    expect(getState().status).toMatch(/didn’t answer/);
  });
});
