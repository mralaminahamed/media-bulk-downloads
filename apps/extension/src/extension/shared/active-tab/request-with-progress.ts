import type { CaptureProgressMessage, ChromeMessage } from '@mbd/core/types';

/**
 * A unique id for one long job. Deliberately NOT crypto.randomUUID — that is
 * secure-context-only, and this helper also runs in the on-page bubble (a content
 * script) on plain http pages where randomUUID is undefined. A timestamp + random
 * suffix is unique enough to disambiguate concurrent captures.
 */
export const newCaptureRunId = (): string =>
  `cap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Ask the background to run a long job and relay its CAPTURE_PROGRESS broadcasts
 * while it runs. The job continues even if the popup closes before this resolves.
 * Resolves to undefined when the background gave no answer.
 */
export function requestWithProgress<R>(
  build: (runId: string) => ChromeMessage,
  onProgress: (done: number, total: number) => void,
): Promise<R | undefined> {
  return new Promise((resolve) => {
    const runId = newCaptureRunId();
    const listener = (msg: unknown): void => {
      const p = msg as CaptureProgressMessage;
      if (p && p.type === 'CAPTURE_PROGRESS' && p.runId === runId) onProgress(p.done, p.total);
    };
    const finish = (response?: R): void => {
      chrome.runtime.onMessage.removeListener(listener);
      resolve(response);
    };
    chrome.runtime.onMessage.addListener(listener);
    try {
      chrome.runtime.sendMessage(build(runId), (response?: R) => {
        void chrome.runtime.lastError;
        finish(response);
      });
    } catch {
      finish();
    }
  });
}
