import { describe, it, expect, vi, type Mock } from 'vitest';
import {
  emptyQueue, enqueue, claimNext, activeCount, markActive, markDone,
  markFailed, scheduleRetry, cancel, retryFailed, clearDone,
  backoffMs, MAX_ATTEMPTS, setProgress, retryAllFailed, FINISHED_CAP,
  recoverStuckActive, markInFolder, loadQueue, saveQueue, QUEUE_KEY,
} from '@mbd/storage/download-queue';
import type { QueueState, QueueItem } from '@mbd/storage/download-queue';

const T0 = 1_000_000;

describe('download-queue reducer', () => {
  it('enqueue caps finished (done/failed) items at FINISHED_CAP but keeps every live one', () => {
    const finished: QueueItem[] = Array.from({ length: FINISHED_CAP + 50 }, (_, i) => ({
      id: `d${i}`, url: `https://x/${i}.jpg`, filename: `${i}.jpg`, status: 'done' as const,
      attempts: 1, readyAt: T0, addedAt: T0 + i,
    }));
    const live: QueueItem[] = [
      { id: 'q1', url: 'https://x/live.jpg', filename: 'live.jpg', status: 'queued', attempts: 0, readyAt: T0, addedAt: T0 },
    ];
    const s = enqueue({ items: [...finished, ...live], paused: false }, [{ url: 'https://x/new.jpg', filename: 'new.jpg' }], T0 + 9999);
    const done = s.items.filter((i) => i.status === 'done');
    expect(done).toHaveLength(FINISHED_CAP);
    expect(done.every((i) => i.addedAt >= T0 + 50)).toBe(true);
    expect(s.items.filter((i) => i.status === 'queued')).toHaveLength(2);
  });

  it('enqueue appends queued items and dedupes by url+filename against live items', () => {
    let s = emptyQueue();
    s = enqueue(s, [{ url: 'https://x/a.jpg', filename: 'a.jpg' }], T0);
    s = enqueue(s, [{ url: 'https://x/a.jpg', filename: 'a.jpg' }], T0);
    s = enqueue(s, [{ url: 'https://x/b.jpg', filename: 'b.jpg' }], T0);
    expect(s.items.map((i) => i.url)).toEqual(['https://x/a.jpg', 'https://x/b.jpg']);
    expect(s.items.every((i) => i.status === 'queued' && i.readyAt === T0)).toBe(true);
  });

  it('claimNext respects concurrency cap and marks item active', () => {
    let s = emptyQueue();
    s = enqueue(s, [
      { url: 'u1', filename: 'f1' }, { url: 'u2', filename: 'f2' }, { url: 'u3', filename: 'f3' },
    ], T0);
    const c1 = claimNext(s, 2, T0)!; s = c1.state;
    expect(c1.item.status).toBe('active');
    const c2 = claimNext(s, 2, T0)!; s = c2.state;
    expect(activeCount(s)).toBe(2);
    expect(claimNext(s, 2, T0)).toBeNull();
  });

  it('claimNext skips items whose readyAt is in the future', () => {
    let s = emptyQueue();
    s = enqueue(s, [{ url: 'u1', filename: 'f1' }], T0);
    s.items[0].readyAt = T0 + 5000;
    expect(claimNext(s, 5, T0)).toBeNull();
    expect(claimNext(s, 5, T0 + 5000)).not.toBeNull();
  });

  it('claimNext returns nothing while paused', () => {
    let s = emptyQueue();
    s = enqueue(s, [{ url: 'u1', filename: 'f1' }], T0);
    s.paused = true;
    expect(claimNext(s, 5, T0)).toBeNull();
  });

  it('backoffMs grows exponentially and caps at 30s', () => {
    expect(backoffMs(1)).toBe(1000);
    expect(backoffMs(2)).toBe(2000);
    expect(backoffMs(3)).toBe(4000);
    expect(backoffMs(99)).toBe(30000);
  });

  it('scheduleRetry requeues with backoff until MAX_ATTEMPTS, then fails', () => {
    let s = emptyQueue();
    s = enqueue(s, [{ url: 'u1', filename: 'f1' }], T0);
    const c = claimNext(s, 5, T0)!; s = c.state;
    s = markActive(s, c.item.id, 42);
    s = scheduleRetry(s, c.item.id, T0);
    expect(s.items[0].status).toBe('queued');
    expect(s.items[0].attempts).toBe(1);
    expect(s.items[0].readyAt).toBe(T0 + backoffMs(1));
    expect(s.items[0].downloadId).toBeUndefined();
    s.items[0].status = 'active'; s = scheduleRetry(s, c.item.id, T0);
    s.items[0].status = 'active'; s = scheduleRetry(s, c.item.id, T0);
    expect(s.items[0].attempts).toBe(MAX_ATTEMPTS);
    expect(s.items[0].status).toBe('failed');
  });

  it('markDone / markFailed set terminal status', () => {
    let s = emptyQueue();
    s = enqueue(s, [{ url: 'u1', filename: 'f1' }], T0);
    const id = s.items[0].id;
    expect(markDone(s, id).items[0].status).toBe('done');
    expect(markFailed(s, id, 'boom').items[0]).toMatchObject({ status: 'failed', error: 'boom' });
  });

  it('markFailed flags hotlink 403s (opt-in retry) but not ordinary failures', () => {
    let s = emptyQueue();
    s = enqueue(s, [{ url: 'u1', filename: 'f1' }, { url: 'u2', filename: 'f2' }], T0);
    expect(markFailed(s, s.items[0].id, 'SERVER_FORBIDDEN', { hotlink: true }).items[0].hotlink).toBe(true);
    expect(markFailed(s, s.items[1].id, 'boom').items[1].hotlink).toBeUndefined();
  });

  it('retryFailed can arm the Referer rewrite and clears the hotlink flag', () => {
    let s = emptyQueue();
    s = enqueue(s, [{ url: 'u1', filename: 'f1' }], T0);
    s = markFailed(s, s.items[0].id, 'SERVER_FORBIDDEN', { hotlink: true });
    const plain = retryFailed(s, s.items[0].id, T0 + 5);
    expect(plain.items[0]).toMatchObject({ status: 'queued', hotlink: undefined, useReferer: undefined });
    const withReferer = retryFailed(s, s.items[0].id, T0 + 5, true);
    expect(withReferer.items[0]).toMatchObject({ status: 'queued', hotlink: undefined, useReferer: true });
  });

  it('unknown id is a no-op (never throws)', () => {
    const s = enqueue(emptyQueue(), [{ url: 'u1', filename: 'f1' }], T0);
    expect(() => markDone(s, 'nope')).not.toThrow();
    expect(markDone(s, 'nope').items[0].status).toBe('queued');
  });

  it('cancel removes non-finished item(s); "all" clears queued+active only', () => {
    let s = emptyQueue();
    s = enqueue(s, [{ url: 'u1', filename: 'f1' }, { url: 'u2', filename: 'f2' }], T0);
    s = markDone(s, s.items[0].id);
    s = cancel(s, 'all');
    expect(s.items.map((i) => i.status)).toEqual(['done']);
  });

  it('retryFailed re-queues a failed item at now', () => {
    let s = emptyQueue();
    s = enqueue(s, [{ url: 'u1', filename: 'f1' }], T0);
    s = markFailed(s, s.items[0].id, 'x');
    s = retryFailed(s, s.items[0].id, T0 + 10);
    expect(s.items[0]).toMatchObject({ status: 'queued', attempts: 0, readyAt: T0 + 10, error: undefined });
  });

  it('clearDone removes only done items, keeping queued/active/failed', () => {
    let s = emptyQueue();
    s = enqueue(s, [
      { url: 'u1', filename: 'f1' }, { url: 'u2', filename: 'f2' },
      { url: 'u3', filename: 'f3' }, { url: 'u4', filename: 'f4' },
    ], T0);
    s = markDone(s, s.items[0].id); // done -> removed
    s = markFailed(s, s.items[1].id, 'x'); // failed -> kept
    s = markActive(s, s.items[2].id, 99); // active -> kept
    // item[3] stays queued -> kept
    const out = clearDone(s).items;
    expect(out.map((i) => i.status).sort()).toEqual(['active', 'failed', 'queued']);
    expect(out.some((i) => i.status === 'done')).toBe(false);
  });
});

