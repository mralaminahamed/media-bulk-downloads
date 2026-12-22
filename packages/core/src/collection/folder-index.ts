import { isImagePath } from '@mbd/core/collection/media-formats';
import { readBounded } from '@mbd/core/download/stream/bounded-fetch';

/**
 * Finding out whether an image is already in a folder the user chose, by content
 * rather than by name or URL. The folder is described by a list of file sizes and
 * SHA-256 hashes; a candidate image is requested, and only read in full when its
 * size could match.
 */

/** Files and responses above this are neither listed nor checked. */
export const FOLDER_CHECK_MAX_BYTES = 50 * 1024 * 1024;
const FOLDER_CHECK_TIMEOUT_MS = 15_000;

export interface FolderRecord {
  /** Path relative to the chosen folder. */
  path: string;
  size: number;
  mtime: number;
  hash: string;
}

export interface ScanFile {
  path: string;
  file: () => Promise<File>;
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** List the images among `files`, reusing a `previous` hash while the file's size
 *  and modified time are unchanged. An unreadable file is left out: the worst
 *  outcome is that its duplicate gets downloaded. Rejects once `signal` aborts. */
export async function buildFolderIndex(
  files: AsyncIterable<ScanFile> | Iterable<ScanFile>,
  previous: readonly FolderRecord[],
  opts: { signal?: AbortSignal; onProgress?: (count: number) => void } = {},
): Promise<FolderRecord[]> {
  const known = new Map(previous.map((r) => [r.path, r]));
  const records: FolderRecord[] = [];
  for await (const { path, file } of files) {
    opts.signal?.throwIfAborted();
    if (!isImagePath(path)) continue;
    try {
      const f = await file();
      if (f.size === 0 || f.size > FOLDER_CHECK_MAX_BYTES) continue;
      const old = known.get(path);
      const hash = old && old.size === f.size && old.mtime === f.lastModified
        ? old.hash
        : await sha256Hex(await f.arrayBuffer());
      records.push({ path, size: f.size, mtime: f.lastModified, hash });
    } catch {
      continue;
    }
    opts.onProgress?.(records.length);
  }
  opts.signal?.throwIfAborted();
  return records;
}

export interface FolderMatcher {
  readonly empty: boolean;
  hasSize(size: number): boolean;
  /** Path of the file with this content, if any. */
  pathOf(hash: string): string | undefined;
}

export function createFolderMatcher(records: readonly FolderRecord[]): FolderMatcher {
  const sizes = new Set(records.map((r) => r.size));
  const paths = new Map(records.map((r) => [r.hash, r.path]));
  return {
    empty: records.length === 0,
    hasSize: (size) => sizes.has(size),
    pathOf: (hash) => paths.get(hash),
  };
}

/** Path of the file in the folder that is identical to the image at `url`.
 *  Never rejects: any doubt resolves to `undefined`, meaning "download it". */
export async function findInFolder(
  url: string,
  matcher: FolderMatcher,
  deps: { fetch: (url: string, init?: Parameters<typeof fetch>[1]) => Promise<Response>; timeoutMs?: number },
): Promise<string | undefined> {
  if (matcher.empty) return undefined;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), deps.timeoutMs ?? FOLDER_CHECK_TIMEOUT_MS);
  try {
    const res = await deps.fetch(url, { signal: ctl.signal, redirect: 'error', credentials: 'include' });
    if (!res.ok) return undefined;
    // Content-Length counts the compressed bytes, which say nothing about the file size.
    const length = res.headers.get('content-encoding') ? null : res.headers.get('content-length');
    if (length !== null && !matcher.hasSize(Number(length))) return undefined;
    const data = await readBounded(res, FOLDER_CHECK_MAX_BYTES);
    return matcher.hasSize(data.length) ? matcher.pathOf(await sha256Hex(data as Uint8Array<ArrayBuffer>)) : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    ctl.abort();
  }
}
