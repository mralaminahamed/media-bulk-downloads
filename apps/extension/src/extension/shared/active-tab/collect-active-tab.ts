import { ImageInfo, PageFix, PageType } from '@mbd/core/types';
import { isInjectableUrl } from '@/extension/shared/injectable-url';

const RELOAD_TIMEOUT_MS = 20_000;

/** The page's content script can't be reached, and the user can fix it. */
export class PageAccessError extends Error {
  constructor(message: string, readonly fix: PageFix) {
    super(message);
    this.name = 'PageAccessError';
  }
}

async function explainUnreachable(url: string | undefined, raw: string): Promise<Error> {
  if (!url) return new Error(raw);
  if (!isInjectableUrl(url) || !/^https?:/i.test(url)) {
    return new Error("The browser doesn't let extensions read this kind of page.");
  }
  const { protocol, hostname } = new URL(url);
  const allowed = await chrome.permissions.contains({ origins: [`${protocol}//${hostname}/*`] }).catch(() => true);
  return allowed
    ? new PageAccessError(
        "The extension isn't running in this tab yet. Reload the tab to start it. If this message comes back, the browser doesn't let extensions read this page.",
        'reload',
      )
    : new PageAccessError("The extension doesn't have permission to read websites. Allow access to find media here.", 'allow');
}

/** Reloads the active tab, resolving once it has loaded (or after a time limit). */
export async function reloadActiveTab(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = tab?.id;
  if (tabId == null) return;
  await new Promise<void>((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    };
    const onUpdated = (id: number, change: { status?: string }): void => {
      if (id === tabId && change.status === 'complete') finish();
    };
    const timer = setTimeout(finish, RELOAD_TIMEOUT_MS);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.reload(tabId).catch(finish);
  });
}

/**
 * Collects images from the active tab by messaging its content script.
 * Used by the popup surface (which lives outside the page).
 */
export async function collectFromActiveTab(): Promise<ImageInfo[]> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error('No active tab found.');
  }

  return new Promise<ImageInfo[]>((resolve, reject) => {
    chrome.tabs.sendMessage(tab.id as number, 'GET_IMAGES', (images: ImageInfo[]) => {
      if (chrome.runtime.lastError) {
        void explainUnreachable(tab.url, chrome.runtime.lastError.message || 'unknown error').then(reject);
        return;
      }
      resolve(Array.isArray(images) ? images : []);
    });
  });
}

/**
 * Classifies the active tab's page type by messaging its content script.
 * Used to seed the popup's filter defaults (opt-in `smartPageDefaults`
 * setting). Unlike `collectFromActiveTab`, this never rejects — any failure
 * (no tab, no content script, runtime error) quietly resolves 'unknown' so a
 * classification hiccup never blocks or errors the scan it primes.
 */
export function getPageType(): Promise<PageType> {
  return new Promise((resolve) => {
    if (!chrome?.tabs?.query) return resolve('unknown');
    try {
      chrome.tabs
        .query({ active: true, currentWindow: true })
        .then(([tab]) => {
          if (!tab?.id) return resolve('unknown');
          chrome.tabs.sendMessage(tab.id, 'GET_PAGE_TYPE', (pt: PageType) => {
            if (chrome.runtime.lastError) return resolve('unknown');
            resolve(pt ?? 'unknown');
          });
        })
        .catch(() => resolve('unknown'));
    } catch {
      resolve('unknown');
    }
  });
}
