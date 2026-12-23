import type { Mock } from 'vitest';
import { QUEUE_KEY } from '@mbd/storage/download-queue';

vi.mock('@/extension/background/download/download-queue', { spy: true });
vi.mock('@/extension/background/badge', { spy: true });

import * as queue from '@/extension/background/download/download-queue';
import * as badge from '@/extension/background/badge';

describe('background wake-ups', () => {
  let onAlarm: (a: { name: string }) => void;
  let onStorage: (changes: object, area: string) => void;

  beforeAll(async () => {
    const addListener = vi.fn();
    (chrome as unknown as { alarms: unknown }).alarms = { create: vi.fn(), onAlarm: { addListener } };
    (chrome.storage.sync.get as Mock).mockImplementation((_k, cb) => cb({}));
    vi.mocked(queue.pump).mockResolvedValue(undefined);
    vi.mocked(queue.reconcileQueue).mockResolvedValue(undefined);
    await import('@/extension/background');
    onAlarm = addListener.mock.calls[0][0];
    onStorage = (chrome.storage.onChanged.addListener as Mock).mock.calls[0][0];
    await new Promise((r) => setTimeout(r, 0));
  });
  beforeEach(() => { vi.mocked(queue.pump).mockClear(); vi.mocked(queue.reconcileQueue).mockClear(); });
  afterAll(() => { delete (chrome as unknown as { alarms?: unknown }).alarms; });

  it('continues the queue when the retry alarm fires, and ignores other alarms', async () => {
    onAlarm({ name: 'something-else' });
    await new Promise((r) => setTimeout(r, 0));
    expect(queue.pump).not.toHaveBeenCalled();
    onAlarm({ name: queue.RETRY_ALARM });
    await vi.waitFor(() => expect(queue.pump).toHaveBeenCalledTimes(1));
  });

  it('checks unfinished downloads when the browser starts', () => {
    (chrome.runtime.onStartup.addListener as Mock).mock.calls.forEach(([listener]) => listener());
    expect(queue.reconcileQueue).toHaveBeenCalledTimes(1);
  });

  it('counts failed downloads whenever the stored queue changes', () => {
    const failed = vi.mocked(badge.setDownloadFailedCount);
    failed.mockClear();
    onStorage({ [QUEUE_KEY]: { newValue: { items: [{ status: 'failed' }, { status: 'done' }, { status: 'failed' }] } } }, 'local');
    expect(failed).toHaveBeenLastCalledWith(2);
    onStorage({ [QUEUE_KEY]: { newValue: undefined } }, 'local');
    expect(failed).toHaveBeenLastCalledWith(0);
  });
});
