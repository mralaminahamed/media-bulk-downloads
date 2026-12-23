/**
 * hls.ts — generic HLS (HTTP Live Streaming) capture engine.
 *
 * Pure and deterministic: no network, DOM, or crypto of its own — the caller
 * injects `fetchText` / `fetchBytes` / `decrypt`. This lets the same engine run
 * in an extension page — the offscreen document, where captures actually run
 * (real fetch + WebCrypto) — and in tests / Node validation (node:crypto, canned
 * fixtures).
 *
 * It turns a `.m3u8` master or media playlist into one assembled file:
 *   master  → pick a variant (highest bandwidth by default) → its media playlist
 *   media   → fetch the init segment (fMP4) + every media segment, in order,
 *             decrypting AES-128 segments, and concatenate the bytes.
 *
 * MPEG-TS (`.ts`) segments concatenate into a playable `.ts`; fMP4 (`.m4s`)
 * segments prefixed with their `EXT-X-MAP` init concatenate into an `.mp4`.
 *
 * DEMUXED streams (a video-only variant plus a separate `#EXT-X-MEDIA:TYPE=AUDIO`
 * rendition — common for fMP4/CMAF) would concatenate to a SILENT file, so those
 * are handled specially: the audio rendition is fetched alongside the video and
 * the two fMP4 tracks are muxed into one `.mp4` (via `muxTracks`). Demuxed audio
 * that isn't fMP4, or a mux failure, throws `demuxed-unsupported` rather than
 * saving a silent video.
 *
 * POLICY LINE: standard HLS AES-128 (the key is served openly in the manifest to
 * every client) is supported. DRM — SAMPLE-AES / Widevine / PlayReady / FairPlay
 * (keyformat identifiers, EXT-X-SESSION-KEY) — is REFUSED: circumventing it would
 * breach the DMCA and Chrome Web Store policy. Live playlists (no EXT-X-ENDLIST)
 * are refused too — they have no finite end, so there is no single file to save.
 */

import { muxTracks, muxAudioOnly } from '@mbd/core/download/stream/mux';
import { assertSafeCaptureUrl } from '@mbd/core/download/stream/ssrf-guard';
import { StreamTooLargeError } from '@mbd/core/download/stream/bounded-fetch';

export type HlsErrorCode =
  | 'no-variants'
  | 'live'
  | 'drm'
  | 'sample-aes'
  | 'unsupported-key'
  | 'demuxed-unsupported'
  | 'audio-unavailable'
  | 'multi-part'
  | 'empty'
  | 'too-large'
  | 'fetch-failed';

export class HlsError extends Error {
  code: HlsErrorCode;
  constructor(code: HlsErrorCode, message: string) {
    super(message);
    this.name = 'HlsError';
    this.code = code;
  }
}

export interface HlsVariant {
  uri: string;
  bandwidth: number;
  resolution?: { width: number; height: number };
  codecs?: string;
  name?: string;
  audioGroup?: string;
}

/** An `#EXT-X-MEDIA:TYPE=AUDIO` rendition. A `uri` means the audio is a separate
 *  (demuxed) track; its absence means the audio is muxed into the video variant. */
export interface HlsAudioRendition {
  groupId: string;
  name?: string;
  language?: string;
  isDefault: boolean;
  uri?: string;
}

export interface HlsKey {
  method: string;
  uri?: string;
  iv?: Uint8Array;
  keyformat?: string;
}

export interface HlsByteRange {
  length: number;
  offset: number;
}

/** An fMP4 init segment (`#EXT-X-MAP`), with the key in force at its tag. */
export interface HlsInit {
  uri: string;
  byteRange?: HlsByteRange;
  key?: HlsKey;
}

export interface HlsSegment {
  uri: string;
  duration: number;
  seq: number;
  key?: HlsKey;
  byteRange?: HlsByteRange;
  init?: HlsInit;
}

export interface HlsMediaPlaylist {
  segments: HlsSegment[];
  initUri?: string;
  initByteRange?: HlsByteRange;
  isLive: boolean;
  targetDuration: number;
  totalDuration: number;
}

