import { createFolderMatcher, findInFolder, type FolderMatcher } from '@mbd/core/collection/folder-index';
import type { FolderRescanMessage, FolderRescannedMessage } from '@mbd/core/types';
import { loadFolderMeta, loadFolderRecords, patchFolderMeta, type FolderMeta } from '@mbd/storage/folder-index';
import { platform } from '@/extension/platform';

const RESCAN_AFTER_MS = 10 * 60_000;
const RESCAN_WAIT_MS = 10_000;

let rescan: { startedAt: number; done: Promise<void> } | undefined;

/** The offscreen document does the scan: a service worker cannot reliably use a stored folder handle. */
async function runRescan(meta: FolderMeta): Promise<void> {
  try {
    await platform.captureHost.ensureReady();
    await chrome.runtime.sendMessage<FolderRescanMessage>({ type: 'FOLDER_RESCAN', scannedAt: meta.scannedAt });
  } catch {
    console.warn('[mbd] could not rescan the chosen folder; using the last list.');
  }
}

/** Record a rescan in the summary, unless the user rescanned, replaced or forgot the
 *  folder meanwhile. */
export async function applyRescan({ scannedAt, result }: FolderRescannedMessage): Promise<void> {
  if ((await loadFolderMeta())?.scannedAt !== scannedAt) return;
  if (result.status === 'scanned') {
    await patchFolderMeta({ count: result.count, scannedAt: Date.now(), needsReconnect: false });
  } else if (result.status === 'denied') {
    await patchFolderMeta({ needsReconnect: true });
  }
}

/** Refresh a stale list, at most once per interval. Everything queued meanwhile
 *  shares one wait, so a slow scan holds a batch up once and not once per image. */
async function refreshIfStale(meta: FolderMeta): Promise<void> {
  if (!meta.auto || platform.captureHost.kind !== 'offscreen') return;
  const now = Date.now();
  if (now - meta.scannedAt <= RESCAN_AFTER_MS) return;
  if (!rescan || now - rescan.startedAt > RESCAN_AFTER_MS) rescan = { startedAt: now, done: runRescan(meta) };
  const wait = rescan.startedAt + RESCAN_WAIT_MS - now;
  if (wait <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([rescan.done, new Promise<void>((resolve) => { timer = setTimeout(resolve, wait); })]);
  clearTimeout(timer);
}

let cached: { scannedAt: number; matcher: Promise<FolderMatcher> } | undefined;

/** Path of the identical file in the user's chosen folder, or `undefined` to download. */
export async function checkFolder(url: string): Promise<string | undefined> {
  const stored = await loadFolderMeta();
  if (!stored) return undefined;
  await refreshIfStale(stored);
  const meta = await loadFolderMeta();
  if (!meta) return undefined;
  if (cached?.scannedAt !== meta.scannedAt) {
    cached = { scannedAt: meta.scannedAt, matcher: loadFolderRecords().then(createFolderMatcher) };
  }
  let matcher: FolderMatcher;
  try {
    matcher = await cached.matcher;
  } catch {
    cached = undefined;
    return undefined;
  }
  return findInFolder(url, matcher, { fetch: (u, init) => fetch(u, init) });
}
