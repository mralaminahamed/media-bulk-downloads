import type {
  CaptureProgressMessage, DownloadConvertedMessage, DownloadResponse, DownloadZipMessage, ImageInfo,
} from '@mbd/core/types';
import { filterExcluded, filterImagesBySettings } from '@mbd/core/collection/filters';
import { buildDownloadFilename } from '@mbd/core/collection/download-name';
import { isConvertible } from '@mbd/core/download/convert/convert';
import { buildMediaSidecar, serializeSidecar } from '@mbd/core/download/metadata-sidecar';
import { isSafeCaptureUrl } from '@mbd/core/download/stream/ssrf-guard';
import { zipFileName } from '@mbd/core/download/zip';
import { recordDownloads } from '@mbd/storage/history';
import { currentSettings, excludedCache } from '@/extension/background/state';
import { captureRunTabs } from '@/extension/background/download/capture';
import { isQueueUnsaved } from '@/extension/background/download/download-queue';
import { enqueueMedia } from '@/extension/background/download/enqueue-media';
import { scheduleSidecar } from '@/extension/background/download/sidecar-writer';
import { platform } from '@/extension/platform';
import { mapWithConcurrency, sendRuntimeMessage } from '@/extension/popup/utils';

type SourcePage = { url: string; title?: string } | undefined;

const CONVERT_CONCURRENCY = 3;

const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Status for a queued batch, including any skipped-as-duplicate count. */
function queuedMessage(queued: number, skipped: number): string {
  if (queued === 0) return skipped > 0 ? `Nothing new — ${skipped} already saved.` : 'No files to download.';
  const tail = skipped > 0 ? ` (${skipped} skipped — already saved)` : '';
  const unsaved = isQueueUnsaved() ? ' Browser storage is full, so keep the browser open until they finish.' : '';
  return `Queued ${count(queued, 'download')}${tail}.${unsaved}`;
}

/** Queue originals for download and describe the outcome. */
export async function queueImages(images: ImageInfo[], sourcePage: SourcePage, explicit = false): Promise<string> {
  const eligible = explicit ? images : filterExcluded(filterImagesBySettings(images, currentSettings), excludedCache);
  const { queued, skipped } = await enqueueMedia(eligible, sourcePage, {
    skipDuplicates: !explicit && currentSettings.skipDuplicateDownloads,
  });
  return queuedMessage(queued, skipped);
}

/** Content scripts never receive runtime broadcasts, so pass progress to the tab
 *  whose bubble started the job. */
export function relayProgress(message: CaptureProgressMessage): void {
  const tabId = captureRunTabs.get(message.runId);
  if (tabId == null) return;
  void chrome.tabs.sendMessage(tabId, message).catch(() => {
    /* tab closed / no receiver */
  });
}

function reportProgress(runId: string, done: number, total: number): void {
  const message: CaptureProgressMessage = { type: 'CAPTURE_PROGRESS', runId, done, total };
  sendRuntimeMessage(message);
  relayProgress(message);
}

const save = (url: string, filename: string): Promise<number | undefined> =>
  platform.downloader.download({ url, filename, saveAs: currentSettings.saveAs, conflictAction: 'uniquify' });

/** Save the images as one archive; whatever can't be fetched is queued on its own. */
export async function downloadZip({ runId, images, settings, sourcePage }: DownloadZipMessage): Promise<DownloadResponse> {
  const result = await platform
    .runMediaJob(
      { kind: 'zip', runId, images, settings, sourcePageUrl: sourcePage?.url },
      (done, total) => reportProgress(runId, done, total),
    )
    .catch(() => null);
  if (!result?.blobUrl) {
    return { status: 'success', message: `Couldn’t build the ZIP, so the files download one by one. ${await queueImages(images, sourcePage)}` };
  }

  const filename = zipFileName(sourcePage?.url);
  const saved = (await save(result.blobUrl, filename)) !== undefined;
  const rest = result.failed.length
    ? ` ${count(result.failed.length, 'file')} couldn’t be added. ${await queueImages(result.failed, sourcePage)}`
    : '';
  return { status: saved ? 'success' : 'error', message: `${saved ? 'Saved' : 'Couldn’t save'} ${filename}.${rest}` };
}

/** Convert what can be converted and save it; the rest downloads as it is. */
export async function downloadConverted(
  { runId, images, target, settings, sourcePage }: DownloadConvertedMessage,
): Promise<DownloadResponse> {
  const convertible = images.filter((i) => isConvertible(i, target));
  const originals = images.filter((i) => !isConvertible(i, target));
  const failed: ImageInfo[] = [];
  let done = 0;
  let blocked = 0;
  let unsaved = 0;

  // Queued first, so an interrupted conversion can't take them along.
  const originalsNote = originals.length ? ` Other files: ${await queueImages(originals, sourcePage)}` : '';

  await mapWithConcurrency(convertible, CONVERT_CONCURRENCY, async (image, index) => {
    if (!isSafeCaptureUrl(image.src)) blocked++;
    else {
      const converted = await platform
        .runMediaJob({ kind: 'convert', src: image.src, target, preserveMetadata: settings.convertMetadata !== 'strip' })
        .catch(() => null);
      if (!converted) failed.push(image);
      else {
        const output = { ...image, ext: converted.ext };
        const filename = buildDownloadFilename(output, index, settings, sourcePage?.url);
        const downloadId = await save(converted.blobUrl, filename);
        if (downloadId === undefined) unsaved++;
        else recordConverted(output, filename, downloadId, sourcePage);
      }
    }
    reportProgress(runId, ++done, convertible.length);
  });

  if (!convertible.length) return { status: 'success', message: originalsNote.replace(' Other files: ', '') };
  const ok = convertible.length - failed.length - blocked - unsaved;
  const notes = [
    failed.length ? ` ${failed.length} couldn’t convert — saving the original instead. ${await queueImages(failed, sourcePage)}` : '',
    unsaved ? ` ${unsaved} couldn’t be saved.` : '',
    blocked ? ` ${blocked} blocked.` : '',
    originalsNote,
  ];
  return { status: 'success', message: `Converted ${count(ok, 'image')} to ${target.toUpperCase()}.${notes.join('')}` };
}

/** History keeps the original src, so a converted image gets the downloaded mark. */
function recordConverted(image: ImageInfo, filename: string, downloadId: number, sourcePage: SourcePage): void {
  const page = image.sourcePage ?? sourcePage;
  if (currentSettings.metadataSidecar) {
    scheduleSidecar(downloadId, filename, serializeSidecar(buildMediaSidecar(image, page, new Date().toISOString())));
  }
  void recordDownloads([{
    src: image.src,
    filename: filename.split('/').pop() ?? filename,
    kind: image.kind,
    type: image.type,
    thumbnailSrc: image.thumbnailSrc ?? image.poster ?? image.src,
    sourcePageUrl: page?.url ?? '',
    sourcePageTitle: page?.title,
    time: Date.now(),
    downloadId,
  }]);
}
