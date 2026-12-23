import type { MediaJob, MediaJobResult } from '@mbd/core/types';

/** Run a job where image bytes can be fetched and published; null when it failed. */
export type RunMediaJob = <K extends MediaJob['kind']>(
  job: Extract<MediaJob, { kind: K }>,
  /** For hosts that run in the background page; Chrome's offscreen document
   *  broadcasts CAPTURE_PROGRESS itself. */
  onProgress?: (done: number, total: number) => void,
) => Promise<MediaJobResult[K] | null>;

/** Firefox and Safari: the background page can do the work itself. */
export const runMediaJobInProcess: RunMediaJob = (job, onProgress = () => {}) =>
  import('@/extension/capture/media-jobs').then((m) => m.runMediaJob(job, onProgress));
