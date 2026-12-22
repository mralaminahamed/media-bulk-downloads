import { useCallback, useEffect, useState } from 'react';
import { FOLDER_META_KEY, loadFolderMeta, type FolderMeta } from '@mbd/storage/folder-index';

/** The stored folder summary, kept current while mounted. */
export function useFolderMeta(): { meta: FolderMeta | undefined; reload: () => Promise<void> } {
  const [meta, setMeta] = useState<FolderMeta>();
  const reload = useCallback(async () => setMeta(await loadFolderMeta()), []);
  useEffect(() => {
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes[FOLDER_META_KEY]) void reload();
    };
    chrome.storage.onChanged.addListener(onChanged);
    void loadFolderMeta().then(setMeta);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, [reload]);
  return { meta, reload };
}
