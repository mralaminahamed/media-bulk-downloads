import { isExtensionPage } from '@/extension/folder/is-extension-page';
import { useFolderMeta } from '@/extension/folder/useFolderMeta';
import { sendRuntimeMessage } from '@/extension/popup/utils';

/** Opens the folder page, and says which folder downloads are compared with. */
export function FolderCheckRow() {
  const { meta } = useFolderMeta();
  return (
    <div className="mbd:flex mbd:items-center mbd:justify-between mbd:gap-3 mbd:pb-1.5">
      <p className="mbd:min-w-0 mbd:text-[11px] mbd:leading-relaxed mbd:text-(--ink-3)">
        {meta
          ? `Also skips images identical to a file in ${isExtensionPage() ? `“${meta.name}”` : 'the folder you chose'}.`
          : 'Can also compare images with the files in a folder you choose.'}
      </p>
      <button
        type="button"
        className="btn btn-ghost btn-sm mbd:shrink-0"
        onClick={() => sendRuntimeMessage({ type: 'OPEN_FOLDER_PAGE' })}
      >
        {!meta ? 'Choose folder' : meta.needsReconnect ? 'Reconnect folder' : 'Manage folder'}
      </button>
    </div>
  );
}
