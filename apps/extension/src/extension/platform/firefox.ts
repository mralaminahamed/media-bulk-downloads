/**
 * Firefox implementations of the capability seam. Firefox has chrome.downloads
 * and chrome.notifications (reused from chrome.ts), but:
 *  - downloads.download rejects data: URLs, so those go through a blob URL,
 *  - no chrome.offscreen → stream capture runs directly in the DOM-capable
 *    background/event page (real feature parity, not a bail),
 *  - no dynamic declarativeNetRequest modifyHeaders session rules → the hotlink
 *    Referer retry is unavailable (available: false), so consumers fall back.
 */
import type { Downloader, HeaderRules, StreamCaptureHost, CaptureRunRequest } from '@mbd/platform';
import { publish } from '@/extension/capture/publish';
import { chromeDownloader, chromeNotifier } from './chrome';

/** A data: URL (a text export, an inline image) as a blob: URL. */
async function dataUrlToBlobUrl(url: string): Promise<string> {
  const res = await fetch(url);
  return publish(new Uint8Array(await res.arrayBuffer()), res.headers.get('content-type') ?? '');
}

export const firefoxDownloader: Downloader = {
  ...chromeDownloader,
  download: async (req) => {
    if (!/^data:/i.test(req.url)) return chromeDownloader.download(req);
    try {
      return await chromeDownloader.download({ ...req, url: await dataUrlToBlobUrl(req.url) });
    } catch {
      return undefined; // a malformed data: URL
    }
  },
};
export const firefoxNotifier = chromeNotifier;

export const firefoxHeaderRules: HeaderRules = {
  available: false,
  add: async () => { throw new Error('declarativeNetRequest header rules are unsupported on Firefox'); },
  remove: async () => {},
};

export const firefoxCaptureHost: StreamCaptureHost = {
  kind: 'background',
  available: true,
  ensureReady: async () => {},
  run: (req: CaptureRunRequest) => import('./run-capture').then((m) => m.runCaptureInProcess(req)),
};
