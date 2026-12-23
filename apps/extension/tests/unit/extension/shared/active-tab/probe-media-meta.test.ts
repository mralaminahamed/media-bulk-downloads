import type { Mock } from 'vitest';
import { requestMediaMeta } from '@/extension/shared/active-tab/probe-media-meta';

const answer = (response: unknown, lastError?: object) =>
  (chrome.runtime.sendMessage as Mock).mockReset().mockImplementation((_m, cb) => {
    (chrome.runtime as { lastError?: unknown }).lastError = lastError;
    cb(response);
  });

describe('requestMediaMeta', () => {
  afterEach(() => { (chrome.runtime as { lastError?: unknown }).lastError = undefined; });

  it('returns what the background found', async () => {
    const meta = { 'https://x/a': { ok: true, bytes: 5 } };
    answer({ meta });
    expect(await requestMediaMeta(['https://x/a'])).toEqual(meta);
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'PROBE_MEDIA_META', srcs: ['https://x/a'] }, expect.any(Function));
  });

  it('asks nothing for an empty list', async () => {
    answer({ meta: {} });
    expect(await requestMediaMeta([])).toEqual({});
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it.each([[undefined, undefined], [{}, undefined], [undefined, { message: 'gone' }]])('returns nothing for the answer %j with error %j', async (response, error) => {
    answer(response, error);
    expect(await requestMediaMeta(['https://x/a'])).toEqual({});
  });
});