/** AES-128-CBC decrypt: (rawKey16, iv16, ciphertext) → plaintext. Injected so the
 *  engine stays crypto-free (WebCrypto in the offscreen doc, node:crypto in tests). */
export type DecryptFn = (key: Uint8Array, iv: Uint8Array, data: Uint8Array) => Promise<Uint8Array>;

export interface HlsDeps {
  fetchText: (url: string) => Promise<string>;
  /** `range` (when set) must be honoured with a Range request. */
  fetchBytes: (url: string, range?: HlsByteRange) => Promise<Uint8Array>;
  decrypt: DecryptFn;
  /** Bounded parallel segment fetches (default 6). */
  concurrency?: number;
  onProgress?: (done: number, total: number) => void;
}

export interface HlsCaptureOptions {
  /** 'highest' (default) or 'lowest' bandwidth, or a target height (e.g. 720). */
  quality?: 'highest' | 'lowest' | number;
  /** Refuse once the running assembled size would exceed this (bytes). */
  maxBytes?: number;
  /** Extract just the audio track as `.m4a` (#204). Only the demuxed case (a
   *  separate audio rendition) is supported — a single-muxed variant (MPEG-TS or
   *  audio inside the video fMP4) has no separable track and is refused. */
  audioOnly?: boolean;
}

export interface HlsCaptureResult {
  bytes: Uint8Array;
  ext: 'ts' | 'mp4' | 'aac' | 'm4a';
  mime: string;
  variant?: HlsVariant;
  muxedAudio?: boolean;
  segmentCount: number;
  durationSec: number;
}

const DRM_KEYFORMATS = /widevine|playready|fairplay|com\.apple\.streamingkeydelivery|urn:uuid/i;

/** Splits an `#EXT…:a=1,b="x,y"` attribute list, respecting quoted commas. */
function parseAttributes(list: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(list))) {
    out[m[1]] = m[2].startsWith('"') ? m[2].slice(1, -1) : m[2];
  }
  return out;
}

export function isMasterPlaylist(text: string): boolean {
  return /^#EXT-X-STREAM-INF:/m.test(text);
}

/** Parses a master playlist into its variant streams, absolute-resolved. */
export function parseMaster(text: string, baseUrl: string): HlsVariant[] {
  const lines = text.split(/\r?\n/);
  const variants: HlsVariant[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
    let uri = '';
    for (let j = i + 1; j < lines.length; j++) {
      const cand = lines[j].trim();
      if (cand && !cand.startsWith('#')) {
        uri = cand;
        i = j;
        break;
      }
    }
    if (!uri) continue;
    const res = attrs.RESOLUTION?.match(/(\d+)x(\d+)/);
    variants.push({
      uri: new URL(uri, baseUrl).href,
      bandwidth: Number(attrs['AVERAGE-BANDWIDTH'] || attrs.BANDWIDTH || 0),
      resolution: res ? { width: Number(res[1]), height: Number(res[2]) } : undefined,
      codecs: attrs.CODECS,
      name: attrs.NAME,
      audioGroup: attrs.AUDIO || undefined,
    });
  }
  return variants;
}

/** Parses `#EXT-X-MEDIA:TYPE=AUDIO` renditions from a master playlist,
 *  absolute-resolving each URI. Non-audio media (subtitles, closed captions) is
 *  ignored — only audio can be muxed back into the video. */
export function parseAudioRenditions(text: string, baseUrl: string): HlsAudioRendition[] {
  const out: HlsAudioRendition[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    const a = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
    if (a.TYPE !== 'AUDIO') continue;
    out.push({
      groupId: a['GROUP-ID'] ?? '',
      name: a.NAME || undefined,
      language: a.LANGUAGE || undefined,
      isDefault: a.DEFAULT === 'YES',
      uri: a.URI ? new URL(a.URI, baseUrl).href : undefined,
    });
  }
  return out;
}

