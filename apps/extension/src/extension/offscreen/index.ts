import type { CaptureRunMessage, MediaJobMessage, FolderRescanMessage, FolderRescannedMessage, FolderRescanResult } from '@mbd/core/types';
import { runMediaJob } from '@/extension/capture/media-jobs';
import { runCaptureInContext } from '@/extension/capture/run-in-context';
import { sendRuntimeMessage } from '@/extension/popup/utils';
import { rescanStoredFolder } from '@/extension/folder/scan';

/**
 * The offscreen document's capture host. The offscreen realm has DOM APIs
 * (URL.createObjectURL, WebCrypto, Web Audio) and, with <all_urls>, a CORS-free
 * fetch — but no chrome.downloads. It runs the shared capture core (HLS/DASH
 * assembly + optional MP3 transcode) and hands the assembled bytes back as a blob
 * URL for the background to download. mp4box + lamejs load here, off the popup
 * bundle. Firefox/Safari run the same core in their background/extension page
 * (see platform/run-capture.ts) — this is the Chrome offscreen host only.
 *
 * It also runs the jobs that need image bytes (see capture/media-jobs.ts), and rescans the user's duplicate-check folder, since the service worker
 * cannot reliably use a stored folder handle.
 */
export function installOffscreenCaptureHost(): void {
  chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
    const type = (message as { type?: unknown } | null)?.type;
    if (type === 'FOLDER_RESCAN') {
      void rescanStoredFolder()
        .catch((): FolderRescanResult => ({ status: 'failed' }))
        .then((result) => chrome.runtime.sendMessage<FolderRescannedMessage>({
          type: 'FOLDER_RESCANNED', scannedAt: (message as FolderRescanMessage).scannedAt, result,
        }))
        .then(() => sendResponse(true), () => sendResponse(false));
      return true;
    }
    if (type === 'MEDIA_JOB') {
      const { job } = message as MediaJobMessage;
      const onProgress = (done: number, total: number): void => {
        if (job.kind === 'zip') sendRuntimeMessage({ type: 'CAPTURE_PROGRESS', runId: job.runId, done, total });
      };
      void runMediaJob(job, onProgress).then(sendResponse);
      return true;
    }
    if (type !== 'CAPTURE_RUN') return;
    const { runId, manifestUrl, engine, quality, maxBytes, audioOnly, audioFormat } = message as CaptureRunMessage;
    void runCaptureInContext({ runId, manifestUrl, engine, quality, maxBytes, audioOnly: !!audioOnly, audioFormat }).then(sendResponse);
    return true;
  });
}