describe('setProgress', () => {
  const base = (): QueueState => ({
    paused: false,
    items: [
      { id: 'a', url: 'u1', filename: 'a.jpg', status: 'active', attempts: 0, readyAt: 0, addedAt: 0, downloadId: 11 },
      { id: 'b', url: 'u2', filename: 'b.jpg', status: 'queued', attempts: 0, readyAt: 0, addedAt: 0 },
    ],
  });
  it('patches the active item matching the downloadId', () => {
    const out = setProgress(base(), 11, 500, 1000);
    expect(out.items[0]).toMatchObject({ id: 'a', bytesReceived: 500, totalBytes: 1000 });
  });
  it('returns the SAME state ref when no active item matches (no-op write skip)', () => {
    const s = base();
    expect(setProgress(s, 999, 1, 2)).toBe(s);
  });
  it('returns the SAME state ref when the bytes did not change', () => {
    const s = setProgress(base(), 11, 500, 1000);
    expect(setProgress(s, 11, 500, 1000)).toBe(s);
  });
});

describe('retryAllFailed', () => {
  it('re-queues every failed item and leaves others untouched', () => {
    const s: QueueState = { paused: false, items: [
      { id: 'a', url: 'u', filename: 'a', status: 'failed', attempts: 3, error: 'x', hotlink: true, readyAt: 0, addedAt: 0, bytesReceived: 9, totalBytes: 9 },
      { id: 'b', url: 'u', filename: 'b', status: 'done', attempts: 0, readyAt: 0, addedAt: 0 },
      { id: 'c', url: 'u', filename: 'c', status: 'failed', attempts: 1, error: 'y', readyAt: 0, addedAt: 0 },
    ] };
    const out = retryAllFailed(s, 1000);
    expect(out.items[0]).toMatchObject({ id: 'a', status: 'queued', attempts: 0, readyAt: 1000 });
    expect(out.items[0].error).toBeUndefined();
    expect(out.items[0].hotlink).toBeUndefined();
    expect(out.items[0].bytesReceived).toBeUndefined();
    expect(out.items[1].status).toBe('done');
    expect(out.items[2]).toMatchObject({ id: 'c', status: 'queued', attempts: 0 });
  });
});