/** Picks the variant matching the quality preference. */
export function selectVariant(variants: HlsVariant[], quality: HlsCaptureOptions['quality'] = 'highest'): HlsVariant {
  if (!variants.length) throw new HlsError('no-variants', 'Master playlist had no variant streams.');
  const byBandwidth = [...variants].sort((a, b) => a.bandwidth - b.bandwidth);
  if (quality === 'lowest') return byBandwidth[0];
  if (typeof quality === 'number') {
    const withHeight = variants.filter((v) => v.resolution);
    if (withHeight.length) {
      return withHeight.sort(
        (a, b) =>
          Math.abs(a.resolution!.height - quality) - Math.abs(b.resolution!.height - quality) ||
          b.bandwidth - a.bandwidth,
      )[0];
    }
  }
  return byBandwidth[byBandwidth.length - 1];
}

/** Picks the audio rendition for a video variant's AUDIO group: the DEFAULT one,
 *  else the first with a URI. Returns undefined when the variant names no group,
 *  no rendition matches, or none carries a URI (audio is muxed into the variant). */
export function selectAudioRendition(
  renditions: HlsAudioRendition[],
  variant: HlsVariant,
): HlsAudioRendition | undefined {
  if (!variant.audioGroup) return undefined;
  const group = renditions.filter((r) => r.groupId === variant.audioGroup && r.uri);
  if (!group.length) return undefined;
  return group.find((r) => r.isDefault) ?? group[0];
}

function parseByteRange(value: string, prevEnd: number): HlsByteRange {
  const [len, off] = value.split('@');
  const length = Number(len);
  const offset = off !== undefined ? Number(off) : prevEnd;
  return { length, offset };
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

/** Parses a media playlist: segments (with carried-forward keys + byte ranges),
 *  the optional fMP4 init segment, and live/VOD + duration metadata. */
export function parseMediaPlaylist(text: string, baseUrl: string): HlsMediaPlaylist {
  const lines = text.split(/\r?\n/);
  const segments: HlsSegment[] = [];
  let seq = 0;
  let seqSet = false;
  let currentKey: HlsKey | undefined;
  let pendingDuration = 0;
  let pendingByteRange: HlsByteRange | undefined;
  let lastByteEnd = 0;
  let initUri: string | undefined;
  let initByteRange: HlsByteRange | undefined;
  let init: HlsInit | undefined;
  let isLive = true;
  let targetDuration = 0;
  let totalDuration = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        seq = Number(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length));
        seqSet = true;
      } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
        targetDuration = Number(line.slice('#EXT-X-TARGETDURATION:'.length));
      } else if (line.startsWith('#EXTINF:')) {
        pendingDuration = parseFloat(line.slice('#EXTINF:'.length));
      } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
        pendingByteRange = parseByteRange(line.slice('#EXT-X-BYTERANGE:'.length), lastByteEnd);
      } else if (line.startsWith('#EXT-X-KEY:')) {
        const a = parseAttributes(line.slice('#EXT-X-KEY:'.length));
        currentKey =
          a.METHOD === 'NONE'
            ? undefined
            : {
                method: a.METHOD,
                uri: a.URI ? new URL(a.URI, baseUrl).href : undefined,
                iv: a.IV ? hexToBytes(a.IV) : undefined,
                keyformat: a.KEYFORMAT,
              };
      } else if (line.startsWith('#EXT-X-MAP:')) {
        const a = parseAttributes(line.slice('#EXT-X-MAP:'.length));
        if (a.URI) initUri = new URL(a.URI, baseUrl).href;
        initByteRange = a.BYTERANGE ? parseByteRange(a.BYTERANGE, 0) : undefined;
        if (a.URI && initUri) init = { uri: initUri, byteRange: initByteRange, key: currentKey };
      } else if (line.startsWith('#EXT-X-ENDLIST')) {
        isLive = false;
      }
      continue;
    }
    const segment: HlsSegment = {
      uri: new URL(line, baseUrl).href,
      duration: pendingDuration,
      seq: seqSet ? seq : segments.length,
      key: currentKey,
      byteRange: pendingByteRange,
      init,
    };
    segments.push(segment);
    totalDuration += pendingDuration || 0;
    if (pendingByteRange) lastByteEnd = pendingByteRange.offset + pendingByteRange.length;
    seq += 1;
    pendingDuration = 0;
    pendingByteRange = undefined;
  }

  return { segments, initUri, initByteRange, isLive, targetDuration, totalDuration };
}

/** 16-byte big-endian IV from a media sequence number (HLS default when the
 *  EXT-X-KEY carries no explicit IV). */
