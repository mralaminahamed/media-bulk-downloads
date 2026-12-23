import type { ImageInfo, MediaJob, MediaJobResult } from '@mbd/core/types';
import { computePHash } from '@mbd/core/collection/phash';
import { convertImage } from '@mbd/core/download/convert/convert';
import { readBounded } from '@mbd/core/download/stream/bounded-fetch';
import { isSafeCaptureUrl } from '@mbd/core/download/stream/ssrf-guard';
import { buildZip } from '@mbd/core/download/zip';
import { FETCH_TIMEOUT_MS, retryingFetch } from '@mbd/core/net/retry';
import { publish } from '@/extension/capture/publish';

/**
 * Jobs that need an image's bytes: build a ZIP, convert a format, hash for
 * near-duplicates. They run where stream capture runs (Chrome: the offscreen
 * document; Firefox and Safari: the background page), because that realm can
 * fetch any site, can publish a blob URL of any size, and outlives the popup.
 */

/** Cookies are sent, as for a normal download, so images behind a login work. */
const fetchMedia = retryingFetch(
  ((input, init) => fetch(input, { credentials: 'include', ...init })) as typeof fetch,
  { maxAttempts: 2, timeoutMs: FETCH_TIMEOUT_MS },
);

async function fetchImage(src: string): Promise<Blob> {
  if (!isSafeCaptureUrl(src)) throw new Error('blocked');
  const res = await fetchMedia(src);
  if (!res.ok || (res.url && !isSafeCaptureUrl(res.url))) throw new Error('fetch');
  return new Blob([(await readBounded(res)) as Uint8Array<ArrayBuffer>], { type: res.headers.get('content-type') ?? '' });
}

const HASH_SIZE = 32;

async function hashImage(src: string): Promise<string | null> {
  const bitmap = await createImageBitmap(await fetchImage(src));
  const ctx = new OffscreenCanvas(HASH_SIZE, HASH_SIZE).getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(bitmap, 0, 0, HASH_SIZE, HASH_SIZE);
  bitmap.close();
  const { data } = ctx.getImageData(0, 0, HASH_SIZE, HASH_SIZE);
  return computePHash(Array.from({ length: HASH_SIZE * HASH_SIZE }, (_, i) =>
    0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]));
}

async function convert(src: string, target: 'png' | 'jpeg', preserveMetadata: boolean): Promise<MediaJobResult['convert']> {
  const converted = await convertImage(await fetchImage(src), target, { preserveMetadata });
  return converted && { blobUrl: publish(converted.bytes, converted.mime), ext: converted.ext };
}

async function zip(
  job: Extract<MediaJob, { kind: 'zip' }>,
  onProgress: (done: number, total: number) => void,
): Promise<MediaJobResult['zip']> {
  const { bytes, failed } = await buildZip(job.images, job.settings, job.sourcePageUrl, { fetch: fetchMedia, onProgress });
  return { blobUrl: bytes.length ? publish(bytes, 'application/zip') : undefined, failed: failed satisfies ImageInfo[] };
}

/** Run one job; null when it failed. */
export async function runMediaJob<K extends MediaJob['kind']>(
  job: Extract<MediaJob, { kind: K }>,
  onProgress: (done: number, total: number) => void,
): Promise<MediaJobResult[K] | null> {
  const j = job as MediaJob;
  const run = (): Promise<MediaJobResult[MediaJob['kind']]> => {
    if (j.kind === 'zip') return zip(j, onProgress);
    return j.kind === 'convert' ? convert(j.src, j.target, j.preserveMetadata) : hashImage(j.src);
  };
  try {
    return (await run()) as MediaJobResult[K];
  } catch {
    return null;
  }
}
