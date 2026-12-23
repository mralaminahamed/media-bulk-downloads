
vi.mock('@/extension/background/download/download-queue', { spy: true });
vi.mock('@/extension/background/download/folder-check', { spy: true });
vi.mock('@/extension/background/badge', { spy: true });

import * as queue from '@/extension/background/download/download-queue';
import * as folder from '@/extension/background/download/folder-check';
import * as badge from '@/extension/background/badge';
import { messageRouter } from '@/extension/background/message-router';

type ObjectMessage = { type: keyof typeof messageRouter; [key: string]: unknown };

const send = (message: ObjectMessage) => {
  const respond = vi.fn();
  const handler = messageRouter[message.type] as unknown as (m: ObjectMessage, s: object, r: typeof respond) => boolean | void;
  return { respond, keepsChannel: handler(message, {}, respond) };
};

describe('queue and folder messages', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('QUEUE_CANCEL cancels one item, or everything without an id', async () => {
    vi.mocked(queue.cancelQueue).mockResolvedValue(undefined);
    const one = send({ type: 'QUEUE_CANCEL', id: 'q1' });
    expect(one.keepsChannel).toBe(true);
    await vi.waitFor(() => expect(one.respond).toHaveBeenCalledWith({ status: 'success', message: 'Cancelled' }));
    send({ type: 'QUEUE_CANCEL' });
    expect(vi.mocked(queue.cancelQueue).mock.calls).toEqual([['q1'], ['all']]);
  });

  it('QUEUE_GET answers with the queue', async () => {
    const snapshot = { items: [], paused: true };
    vi.mocked(queue.getQueueSnapshot).mockResolvedValue(snapshot);
    const { respond, keepsChannel } = send({ type: 'QUEUE_GET' });
    expect(keepsChannel).toBe(true);
    await vi.waitFor(() => expect(respond).toHaveBeenCalledWith(snapshot));
  });

  it('DOWNLOADS_SEEN clears the failed-download alert', () => {
    vi.mocked(badge.ackDownloadAlerts).mockReturnValue(undefined);
    send({ type: 'DOWNLOADS_SEEN' });
    expect(badge.ackDownloadAlerts).toHaveBeenCalled();
  });

  it('OPEN_FOLDER_PAGE opens the folder page in a tab', () => {
    send({ type: 'OPEN_FOLDER_PAGE' });
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'chrome-extension://test/folder.html' });
  });

  it('FOLDER_RESCANNED applies the result before it answers', async () => {
    vi.mocked(folder.applyRescan).mockResolvedValue(undefined);
    const message: ObjectMessage = { type: 'FOLDER_RESCANNED', scannedAt: 1, result: { status: 'gone' } };
    const { respond, keepsChannel } = send(message);
    expect(keepsChannel).toBe(true);
    await vi.waitFor(() => expect(respond).toHaveBeenCalledWith({ status: 'success', message: 'Updated' }));
    expect(folder.applyRescan).toHaveBeenCalledWith(message);
  });
});