export function ivFromSequence(seq: number): Uint8Array {
  const iv = new Uint8Array(16);
  new DataView(iv.buffer).setUint32(12, seq >>> 0, false);
  return iv;
}

function guessContainer(segUri: string, hasInit: boolean): HlsCaptureResult['ext'] {
  if (hasInit) return 'mp4';
  const path = segUri.split('?')[0].toLowerCase();
  if (path.endsWith('.m4s') || path.endsWith('.mp4')) return 'mp4';
  if (path.endsWith('.m4a')) return 'm4a';
  if (path.endsWith('.aac')) return 'aac';
  return 'ts';
}

const VIDEO_CODEC = /(?:^|[,.\s])(?:avc1|avc3|hvc1|hev1|vp0?9|av01|dvh1|dvhe|mp4v)/i;

/**
 * Whether the SELECTED media playlist is itself the audio — i.e. the whole
 * stream is audio, with no separate video to demux from. Used so an audio-only
 * request on such a stream captures directly instead of demanding a distinct
 * `#EXT-X-MEDIA:TYPE=AUDIO` rendition. Conservative: only says yes when it can
 * confirm there is no video (an audio-only master variant, or a bare `.aac`/`.m4a`
 * media playlist), never for an ambiguous `.ts`/fMP4 playlist that might carry video.
 */
function mediaPlaylistIsAudioOnly(variant: HlsVariant | undefined, ext: HlsCaptureResult['ext']): boolean {
  if (variant) {
    if (variant.resolution) return false;
    if (variant.codecs) return !VIDEO_CODEC.test(variant.codecs);
    return false;
  }
  return ext === 'aac' || ext === 'm4a';
}

const MIME: Record<HlsCaptureResult['ext'], string> = {
  ts: 'video/mp2t',
  mp4: 'video/mp4',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
};

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/**
 * Guards against DRM / unsupported encryption before any bytes are fetched.
 * Throws HlsError; returns cleanly for plain AES-128 or clear content.
 */
export function assertDownloadable(pl: HlsMediaPlaylist): void {
  if (pl.isLive) throw new HlsError('live', 'This is a live stream (no end) — there is no single file to save.');
  if (!pl.segments.length) throw new HlsError('empty', 'Playlist contained no media segments.');
  for (const k of pl.segments.flatMap((seg) => [seg.key, seg.init?.key])) {
    if (!k) continue;
    if (k.keyformat && DRM_KEYFORMATS.test(k.keyformat)) {
      throw new HlsError('drm', 'This stream is DRM-protected and cannot be captured.');
    }
    if (k.method === 'SAMPLE-AES') {
      throw new HlsError('sample-aes', 'SAMPLE-AES encryption is not supported.');
    }
    if (k.method !== 'AES-128') {
      throw new HlsError('unsupported-key', `Unsupported encryption method: ${k.method}.`);
    }
    if (!k.uri) {
      throw new HlsError('unsupported-key', 'AES-128 segment is missing its key URI.');
    }
  }
}

/** Shared byte budget across a capture's tracks; fetchTrack throws too-large when
 *  the running total exceeds `max`. */
interface FetchBudget {
  used: number;
  max?: number;
}

/**
 * Fetches ONE track — the fMP4 init segment (if any) plus every media segment,
 * in order, decrypting AES-128 as needed — and returns them separately (the
 * MuxTrack shape). `onSegment` fires once per completed segment so the caller can
 * report combined progress; `budget` accumulates bytes across tracks.
 */
