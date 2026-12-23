import { AudioFormat, CaptureStreamResponse, ImageInfo } from '@mbd/core/types';
import { newCaptureRunId, requestWithProgress } from '@/extension/shared/active-tab/request-with-progress';

export { newCaptureRunId };

/**
 * Ask the background to capture an HLS stream in the offscreen document. The
 * background owns the download and composes the status, so this only fires the
 * request, relays CAPTURE_PROGRESS broadcasts to `onProgress` while it runs, and
 * resolves the final status line. The capture itself continues even if the popup
 * closes before this resolves. Mirrors deep-scan-active-tab's listener pattern.
 */
export function requestCaptureStream(
  item: ImageInfo,
  sourcePage: { url: string; title?: string },
  onProgress: (done: number, total: number) => void,
  audioOnly = false,
  audioFormat?: AudioFormat,
  quality?: number | 'highest' | 'lowest',
): Promise<{ status: string; refusal?: { code: string } }> {
  return requestWithProgress<CaptureStreamResponse>((runId) => ({
    type: 'CAPTURE_STREAM', runId, item, sourcePage, audioOnly,
    ...(audioFormat ? { audioFormat } : {}),
    ...(quality != null ? { quality } : {}),
  }), onProgress).then((response) => ({ status: response?.status ?? 'Couldn’t capture the stream.', refusal: response?.refusal }));
}
