import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearFolder, patchFolderMeta, saveFolder } from '@mbd/storage/folder-index';
import { FolderCheckRow } from '@/extension/popup/components/panels/settings/FolderCheckRow';

const { isExtensionPage } = vi.hoisted(() => ({ isExtensionPage: vi.fn(() => true) }));
vi.mock('@/extension/folder/is-extension-page', () => ({ isExtensionPage }));

describe('FolderCheckRow', () => {
  beforeEach(() => clearFolder());

  it('opens the folder page', async () => {
    const send = vi.spyOn(chrome.runtime, 'sendMessage');
    render(<FolderCheckRow />);
    await userEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    expect(send.mock.calls[0][0]).toEqual({ type: 'OPEN_FOLDER_PAGE' });
  });

  it('names the folder and asks to reconnect when access was withdrawn', async () => {
    await saveFolder({ name: 'Pics', count: 1200, scannedAt: 1 }, []);
    await patchFolderMeta({ needsReconnect: true });
    render(<FolderCheckRow />);
    expect(await screen.findByRole('button', { name: 'Reconnect folder' })).toBeInTheDocument();
    expect(screen.getByText(/identical to a file in “Pics”/)).toBeInTheDocument();
  });

  it('does not name the folder in the on-page bubble', async () => {
    isExtensionPage.mockReturnValue(false);
    await saveFolder({ name: 'Pics', count: 1, scannedAt: 1 }, []);
    render(<FolderCheckRow />);
    expect(await screen.findByText(/a file in the folder you chose/)).toBeInTheDocument();
    expect(screen.queryByText(/Pics/)).not.toBeInTheDocument();
  });
});