async function fetchTrack(
  playlist: HlsMediaPlaylist,
  deps: HlsDeps,
  onSegment: () => void,
  budget: FetchBudget,
): Promise<{ init?: Uint8Array; segments: Uint8Array[] }> {
  const fetchBytesOrFail = async (uri: string, range?: HlsByteRange): Promise<Uint8Array> => {
    try {
      return await deps.fetchBytes(uri, range);
    } catch (e) {
      if (e instanceof HlsError) throw e;
      if (e instanceof StreamTooLargeError) throw new HlsError('too-large', e.message);
      throw new HlsError('fetch-failed', e instanceof Error ? e.message : `Could not fetch ${uri}.`);
    }
  };

  const keyCache = new Map<string, Promise<Uint8Array>>();
  const getKey = (keyUri: string): Promise<Uint8Array> => {
    let p = keyCache.get(keyUri);
    if (!p) {
      p = fetchBytesOrFail(keyUri).then((b) => {
        if (b.length !== 16) throw new HlsError('fetch-failed', 'AES-128 key was not 16 bytes.');
        return b;
      });
      keyCache.set(keyUri, p);
    }
    return p;
  };

  const total = playlist.segments.length;
  const parts: Uint8Array[] = new Array(total);
  let cursor = 0;
  const cancelled = { flag: false };

  const fetchPart = async (part: HlsInit, seq: number): Promise<Uint8Array> => {
    const raw = await fetchBytesOrFail(part.uri, part.byteRange);
    if (!part.key || part.key.method !== 'AES-128' || !part.key.uri) return raw;
    const key = await getKey(part.key.uri);
    return deps.decrypt(key, part.key.iv ?? ivFromSequence(seq), raw);
  };

  // An MP4 has room for one init segment. Differing ones (ads cut into a video)
  // would save a file that plays wrongly, so check them before the media.
  let init: Uint8Array | undefined;
  const seenInits = new Set<string>();
  for (const seg of playlist.segments) {
    if (!seg.init) continue;
    const id = `${seg.init.uri} ${seg.init.byteRange?.offset} ${seg.init.byteRange?.length}`;
    if (seenInits.has(id)) continue;
    seenInits.add(id);
    const bytes = await fetchPart(seg.init, seg.seq);
    if (init && !sameBytes(init, bytes)) {
      throw new HlsError('multi-part', 'This stream joins several separately encoded parts.');
    }
    init ??= bytes;
  }
  if (init) {
    budget.used += init.length;
    if (budget.max && budget.used > budget.max) {
      throw new HlsError('too-large', 'Stream exceeds the maximum capture size.');
    }
  }

  const worker = async (): Promise<void> => {
    while (cursor < total) {
      if (cancelled.flag) return;
      const i = cursor++;
      let bytes: Uint8Array;
      try {
        bytes = await fetchPart(playlist.segments[i], playlist.segments[i].seq);
      } catch (e) {
        cancelled.flag = true;
        throw e;
      }
      parts[i] = bytes;
      budget.used += bytes.length;
      if (budget.max && budget.used > budget.max) {
        cancelled.flag = true;
        throw new HlsError('too-large', 'Stream exceeds the maximum capture size.');
      }
      onSegment();
    }
  };

  const limit = Math.max(1, deps.concurrency ?? 6);
  await Promise.all(Array.from({ length: Math.min(limit, total) }, worker));

  return { init, segments: parts };
}

/**
 * Full capture: master/media URL → assembled file bytes. Fetches the media
 * playlist (resolving a master first), refuses live/DRM, then downloads the init
 * + every segment in order (bounded concurrency), decrypting AES-128 as needed.
 * When the master advertises a separate (demuxed) audio rendition, its track is
 * fetched too and muxed with the video into one `.mp4`; see the file header.
 */