describe('claimNext — concurrency cap validation', () => {
  const oneQueued: QueueState = {
    paused: false,
    items: [{ id: 'q1', url: 'u1', filename: '1.jpg', status: 'queued', attempts: 0, readyAt: T0, addedAt: T0 }],
  };

  it('does not stall on a corrupt cap of 0 / negative / NaN (floors to 1, one claim proceeds)', () => {
    for (const bad of [0, -5, NaN]) {
      expect(claimNext(oneQueued, bad, T0)).not.toBeNull();
    }
  });

  it('a NaN cap does not REMOVE the cap — with one active, a second claim is still blocked', () => {
    const oneActive: QueueState = {
      paused: false,
      items: [
        { id: 'a', url: 'u', filename: 'a.jpg', status: 'active', attempts: 0, readyAt: T0, addedAt: T0 },
        { id: 'q', url: 'u2', filename: 'q.jpg', status: 'queued', attempts: 0, readyAt: T0, addedAt: T0 },
      ],
    };
    expect(claimNext(oneActive, NaN, T0)).toBeNull();
  });
});

describe('recoverStuckActive — SW died before markActive attached a downloadId (bug #2)', () => {
  it('requeues an active item claimed long ago (past the grace window), leaving a normal active item untouched', () => {
    const s: QueueState = {
      paused: false,
      items: [
        { id: 'a', url: 'u1', filename: 'f1', status: 'active', attempts: 0, readyAt: 0, addedAt: 0, claimedAt: T0 },
        { id: 'b', url: 'u2', filename: 'f2', status: 'active', attempts: 0, downloadId: 5, readyAt: 0, addedAt: 0 },
      ],
    };
    const now = T0 + 20_000;
    const out = recoverStuckActive(s, now);
    expect(out.items[0]).toMatchObject({ status: 'queued', readyAt: now });
    expect(out.items[0].downloadId).toBeUndefined();
    expect(out.items[0].attempts).toBe(0);
    expect(out.items[1]).toMatchObject({ status: 'active', downloadId: 5 });
  });

  it('does NOT recover an item claimed within the grace window — it stays active', () => {
    const now = T0;
    const s: QueueState = {
      paused: false,
      items: [
        { id: 'z', url: 'u3', filename: 'f3', status: 'active', attempts: 0, readyAt: 0, addedAt: 0, claimedAt: now },
      ],
    };
    const out = recoverStuckActive(s, now);
    expect(out.items[0]).toMatchObject({ status: 'active', claimedAt: now });
    expect(out.items[0].downloadId).toBeUndefined();
  });
});

describe('enqueue — finished items bounded by serialized bytes (not only count)', () => {
  it('drops the oldest finished items to keep the queue under its byte budget', () => {
    const big = 'data:image/png;base64,' + 'A'.repeat(200_000);
    const finished: QueueItem[] = Array.from({ length: 12 }, (_, i) => ({
      id: `d${i}`, url: big, filename: `${i}.png`, status: 'done' as const,
      attempts: 1, readyAt: T0, addedAt: T0 + i,
    }));
    const live: QueueItem = { id: 'q1', url: 'u', filename: 'live.jpg', status: 'queued', attempts: 0, readyAt: T0, addedAt: T0 };

    const s = enqueue({ items: [...finished, live], paused: false }, [], T0 + 9999);
    const done = s.items.filter((i) => i.status === 'done');

    expect(done.length).toBeLessThan(12);
    expect(done.length).toBeGreaterThanOrEqual(1);
    expect(Math.min(...done.map((i) => i.addedAt))).toBeGreaterThan(T0);
    expect(s.items.some((i) => i.id === 'q1')).toBe(true);
  });
});

