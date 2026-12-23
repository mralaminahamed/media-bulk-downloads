import { Dispatch, SetStateAction } from 'react';
import { AppState, AudioFormat, ChromeMessage, DownloadMessage, DownloadResponse, ImageInfo, SettingsData } from '@mbd/core/types';
import { hostFromUrl, registrableDomain, todayISO } from '@mbd/core/collection/paths';
import { requestCaptureStream } from '@/extension/shared/active-tab/capture-stream-active';
import { requestWithProgress } from '@/extension/shared/active-tab/request-with-progress';
import { copyText, downloadText } from '@/extension/popup/utils';
import { downloadable } from '@/extension/popup/lib/appHelpers';

/** A refused/undownloadable stream (#285): the item, the engine refusal code,
 *  the page it was found on (→ the Referer for the copied command), and whether
 *  the user asked for audio-only (→ the copied command extracts audio too, rather
 *  than silently handing back a full-video download). */
export interface StreamRefusal {
  item: ImageInfo;
  code: string;
  referer: string;
  audioOnly: boolean;
  /** The user's stream-quality preference at refusal time, so the copied handoff
   *  command targets the same rendition the capture would have (not yt-dlp's best). */
  quality: SettingsData['streamQuality'];
}

export interface UseDownloadActionsParams {
  settings: SettingsData;
  /** The currently shown (filtered) image set — owned by the scan/resolution engine (useMediaEngine). */
  filteredImages: ImageInfo[];
  selectedSrcs: Set<string>;
  setState: Dispatch<SetStateAction<AppState>>;
  setProgress: Dispatch<SetStateAction<{ label: string; done: number; total: number } | null>>;
  /**
   * Owned by App (it depends on `surface`), so it's threaded in rather than
   * duplicated here — the same instance App already passes to useFavourites.
   */
  currentSourcePage: () => Promise<{ url: string; title?: string }>;
  /**
   * Reports a stream capture that was *refused* (DRM / live / SAMPLE-AES /
   * unsupported), so App can offer the "Copy download command" handoff (#285).
   * Called with the refusal on refusal, and with null at the start of each
   * capture attempt to clear a stale banner.
   */
  onStreamRefused?: (refusal: StreamRefusal | null) => void;
}

export interface UseDownloadActionsResult {
  handleDownload: (images: ImageInfo | ImageInfo[]) => Promise<void>;
  handleBulkDownload: () => void;
  handleSingleImageDownload: (image: ImageInfo) => void;
  /** Capture a stream item's audio track (#204). Saved as `.m4a`, or re-encoded to
   *  MP3 (#321) — `formatOverride` beats the global default for this one capture. */
  handleCaptureAudio: (image: ImageInfo, formatOverride?: AudioFormat) => void;
  /** Capture a stream item's video at a chosen rendition (#314). `quality` is a
   *  target height; omitted → the global streamQuality preference applies. */
  handleCaptureStream: (image: ImageInfo, quality?: number) => void;
  handleDownloadZip: (images: ImageInfo[]) => Promise<void>;
  handleBulkDownloadZip: () => void;
  handleDownloadSelected: () => void;
  handleDownloadSelectedZip: () => void;
  handleCopyLinks: (images: ImageInfo[]) => Promise<void>;
  handleExportLinks: (images: ImageInfo[]) => Promise<void>;
}

/**
 * The download/export action layer: sends files to the background for
 * download (plain, convert-on-download, or ZIP), captures HLS streams, and
 * copies/exports link lists. Pure orchestration over the current
 * settings/selection/filtered-view — owns no state of its own beyond what it
 * needs to call back into `setState`/`setProgress` (both owned by
 * `useMediaEngine`).
 */
