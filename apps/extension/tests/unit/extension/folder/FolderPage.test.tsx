import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as store from '@mbd/storage/folder-index';
import { clearFolder, loadFolderMeta, saveFolder } from '@mbd/storage/folder-index';
import { FolderPage } from '@/extension/folder/FolderPage';

const pickFiles = (names: string[]) => {
  const files = names.map((n) => {
    const f = new File([n], n.split('/').pop()!, { lastModified: 1 });
    Object.defineProperty(f, 'webkitRelativePath', { value: n });
    return f;
  });
  fireEvent.change(screen.getByLabelText('Folder to check'), { target: { files } });
};

describe('FolderPage', () => {
  beforeEach(() => clearFolder());
  afterEach(() => { vi.restoreAllMocks(); delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker; });

  it('scans a folder chosen through the file input and shows the result', async () => {
    render(<FolderPage />);
    pickFiles(['Pics/a.jpg', 'Pics/sub/b.png', 'Pics/notes.txt']);
    expect(await screen.findByText('2 images')).toBeInTheDocument();
    expect(screen.getByText('Pics')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Scan finished. 2 images listed.');
    expect(screen.getByRole('status')).toHaveFocus();
    expect(await loadFolderMeta()).toMatchObject({ name: 'Pics', count: 2, auto: false });
  });

  it('saves nothing when the browser cannot open a whole folder', async () => {
    render(<FolderPage />);
    fireEvent.change(screen.getByLabelText('Folder to check'), { target: { files: [new File(['a'], 'a.jpg')] } });
    expect(screen.getByRole('status')).toHaveTextContent(/cannot open a whole folder/);
    expect(await loadFolderMeta()).toBeUndefined();
  });

  it('forgets the folder', async () => {
    await saveFolder({ name: 'Pics', count: 3, scannedAt: 1 }, []);
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation(async (m: unknown) => {
      if ((m as { type: string }).type === 'CLEAR_FOLDER') await clearFolder();
    });
    render(<FolderPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Forget folder' }));
    await waitFor(async () => expect(await loadFolderMeta()).toBeUndefined());
    expect(await screen.findByText(/No folder chosen/)).toBeInTheDocument();
  });

  it('points to the file input when the picker is cancelled or refuses the folder', async () => {
    (window as { showDirectoryPicker?: unknown }).showDirectoryPicker =
      vi.fn().mockRejectedValue(new DOMException('no', 'AbortError'));
    render(<FolderPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Choose folder' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/No folder was chosen/));
    expect(screen.getByRole('button', { name: /Choose the Downloads folder itself/ })).toBeInTheDocument();
  });

  const handle = (over: object = {}) => ({
    kind: 'directory', name: 'Pics', queryPermission: async () => 'granted', requestPermission: async () => 'granted',
    isSameEntry: async () => true,
    async *values() { yield { kind: 'file', name: 'a.jpg', getFile: async () => new File(['a'], 'a.jpg', { lastModified: 1 }) }; },
    ...over,
  }) as unknown as FileSystemDirectoryHandle;
  const stored = async (h: FileSystemDirectoryHandle | undefined, meta: object = {}) => {
    await saveFolder({ name: 'Pics', count: 3, scannedAt: 1, ...meta }, []);
    vi.spyOn(store, 'loadFolderHandle').mockResolvedValue(h as never);
  };
  const status = () => screen.getByRole('status');

  it('rescans the stored folder after asking for access', async () => {
    const requestPermission = vi.fn(async () => 'granted');
    await stored(handle({ requestPermission }), { needsReconnect: true });
    vi.spyOn(store, 'saveFolder').mockResolvedValue(true as never);
    render(<FolderPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Reconnect folder' }));
    await waitFor(() => expect(status()).toHaveTextContent(/Scan finished/));
    expect(requestPermission).toHaveBeenCalledWith({ mode: 'read' });
  });

  it('keeps the last list when access is refused', async () => {
    await stored(handle({ requestPermission: async () => 'denied' }));
    render(<FolderPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Rescan' }));
    await waitFor(() => expect(status()).toHaveTextContent(/did not give access/));
    expect(await loadFolderMeta()).toMatchObject({ count: 3 });
  });

  it('opens the file input to rescan a folder that has no stored handle', async () => {
    await stored(undefined);
    render(<FolderPage />);
    const opened = vi.spyOn(screen.getByLabelText<HTMLInputElement>('Folder to check'), 'click');
    await userEvent.click(await screen.findByRole('button', { name: 'Rescan' }));
    await waitFor(() => expect(opened).toHaveBeenCalled());
  });

  it('changes nothing when the scan is cancelled', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    await stored(handle({
      async *values() { await gate; yield { kind: 'file', name: 'a.jpg', getFile: async () => new File(['a'], 'a.jpg') }; },
    }));
    render(<FolderPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Rescan' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    release();
    await waitFor(() => expect(status()).toHaveTextContent('Scan cancelled. Nothing was changed.'));
    expect(await loadFolderMeta()).toMatchObject({ count: 3 });
  });

  it('changes nothing when the folder cannot be read', async () => {
    await stored(handle({ values: () => { throw new Error('gone'); } }));
    render(<FolderPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Rescan' }));
    await waitFor(() => expect(status()).toHaveTextContent('The folder could not be read. Nothing was changed.'));
    expect(await loadFolderMeta()).toMatchObject({ count: 3 });
  });
});