describe('expired items', () => {
  it('markFailed flags an expired lease and never flags it hotlink', () => {
    let s = enqueue(emptyQueue(), [{ url: 'u', filename: 'f' }], 1);
    s = markFailed(s, s.items[0].id, 'Link expired', { expired: true });
    expect(s.items[0]).toMatchObject({ status: 'failed', error: 'Link expired', expired: true });
    expect(s.items[0].hotlink).toBeUndefined();
  });

  it('carries expiresAt from the enqueue entry onto the item', () => {
    const s = enqueue(emptyQueue(), [{ url: 'u', filename: 'f', expiresAt: 1234 }], 1);
    expect(s.items[0].expiresAt).toBe(1234);
  });

  it('scheduleRetry does not re-queue an expired item — it stays failed', () => {
    let s = enqueue(emptyQueue(), [{ url: 'u', filename: 'f' }], 1);
    s = markFailed(s, s.items[0].id, 'Link expired', { expired: true });
    s = scheduleRetry(s, s.items[0].id, 2);
    expect(s.items[0].status).toBe('failed');
  });

  it('retryFailed clears the expired flag so a user-forced retry still runs', () => {
    let s = enqueue(emptyQueue(), [{ url: 'u', filename: 'f' }], 1);
    s = markFailed(s, s.items[0].id, 'Link expired', { expired: true });
    s = retryFailed(s, s.items[0].id, 5);
    expect(s.items[0].status).toBe('queued');
    expect(s.items[0].expired).toBeUndefined();
  });
});

describe('folder check state', () => {
  const active = (over: Partial<QueueItem>): QueueState => ({
    paused: false,
    items: [{ id: 'a', url: 'u', filename: 'f', status: 'active', attempts: 0, readyAt: 0, addedAt: 0, claimedAt: T0, ...over }],
  });

  it('enqueue carries folderCheck onto the item', () => {
    const s = enqueue(emptyQueue(), [{ url: 'u', filename: 'f', folderCheck: true }], T0);
    expect(s.items[0].folderCheck).toBe(true);
  });

  it('markInFolder finishes the item with the matching path', () => {
    expect(markInFolder(active({ folderCheck: true }), 'a', 'old.jpg').items[0]).toMatchObject({ status: 'done', inFolder: 'old.jpg' });
  });

  it('retryFailed re-queues an already-in-folder item without checking again', () => {
    const s = markInFolder(active({ folderCheck: true }), 'a', 'old.jpg');
    const item = retryFailed(s, 'a', T0).items[0];
    expect(item.status).toBe('queued');
    expect(item.inFolder).toBeUndefined();
    expect(item.folderCheck).toBeUndefined();
  });

  it('gives an item being checked 30 seconds before recovering it', () => {
    const s = active({ folderCheck: true });
    expect(recoverStuckActive(s, T0 + 29_000).items[0].status).toBe('active');
    expect(recoverStuckActive(s, T0 + 31_000).items[0].status).toBe('queued');
  });
});

describe('cancel one item', () => {
  it('removes only that item', () => {
    const s = enqueue(emptyQueue(), [{ url: 'https://x/a.jpg', filename: 'a.jpg' }, { url: 'https://x/b.jpg', filename: 'b.jpg' }], T0);
    expect(cancel(s, s.items[0].id).items.map((i) => i.filename)).toEqual(['b.jpg']);
  });
});

describe('stored queue', () => {
  const stored = (value: unknown) =>
    (chrome.storage.local.get as Mock).mockReset().mockResolvedValue(value === undefined ? {} : { [QUEUE_KEY]: value });

  it('reads back what was saved', async () => {
    const queue = enqueue(emptyQueue(), [{ url: 'https://x/a.jpg', filename: 'a.jpg' }], T0);
    const set = (chrome.storage.local.set as Mock).mockReset().mockResolvedValue(undefined);
    expect(await saveQueue({ ...queue, paused: true })).toBe(true);
    stored(set.mock.calls[0][0][QUEUE_KEY]);
    expect(await loadQueue()).toEqual({ items: queue.items, paused: true });
  });

  it('reports a write that failed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    (chrome.storage.local.set as Mock).mockReset().mockRejectedValue(new Error('QUOTA_BYTES quota exceeded'));
    expect(await saveQueue(emptyQueue())).toBe(false);
    vi.restoreAllMocks();
  });

  it.each([undefined, null, 'garbage', { items: 'nope' }])('starts empty when the stored value is %j', async (value) => {
    stored(value);
    expect(await loadQueue()).toEqual(emptyQueue());
  });
});