export function useDownloadActions({
  settings,
  filteredImages,
  selectedSrcs,
  setState,
  setProgress,
  currentSourcePage,
  onStreamRefused,
}: UseDownloadActionsParams): UseDownloadActionsResult {
  const handleDownload = async (images: ImageInfo | ImageInfo[]): Promise<void> => {
    const list = Array.isArray(images) ? images : [images];
    const streams = list.filter((i) => i.hlsManifest);
    for (const s of streams) await captureStream(s);
    const rest = list.filter((i) => !i.hlsManifest);
    if (!rest.length) return;
    const target = settings.convertImagesTo;
    if (target === 'off') {
      await sendPlainDownload(rest);
      return;
    }
    await convertAndDownload(rest, target);
  };

  /**
   * Capture an HLS stream. The heavy lifting (fetch + mux + blob) runs in the
   * background's offscreen document; this only fires the request, mirrors progress
   * into the ProgressBar, and shows the status the background composes. The
   * capture completes even if the popup closes before this resolves.
   */
  const captureStream = async (
    item: ImageInfo,
    audioOnly = false,
    audioFormat?: AudioFormat,
    qualityOverride?: number | 'highest' | 'lowest',
  ): Promise<void> => {
    const sourcePage = await currentSourcePage();
    onStreamRefused?.(null);
    const label = audioOnly ? 'Extracting audio' : 'Capturing stream';
    setProgress({ label, done: 0, total: 0 });
    try {
      const { status, refusal } = await requestCaptureStream(
        item,
        sourcePage,
        (done, total) => setProgress({ label, done, total }),
        audioOnly,
        audioFormat,
        qualityOverride,
      );
      setState((prev) => ({ ...prev, status }));
      if (refusal) onStreamRefused?.({ item, code: refusal.code, referer: sourcePage.url, audioOnly, quality: settings.streamQuality });
    } finally {
      setProgress(null);
    }
  };

  /** The original, fast path: hand the source URLs to the background to download. */
  const sendPlainDownload = async (list: ImageInfo[]): Promise<void> => {
    setState((prev) => ({
      ...prev,
      status: `Sending ${list.length} file${list.length === 1 ? '' : 's'} to downloads…`,
    }));
    const sourcePage = await currentSourcePage();
    const message: DownloadMessage = { type: 'DOWNLOAD_IMAGES', images: list, sourcePage };
    chrome.runtime.sendMessage(message, (response: DownloadResponse) => {
      const error = chrome.runtime.lastError;
      const status = error ? `Error: ${error.message || 'unknown error'}` : response.message;
      setState((prev) => ({ ...prev, status }));
    });
  };

  /** Have the background build the files, mirroring its progress. It finishes the
   *  job even if the popup closes. */
  const requestFiles = async (label: string, total: number, build: (runId: string) => ChromeMessage): Promise<void> => {
    setProgress({ label, done: 0, total });
    const response = await requestWithProgress<DownloadResponse>(build, (done, of) => setProgress({ label, done, total: of }));
    setProgress(null);
    setState((prev) => ({
      ...prev,
      status: response?.message ?? 'The extension didn’t answer. Reload the page, then try again.',
    }));
  };

  const convertAndDownload = async (images: ImageInfo[], target: 'png' | 'jpeg'): Promise<void> => {
    const sourcePage = await currentSourcePage();
    await requestFiles('Converting', images.length, (runId) => ({ type: 'DOWNLOAD_CONVERTED', runId, images, target, settings, sourcePage }));
  };

  const handleBulkDownload = (): void => {
    void handleDownload(downloadable(filteredImages));
  };

  const handleSingleImageDownload = (image: ImageInfo): void => void handleDownload(image);

  const handleCaptureAudio = (image: ImageInfo, formatOverride?: AudioFormat): void => void captureStream(image, true, formatOverride);

  const handleCaptureStream = (image: ImageInfo, quality?: number): void => void captureStream(image, false, undefined, quality);

  const handleDownloadSelected = (): void => {
    const chosen = downloadable(filteredImages).filter((i) => selectedSrcs.has(i.src));
    if (chosen.length) void handleDownload(chosen);
  };

  const handleDownloadZip = async (images: ImageInfo[]): Promise<void> => {
    if (!images.length) return;
    const sourcePage = await currentSourcePage();
    await requestFiles('Zipping', images.length, (runId) => ({ type: 'DOWNLOAD_ZIP', runId, images, settings, sourcePage }));
  };

  const handleBulkDownloadZip = (): void => void handleDownloadZip(downloadable(filteredImages));

  const handleDownloadSelectedZip = (): void => {
    const chosen = downloadable(filteredImages).filter((i) => selectedSrcs.has(i.src));
    if (chosen.length) void handleDownloadZip(chosen);
  };

  const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
  // The raw URL — this surface exists to hand the user a link they can open or
  // feed to a downloader, and a signed CDN URL with its signature stripped is a
  // guaranteed 403. Disk/sharing surfaces (backup, sidecar, the yt-dlp command)
  // still go through stripUrlSecrets.
  const linkList = (images: ImageInfo[]): string => images.map((i) => i.src).join('\n');
  const linksFileName = (url?: string): string => {
    const domain = registrableDomain(hostFromUrl(url));
    return `${domain ? `${domain}-` : ''}media-links-${todayISO()}.txt`;
  };

  const handleCopyLinks = async (images: ImageInfo[]): Promise<void> => {
    if (!images.length) return;
    const ok = await copyText(linkList(images));
    setState((prev) => ({ ...prev, status: ok ? `Copied ${plural(images.length, 'link')}.` : 'Copy failed — clipboard blocked.' }));
  };

  const handleExportLinks = async (images: ImageInfo[]): Promise<void> => {
    if (!images.length) return;
    const { url } = await currentSourcePage();
    downloadText(linksFileName(url), linkList(images), 'text/plain');
    setState((prev) => ({ ...prev, status: `Exported ${plural(images.length, 'link')}.` }));
  };

  return {
    handleDownload,
    handleBulkDownload,
    handleSingleImageDownload,
    handleCaptureAudio,
    handleCaptureStream,
    handleDownloadZip,
    handleBulkDownloadZip,
    handleDownloadSelected,
    handleDownloadSelectedZip,
    handleCopyLinks,
    handleExportLinks,
  };
}
