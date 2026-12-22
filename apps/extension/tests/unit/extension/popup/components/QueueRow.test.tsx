import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueueRow } from '@/extension/popup/components/QueueRow';
import type { QueueItem } from '@mbd/storage/download-queue';

const { isExtensionPage } = vi.hoisted(() => ({ isExtensionPage: vi.fn(() => true) }));
vi.mock('@/extension/folder/is-extension-page', () => ({ isExtensionPage }));

const item = (over: Partial<QueueItem>): QueueItem => ({
  id: 'a', url: 'u', filename: 'photo.jpg', status: 'queued', attempts: 0, readyAt: 0, addedAt: 0, ...over,
});
const noop = () => {};
const props = { onCancel: noop, onRetry: noop, onRetryReferer: noop, onOpen: noop };

it('shows a % + progress bar for an active item', () => {
  render(<ul><QueueRow item={item({ status: 'active', downloadId: 1, bytesReceived: 500, totalBytes: 1000 })} {...props} /></ul>);
  expect(screen.getByText('50%')).toBeInTheDocument();
  expect(screen.getByLabelText('Downloading')).toBeInTheDocument();
});

it('the status icon is decorative and its label lives on a labelled wrapper (a11y)', () => {
  const { container } = render(<ul><QueueRow item={item({ status: 'active', downloadId: 1 })} {...props} /></ul>);
  const labelled = screen.getByLabelText('Downloading');
  expect(labelled).toHaveAttribute('role', 'img');
  const svg = container.querySelector('svg');
  expect(svg).toHaveAttribute('aria-hidden', 'true');
  expect(svg).not.toHaveAttribute('aria-label');
});

it('a done item exposes Open', async () => {
  const onOpen = vi.fn();
  render(<ul><QueueRow item={item({ status: 'done', downloadId: 9 })} {...props} onOpen={onOpen} /></ul>);
  await userEvent.click(screen.getByRole('button', { name: 'Open file' }));
  expect(onOpen).toHaveBeenCalledWith('a');
});

it('a failed hotlink item offers Retry w/ referer; a plain failed offers Retry', async () => {
  const onRetryReferer = vi.fn(); const onRetry = vi.fn();
  const { rerender } = render(<ul><QueueRow item={item({ status: 'failed', error: '403', hotlink: true })} {...props} onRetryReferer={onRetryReferer} /></ul>);
  await userEvent.click(screen.getByRole('button', { name: /referer/i }));
  expect(onRetryReferer).toHaveBeenCalledWith('a');
  rerender(<ul><QueueRow item={item({ status: 'failed', error: 'x' })} {...props} onRetry={onRetry} /></ul>);
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(onRetry).toHaveBeenCalledWith('a');
});

it('falls back to plain Retry for a hotlink item when chrome.permissions is unavailable (bubble surface)', async () => {
  // The on-page bubble is a content script: chrome.permissions is undefined, so
  // offering "Retry w/ referer" (which calls chrome.permissions.request) would
  // throw. The button must degrade to a plain retry there.
  const saved = (chrome as unknown as { permissions?: unknown }).permissions;
  (chrome as unknown as { permissions?: unknown }).permissions = undefined;
  try {
    const onRetry = vi.fn();
    const onRetryReferer = vi.fn();
    render(
      <ul>
        <QueueRow item={item({ status: 'failed', error: '403', hotlink: true })} {...props} onRetry={onRetry} onRetryReferer={onRetryReferer} />
      </ul>,
    );
    expect(screen.queryByRole('button', { name: /referer/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledWith('a');
    expect(onRetryReferer).not.toHaveBeenCalled();
  } finally {
    (chrome as unknown as { permissions?: unknown }).permissions = saved;
  }
});

it('a failed item shows a human error reason, not the raw code', () => {
  render(<ul><QueueRow item={item({ status: 'failed', error: 'SERVER_FORBIDDEN' })} {...props} /></ul>);
  expect(screen.getByText(/Retry w\/ referer/i)).toBeInTheDocument();
  expect(screen.queryByText('SERVER_FORBIDDEN')).not.toBeInTheDocument();
});

it('a queued item offers Cancel and no progress bar', async () => {
  const onCancel = vi.fn();
  render(<ul><QueueRow item={item({ status: 'queued' })} {...props} onCancel={onCancel} /></ul>);
  expect(screen.queryByText('%', { exact: false })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onCancel).toHaveBeenCalledWith('a');
});

it('an expired item says so and offers no retry (the same URL cannot succeed)', () => {
  render(
    <ul>
      <QueueRow item={item({ status: 'failed', error: 'Link expired', expired: true })} {...props} />
    </ul>,
  );
  expect(screen.getByText('Link expired')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /referer/i })).not.toBeInTheDocument();
});

it('an expired item does not offer the referer retry even when it 403d', () => {
  render(
    <ul>
      <QueueRow item={item({ status: 'failed', error: 'Link expired', expired: true, hotlink: true })} {...props} />
    </ul>,
  );
  expect(screen.queryByRole('button', { name: /referer/i })).not.toBeInTheDocument();
});

it('an item already in the folder names the match and offers Download anyway instead of Open', async () => {
  const onRetry = vi.fn();
  render(<ul><QueueRow item={item({ status: 'done', inFolder: 'old/a.jpg' })} {...props} onRetry={onRetry} /></ul>);
  expect(screen.getByText('Already in folder')).toHaveAttribute('title', 'Same file: old/a.jpg');
  expect(screen.getByText('. Same file: old/a.jpg')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Open file' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Download anyway' }));
  expect(onRetry).toHaveBeenCalledWith('a');
});

it('never puts the matching file name in the on-page bubble, which the website can read', () => {
  isExtensionPage.mockReturnValueOnce(false);
  const { container } = render(<ul><QueueRow item={item({ status: 'done', inFolder: 'old/a.jpg' })} {...props} /></ul>);
  expect(screen.getByText('Already in folder')).toBeInTheDocument();
  expect(container.innerHTML).not.toContain('old/a.jpg');
});
