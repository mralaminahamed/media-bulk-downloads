import { Dispatch, RefObject, SetStateAction, useCallback, useRef, useState } from 'react';
import { AppState, FilterOptions, ImageInfo, SettingsData } from '@mbd/core/types';
import { filterImagesBySettings, applyToolbarFilters, filterExcluded, isPendingOrStream, ExcludedMatchers } from '@mbd/core/collection/filters';
import { markNearDuplicates, DedupInput, DEFAULT_NEAR_DUP_THRESHOLD } from '@mbd/core/collection/phash';
import { askBackground, mapWithConcurrency } from '@/extension/popup/utils';

/** How many images to hash at once. Matches the size-enrichment cap so a
 *  dedup pass doesn't fire hundreds of simultaneous requests. */
const HASH_CONCURRENCY = 6;

export interface NearDuplicateProgress {
  done: number;
  total: number;
}

export interface UseNearDuplicatesParams {
  rawImagesRef: RefObject<ImageInfo[]>;
  settingsRef: RefObject<SettingsData>;
  excludedRef: RefObject<ExcludedMatchers>;
  filtersRef: RefObject<FilterOptions>;
  isDownloaded: (item: ImageInfo) => boolean;
  setState: Dispatch<SetStateAction<AppState>>;
}

export interface UseNearDuplicatesResult {
  running: boolean;
  progress: NearDuplicateProgress | null;
  /** Runs one on-demand near-duplicate pass over the eligible image set. No-op
   *  while a pass is already running or when fewer than two candidates exist. */
  run: () => Promise<void>;
  /** Aborts an in-flight pass; its partial results are discarded (nothing marked). */
  cancel: () => void;
}

/** A real, fetchable image file worth hashing — not base64, not a pending/stream
 *  placeholder, and an http(s) URL the popup can fetch (blob:/data: are out). */
function isHashCandidate(img: ImageInfo): boolean {
  return img.kind === 'image' && !img.isBase64 && !isPendingOrStream(img) && /^https?:/i.test(img.src);
}

/**
 * On-demand perceptual-hash near-duplicate pass (#198). Has the background hash
 * each eligible image, clusters them by Hamming distance, and marks every non-keeper `nearDuplicate` so the default `duplicateState` filter
 * hides it from the grid, ZIP, download, and select-all at once. Non-destructive:
 * marks live on the items and are reversed by a stricter re-run or shown via the
 * filter. Modelled on `enrichImageSizes` — a generation guard discards a pass that
 * a rescan/re-run superseded.
 */
export function useNearDuplicates({
  rawImagesRef,
  settingsRef,
  excludedRef,
  filtersRef,
  isDownloaded,
  setState,
}: UseNearDuplicatesParams): UseNearDuplicatesResult {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<NearDuplicateProgress | null>(null);
  const genRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const run = useCallback(async (): Promise<void> => {
    if (running) return;
    const generation = ++genRef.current;
    const startSrcs = new Set(rawImagesRef.current.map((i) => i.src));

    const eligible = filterExcluded(filterImagesBySettings(rawImagesRef.current, settingsRef.current), excludedRef.current);
    const targets = eligible.filter(isHashCandidate);
    if (targets.length < 2) {
      setState((prev) => ({ ...prev, status: 'Need at least two comparable images to find near-duplicates.' }));
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setProgress({ done: 0, total: targets.length });

    const hashes = new Map<string, string>();
    let processed = 0;
    const cancelled = new Promise<void>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(), { once: true });
    });

    try {
      const hashAll = mapWithConcurrency(targets, HASH_CONCURRENCY, async (img): Promise<void> => {
        if (controller.signal.aborted) return;
        const pHash = img.pHash ?? (await askBackground<string | null>({ type: 'HASH_IMAGE', src: img.src }));
        if (pHash) hashes.set(img.src, pHash);
        if (!controller.signal.aborted) setProgress({ done: ++processed, total: targets.length });
      });
      await Promise.race([hashAll, cancelled]);
    } finally {
      abortRef.current = null;
      setRunning(false);
      setProgress(null);
    }

    const now = rawImagesRef.current;
    const sameSrcSet = now.length === startSrcs.size && now.every((i) => startSrcs.has(i.src));
    if (generation !== genRef.current || controller.signal.aborted || !sameSrcSet) return;

    if (hashes.size < 2) {
      setState((prev) => ({ ...prev, status: 'Couldn’t read enough of these images to compare them.' }));
      return;
    }

    const inputs: DedupInput[] = targets.flatMap((img) => {
      const pHash = hashes.get(img.src);
      return pHash ? [{ mediaKey: img.src, pHash, width: img.width, height: img.height, fileSize: img.fileSize }] : [];
    });
    const threshold = settingsRef.current.nearDuplicateThreshold ?? DEFAULT_NEAR_DUP_THRESHOLD;
    const marks = markNearDuplicates(inputs, threshold);

    const applyMark = (img: ImageInfo): ImageInfo => {
      const pHash = hashes.get(img.src) ?? img.pHash;
      const mark = marks.get(img.src);
      if (!mark && !img.nearDuplicate && !img.duplicateGroupId && pHash === img.pHash) return img;
      return { ...img, pHash, nearDuplicate: mark ? mark.nearDuplicate : false, duplicateGroupId: mark?.duplicateGroupId };
    };

    rawImagesRef.current = rawImagesRef.current.map(applyMark);
    const dupCount = [...marks.values()].filter((m) => m.nearDuplicate).length;
    setState((prev) => {
      const eligibleNow = filterExcluded(filterImagesBySettings(rawImagesRef.current, settingsRef.current), excludedRef.current);
      return {
        ...prev,
        images: eligibleNow,
        filteredImages: applyToolbarFilters(eligibleNow, filtersRef.current, isDownloaded),
        status: dupCount ? `Found ${dupCount} near-duplicate${dupCount === 1 ? '' : 's'}.` : 'No near-duplicates found.',
      };
    });
  }, [running, rawImagesRef, settingsRef, excludedRef, filtersRef, isDownloaded, setState]);

  return { running, progress, run, cancel };
}
