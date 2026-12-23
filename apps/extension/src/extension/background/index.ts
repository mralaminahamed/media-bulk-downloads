import { ChromeMessage, SettingsData } from '@mbd/core/types';
import { withDefaults } from '@mbd/storage/settings';
import { EXCLUDED_KEY } from '@mbd/storage/excluded';
import { markSaveAsPromptSeen } from '@mbd/storage/save-as-hint';
import { persistStorage, syncStores } from '@mbd/storage/sync';
import { RETRY_ALARM, initQueueDispatcher, pump, reconcileQueue } from '@/extension/background/download/download-queue';
import {
  currentSettings, excludedReady, settingsReady,
  loadSettings, reloadExcluded, resolveSettingsGate, setCurrentSettings, setApplySettingsHook,
} from '@/extension/background/state';
import { QUEUE_KEY, loadQueue, type QueueState } from '@mbd/storage/download-queue';
import {
  applySettings, updateTabBadge, updateTabActionMode, updateAllTabsBadges, BADGE_COLOR, setDownloadFailedCount,
} from '@/extension/background/badge';
import { snifferByTab } from '@/extension/background/sniffer-store';
import { setupContextMenus } from '@/extension/background/context-menu';
import { onCommand, onContextMenuClick } from '@/extension/background/commands';
import { messageRouter, broadcastSettings, type SendResponse } from '@/extension/background/message-router';
import { platform } from '@/extension/platform';

setApplySettingsHook(applySettings);

void persistStorage();
void syncStores();

chrome.contextMenus?.onClicked.addListener(onContextMenuClick);
chrome.commands?.onCommand.addListener(onCommand);
chrome.runtime.onStartup?.addListener(setupContextMenus);

chrome.runtime.onInstalled.addListener(() => {
  loadSettings();
  setupContextMenus();
});

if (chrome.storage?.sync) {
  loadSettings();
}

initQueueDispatcher({
  getConcurrency: () => currentSettings.downloadConcurrency,
  getSaveAs: () => currentSettings.saveAs,
});
chrome.runtime.onStartup?.addListener(() => {
  void reconcileQueue();
});
void settingsReady.then(() => reconcileQueue()).catch(() => {});
chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === RETRY_ALARM) void settingsReady.then(() => pump());
});

// Seed the failed-download alert badge from the persisted queue on wake, so a
// failure that happened while the SW was asleep is shown without waiting for the
// next queue change.
void loadQueue().then((q) => setDownloadFailedCount(q.items.filter((i) => i.status === 'failed').length)).catch(() => {});

platform.downloader.onChanged((change) => {
  if (change.error === 'USER_CANCELED') void markSaveAsPromptSeen();
});

chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === 'sync' && changes.settings) {
    const next = withDefaults(changes.settings.newValue as Partial<SettingsData>);
    setCurrentSettings(next);
    applySettings();
    resolveSettingsGate();
    broadcastSettings(next);
  } else if (namespace === 'local' && changes[EXCLUDED_KEY]) {
    reloadExcluded();
    if (currentSettings.showImageCount) void excludedReady.then(() => updateAllTabsBadges());
  } else if (namespace === 'local' && changes[QUEUE_KEY]) {
    const q = changes[QUEUE_KEY].newValue as QueueState | undefined;
    const failed = Array.isArray(q?.items) ? q.items.filter((i) => i.status === 'failed').length : 0;
    setDownloadFailedCount(failed);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  snifferByTab.delete(tabId);
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  if (currentSettings.showImageCount) {
    updateTabBadge(activeInfo.tabId);
  }
  chrome.tabs.get(activeInfo.tabId, (tab) => {
    if (chrome.runtime.lastError || !tab?.id) return;
    updateTabActionMode(tab.id, tab.url);
  });
});

/** No bubble in this tab (opened before install, or no site access): show the popup,
 *  which says how to fix it. Where openPopup is refused, the next click opens it. */
async function openPopupInstead(tabId: number): Promise<void> {
  try {
    await chrome.action.setPopup({ tabId, popup: 'popup.html' });
    await chrome.action.openPopup();
  } catch { /* the popup is set, so the next click opens it */ }
}

chrome.action.onClicked.addListener((tab) => {
  const tabId = tab.id;
  if (!tabId) return;
  chrome.tabs.sendMessage(tabId, 'TOGGLE_BUBBLE', () => {
    if (chrome.runtime.lastError) void openPopupInstead(tabId);
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) snifferByTab.delete(tabId);

  if (changeInfo.status === 'complete' || changeInfo.url) {
    updateTabActionMode(tabId, tab.url);
  }

  if (!currentSettings.showImageCount) {
    return;
  }

  if (changeInfo.status === 'complete' && tab.url) {
    updateTabBadge(tabId);
  } else if (changeInfo.status === 'loading') {
    chrome.action.setBadgeText({ text: '...', tabId });
    chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR, tabId });
  }
});

chrome.runtime.onMessage.addListener(
  (message: ChromeMessage, sender: chrome.runtime.MessageSender, sendResponse: SendResponse) => {
    if (typeof message !== 'object' || message === null) return false;
    const handler = messageRouter[message.type];
    if (!handler) return false;
    return (handler as (m: ChromeMessage, s: chrome.runtime.MessageSender, r: SendResponse) => boolean | void)(
      message,
      sender,
      sendResponse,
    );
  },
);

export { DEFAULT_SETTINGS } from '@mbd/storage/settings';
export { sanitizePathSegment } from '@mbd/core/collection/paths';
export { buildDownloadFilename, extensionForType, originalNameFromUrl } from '@mbd/core/collection/download-name';
export { loadSettings } from '@/extension/background/state';
export { isInjectableUrl } from '@/extension/shared/injectable-url';
export { updateTabBadge } from '@/extension/background/badge';
export { downloadStatusMessage, notifyBatchDone } from '@/extension/background/download/downloads';
export { enqueueMedia, buildEnqueueEntries } from '@/extension/background/download/enqueue-media';
export { resolveOriginalsBatch, storeSniffedMedia } from '@/extension/background/sniffer-store';
export { setupContextMenus, mediaFromContext } from '@/extension/background/context-menu';