export async function captureHls(
  url: string,
  deps: HlsDeps,
  opts: HlsCaptureOptions = {},
): Promise<HlsCaptureResult> {
  const gd: HlsDeps = {
    ...deps,
    fetchText: (u) => (assertSafeCaptureUrl(u), deps.fetchText(u)),
    fetchBytes: (u, r) => (assertSafeCaptureUrl(u), deps.fetchBytes(u, r)),
  };
  const rootText = await gd.fetchText(url);

  let mediaUrl = url;
  let variant: HlsVariant | undefined;
  let audioRendition: HlsAudioRendition | undefined;
  if (isMasterPlaylist(rootText)) {
    const variants = parseMaster(rootText, url);
    variant = selectVariant(variants, opts.quality);
    mediaUrl = variant.uri;
    const audioVariant = opts.audioOnly ? selectVariant(variants, 'highest') : variant;
    audioRendition = selectAudioRendition(parseAudioRenditions(rootText, url), audioVariant);
  }

  const mediaText = mediaUrl === url && !variant ? rootText : await gd.fetchText(mediaUrl);
  const playlist = parseMediaPlaylist(mediaText, mediaUrl);
  assertDownloadable(playlist);

  if (opts.audioOnly && !audioRendition?.uri) {
    const ext0 = guessContainer(playlist.segments[0]?.uri ?? '', !!playlist.initUri);
    if (!mediaPlaylistIsAudioOnly(variant, ext0)) {
      throw new HlsError('audio-unavailable', 'This stream has no separate audio track to extract as audio-only.');
    }
  } else if (opts.audioOnly && audioRendition?.uri) {
    const audioText = await gd.fetchText(audioRendition.uri);
    const audioPlaylist = parseMediaPlaylist(audioText, audioRendition.uri);
    assertDownloadable(audioPlaylist);
    if (!audioPlaylist.initUri) {
      throw new HlsError('demuxed-unsupported', 'This stream delivers audio in a format that can’t be extracted.');
    }
    const totalA = audioPlaylist.segments.length;
    let doneA = 0;
    const onSegmentA = (): void => deps.onProgress?.(++doneA, totalA);
    const budgetA: FetchBudget = { used: 0, max: opts.maxBytes };
    const audioTrack = await fetchTrack(audioPlaylist, gd, onSegmentA, budgetA);
    let m4a: Uint8Array;
    try {
      m4a = muxAudioOnly({ init: audioTrack.init!, segments: audioTrack.segments });
    } catch {
      throw new HlsError('demuxed-unsupported', 'Could not extract this stream’s audio track.');
    }
    if (!m4a.length) throw new HlsError('empty', 'Nothing was downloaded from the stream.');
    return {
      bytes: m4a,
      ext: 'm4a',
      mime: MIME.m4a,
      variant,
      muxedAudio: false,
      segmentCount: totalA,
      durationSec: Math.round(audioPlaylist.totalDuration),
    };
  }

  if (audioRendition?.uri) {
    const audioText = await gd.fetchText(audioRendition.uri);
    const audioPlaylist = parseMediaPlaylist(audioText, audioRendition.uri);
    assertDownloadable(audioPlaylist);

    if (!playlist.initUri || !audioPlaylist.initUri) {
      throw new HlsError(
        'demuxed-unsupported',
        'This stream delivers audio separately in a format that can’t be combined.',
      );
    }

    const totalSegs = playlist.segments.length + audioPlaylist.segments.length;
    let doneSegs = 0;
    const onSegment = (): void => deps.onProgress?.(++doneSegs, totalSegs);
    const budget: FetchBudget = { used: 0, max: opts.maxBytes };

    const videoTrack = await fetchTrack(playlist, gd, onSegment, budget);
    const audioTrack = await fetchTrack(audioPlaylist, gd, onSegment, budget);

    let muxed: Uint8Array;
    try {
      muxed = muxTracks(
        { init: videoTrack.init!, segments: videoTrack.segments },
        { init: audioTrack.init!, segments: audioTrack.segments },
      );
    } catch {
      throw new HlsError('demuxed-unsupported', 'Could not combine this stream’s audio and video.');
    }
    if (!muxed.length) throw new HlsError('empty', 'Nothing was downloaded from the stream.');

    return {
      bytes: muxed,
      ext: 'mp4',
      mime: MIME.mp4,
      variant,
      muxedAudio: true,
      segmentCount: playlist.segments.length,
      durationSec: Math.round(playlist.totalDuration),
    };
  }

  const ext = guessContainer(playlist.segments[0].uri, !!playlist.initUri);
  const total = playlist.segments.length;
  let done = 0;
  const onSegment = (): void => deps.onProgress?.(++done, total);
  const budget: FetchBudget = { used: 0, max: opts.maxBytes };

  const track = await fetchTrack(playlist, gd, onSegment, budget);
  const chunks: Uint8Array[] = track.init ? [track.init] : [];
  for (const seg of track.segments) chunks.push(seg);
  const bytes = concat(chunks);
  if (!bytes.length) throw new HlsError('empty', 'Nothing was downloaded from the stream.');

  return {
    bytes,
    ext,
    mime: MIME[ext],
    variant,
    segmentCount: total,
    durationSec: Math.round(playlist.totalDuration),
  };
}
