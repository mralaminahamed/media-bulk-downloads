import { useRef, useState } from 'react';
import { loadFolderHandle, loadFolderMeta } from '@mbd/storage/folder-index';
import { BrandMark } from '@/extension/components/BrandMark';
import { filesFromInput, requestRead, scanFolder, walkFolder } from '@/extension/folder/scan';
import { useFolderMeta } from '@/extension/folder/useFolderMeta';

type PickerWindow = Window & { showDirectoryPicker?: (o: { mode: 'read' }) => Promise<FileSystemDirectoryHandle> };

const images = (n: number) => `${n.toLocaleString()} image${n === 1 ? '' : 's'}`;

/**
 * Where the user picks the folder that downloads are compared with. It is a page in
 * its own tab because a file picker can close the popup, and because the on-page
 * bubble runs on the website's origin and cannot reach the extension's IndexedDB.
 */
export function FolderPage() {
  const { meta, reload } = useFolderMeta();
  const [progress, setProgress] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const scan = useRef<AbortController | null>(null);
  const status = useRef<HTMLParagraphElement>(null);

  /** Announce a change that also replaces the buttons, keeping keyboard focus on the page. */
  const announce = (text: string) => {
    setNote(text);
    status.current?.focus();
  };

  const hasPicker = typeof (window as PickerWindow).showDirectoryPicker === 'function';

  const run = async (opts: Omit<Parameters<typeof scanFolder>[0], 'signal' | 'onProgress'>) => {
    const ctl = new AbortController();
    scan.current = ctl;
    announce('Scanning the folder…');
    setProgress(0);
    try {
      const saved = await scanFolder({
        ...opts,
        signal: ctl.signal,
        onProgress: (n) => { if (n % 25 === 0) setProgress(n); },
      });
      await reload();
      announce(saved
        ? `Scan finished. ${images((await loadFolderMeta())?.count ?? 0)} listed.`
        : 'Your data was cleared during the scan, so nothing was saved.');
    } catch {
      announce(ctl.signal.aborted ? 'Scan cancelled. Nothing was changed.' : 'The folder could not be read. Nothing was changed.');
    } finally {
      setProgress(null);
    }
  };

  const chooseWithInput = () => {
    if (!input.current) return;
    input.current.value = '';
    input.current.click();
  };

  const choose = async () => {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (!picker) return chooseWithInput();
    let handle: FileSystemDirectoryHandle;
    try {
      handle = await picker.call(window, { mode: 'read' });
    } catch {
      setNote('No folder was chosen. The browser does not allow some folders here, such as Downloads itself. Use the button below for those.');
      return;
    }
    await run({ name: handle.name, files: walkFolder(handle), handle });
  };

  const rescan = async () => {
    const handle = await loadFolderHandle();
    if (!handle) return chooseWithInput();
    if (!(await requestRead(handle).catch(() => false))) {
      setNote('The browser did not give access to the folder. The last list is still used.');
      return;
    }
    await run({ name: handle.name, files: walkFolder(handle), handle });
  };

  const forget = async () => {
    await chrome.runtime.sendMessage({ type: 'CLEAR_FOLDER' });
    await reload();
    announce('Folder forgotten.');
  };

  const busy = progress !== null;
  return (
    <main className="mbd:mx-auto mbd:max-w-xl mbd:space-y-4 mbd:p-8 mbd:text-[13px] mbd:leading-relaxed mbd:text-(--ink)">
      <header className="mbd:flex mbd:items-center mbd:gap-3">
        <BrandMark />
        <h1 className="mbd:text-lg mbd:font-semibold">Check a folder for duplicates</h1>
      </header>
      <p className="mbd:text-(--ink-2)">
        Choose the folder where you keep your images. An image is not downloaded when an identical file is already
        in it, whatever the file is called and whichever program saved it. The files are read on this device and
        never uploaded.
      </p>

      <section className="card mbd:space-y-3 mbd:p-4">
        {meta ? (
          <dl className="mbd:grid mbd:grid-cols-[auto_1fr] mbd:gap-x-4 mbd:gap-y-1">
            <dt className="mbd:text-(--ink-3)">Folder</dt><dd>{meta.name}</dd>
            <dt className="mbd:text-(--ink-3)">Found</dt><dd>{images(meta.count)}</dd>
            <dt className="mbd:text-(--ink-3)">Last scan</dt><dd>{new Date(meta.scannedAt).toLocaleString()}</dd>
            <dt className="mbd:text-(--ink-3)">Updates</dt>
            <dd>
              {meta.needsReconnect
                ? 'Stopped: the browser withdrew access to the folder.'
                : meta.auto
                  ? 'Automatic, when you download.'
                  : 'Only when you rescan. Rescan after adding files to the folder.'}
            </dd>
          </dl>
        ) : (
          <p>No folder chosen. Downloads are not compared with your files.</p>
        )}

        {busy ? (
          <div className="mbd:flex mbd:items-center mbd:gap-3">
            <span>{images(progress)} so far</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => scan.current?.abort()}>Cancel</button>
          </div>
        ) : (
          <div className="mbd:flex mbd:flex-wrap mbd:gap-2">
            {meta && (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void rescan()}>
                {meta.needsReconnect ? 'Reconnect folder' : 'Rescan'}
              </button>
            )}
            <button type="button" className={`btn btn-sm ${meta ? 'btn-ghost' : 'btn-primary'}`} onClick={() => void choose()}>
              {meta ? 'Choose another folder' : 'Choose folder'}
            </button>
            {meta && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void forget()}>Forget folder</button>
            )}
          </div>
        )}
        <p ref={status} role="status" tabIndex={-1} className="mbd:focus:outline-none">{note}</p>
      </section>

      {hasPicker ? (
        <section className="mbd:space-y-2 mbd:text-(--ink-2)">
          <p>
            If the browser asks how long to allow access, choose <strong>Allow on every visit</strong>. Otherwise the
            list stops updating when you restart the browser.
          </p>
          <p>The browser does not allow the Downloads folder itself above, only folders inside it. This button does, but you have to rescan by hand.</p>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={chooseWithInput}>
            Choose the Downloads folder itself
          </button>
        </section>
      ) : (
        <p className="mbd:text-(--ink-2)">
          The browser may say that it will upload the files. It only gives this page access to them; nothing leaves your device.
        </p>
      )}

      <input
        ref={(el) => { input.current = el; el?.setAttribute('webkitdirectory', ''); }}
        type="file"
        multiple
        hidden
        aria-label="Folder to check"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (!files.length) return;
          const [name] = (files[0].webkitRelativePath ?? '').split('/');
          if (name) void run({ name, files: filesFromInput(files) });
          else announce('This browser cannot open a whole folder, so the check is not available here.');
        }}
      />
    </main>
  );
}
