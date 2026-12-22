import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
  afterEach(() => { delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker; });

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
});
