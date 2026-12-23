/** @vitest-environment jsdom */
import { retryingFetch } from '@mbd/core/net/retry';

function stubFetch(outcomes: Array<number | 'reject'>) {
  let i = 0;
  const calls: number[] = [];
  const fn = vi.fn(async () => {
    const o = outcomes[Math.min(i, outcomes.length - 1)];
    calls.push(i);
    i++;
    if (o === 'reject') throw new Error('network');
    return new Response('body', { status: o });
  });
  return { fn: fn as unknown as typeof fetch, calls: () => i };
}

function hungFetch() {
  let n = 0;
  const fn = vi.fn((_input: unknown, init?: RequestInit) => {
    n++;
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(init.signal!.reason ?? new DOMException('Aborted', 'AbortError'));
      });
    });
  });
  return { fn: fn as unknown as typeof fetch, calls: () => n };
}

const noWait = { sleep: async () => {}, random: () => 0.5 };

describe('retryingFetch', () => {
  it('retries a transient status up to maxAttempts then returns the final Response', async () => {
    const s = stubFetch([503, 503, 503]);
    const res = await retryingFetch(s.fn, { ...noWait, maxAttempts: 3 })('https://x/');
    expect(res.status).toBe(503);
    expect(s.calls()).toBe(3);
  });

  it('returns a success as soon as one arrives (no further attempts)', async () => {
    const s = stubFetch([500, 200, 200]);
    const res = await retryingFetch(s.fn, { ...noWait, maxAttempts: 3 })('https://x/');
    expect(res.status).toBe(200);
    expect(s.calls()).toBe(2);
  });

  it('does NOT retry a non-transient status', async () => {
    const s = stubFetch([404, 200]);
    const res = await retryingFetch(s.fn, { ...noWait, maxAttempts: 3 })('https://x/');
    expect(res.status).toBe(404);
    expect(s.calls()).toBe(1);
  });

  it('retries a network reject then re-throws after the last attempt', async () => {
    const s = stubFetch(['reject', 'reject']);
    await expect(retryingFetch(s.fn, { ...noWait, maxAttempts: 2 })('https://x/')).rejects.toThrow('network');
    expect(s.calls()).toBe(2);
  });

  it('honors Retry-After (seconds), clamped to maxDelayMs, and uses it as the sleep', async () => {
    const slept: number[] = [];
    const s = { fn: (vi.fn(async () => new Response('', { status: 429, headers: { 'Retry-After': '2' } })) as unknown) as typeof fetch };
    await retryingFetch(s.fn, { maxAttempts: 2, maxDelayMs: 5000, random: () => 0.5, sleep: async (ms) => { slept.push(ms); } })('https://x/');
    expect(slept[0]).toBe(2000);
  });

  it('stops and rejects when the signal aborts during backoff', async () => {
    const ac = new AbortController();
    const s = stubFetch([503, 200]);
    const sleep = async () => { ac.abort(); throw ac.signal.reason ?? new DOMException('Aborted', 'AbortError'); };
    await expect(retryingFetch(s.fn, { maxAttempts: 3, sleep, random: () => 0.5, signal: ac.signal })('https://x/')).rejects.toBeTruthy();
    expect(s.calls()).toBe(1);
  });

  it('returns the Response body unread so the caller can read it', async () => {
    const s = stubFetch([200]);
    const res = await retryingFetch(s.fn, noWait)('https://x/');
    await expect(res.text()).resolves.toBe('body');
  });

  describe('per-attempt timeout', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('aborts a hung attempt after timeoutMs so the fetch rejects instead of hanging forever', async () => {
      vi.useFakeTimers();
      const h = hungFetch();
      const p = retryingFetch(h.fn, { maxAttempts: 1, timeoutMs: 30_000 })('https://x/');
      let settled = false;
      p.catch(() => { settled = true; });

      await vi.advanceTimersByTimeAsync(29_999);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(2);
      await expect(p).rejects.toBeTruthy();
      expect(h.calls()).toBe(1);
    });

    it('bounds a hung fetch across retries too — rejects after the last attempt\'s timeout, not forever', async () => {
      vi.useFakeTimers();
      const h = hungFetch();
      const p = retryingFetch(h.fn, { maxAttempts: 2, timeoutMs: 1000, sleep: async () => {} })('https://x/');
      const caught = p.catch((e: unknown) => e);

      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(1000);

      const err = await caught;
      expect(err).toBeTruthy();
      expect(h.calls()).toBe(2);
    });

    it('clears the per-attempt timer when the fetch settles quickly (no false abort, no leaked timer)', async () => {
      vi.useFakeTimers();
      const s = stubFetch([200]);
      const res = await retryingFetch(s.fn, { ...noWait, timeoutMs: 30_000 })('https://x/');
      expect(res.status).toBe(200);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('a normal fast fetch still succeeds when no timeoutMs is configured (default unaffected)', async () => {
      const s = stubFetch([200]);
      const res = await retryingFetch(s.fn, noWait)('https://x/');
      expect(res.status).toBe(200);
    });
  });
});

describe('retryingFetch: waiting', () => {
  afterEach(() => { vi.useRealTimers(); });
  const failThenOk = (retryAfter: string) => vi.fn()
    .mockResolvedValueOnce(new Response('', { status: 503, headers: { 'Retry-After': retryAfter } }))
    .mockResolvedValue(new Response('ok')) as unknown as typeof fetch;

  it('honors a Retry-After given as a date', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-01-01T00:00:00Z') });
    const sleep = vi.fn(async () => {});
    await retryingFetch(failThenOk('Thu, 01 Jan 2026 00:00:02 GMT'), { sleep })('https://x/');
    expect(sleep).toHaveBeenCalledWith(2000, undefined);
  });

  it('falls back to the normal delay when Retry-After is unreadable', async () => {
    const sleep = vi.fn(async () => {});
    await retryingFetch(failThenOk('soon'), { sleep, baseDelayMs: 100, random: () => 0.5 })('https://x/');
    expect(sleep).toHaveBeenCalledWith(50, undefined);
  });

  it('really waits before the next attempt', async () => {
    vi.useFakeTimers();
    const raw = failThenOk('2');
    const done = retryingFetch(raw)('https://x/');
    await vi.advanceTimersByTimeAsync(1999);
    expect(raw).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await done).status).toBe(200);
  });

  it('stops waiting as soon as the caller cancels', async () => {
    const ctl = new AbortController();
    const raw = failThenOk('5');
    const done = retryingFetch(raw, { signal: ctl.signal })('https://x/');
    const failed = expect(done).rejects.toThrow('stop');
    await vi.waitFor(() => expect(raw).toHaveBeenCalledTimes(1));
    ctl.abort(new Error('stop'));
    await failed;
    expect(raw).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when already cancelled', async () => {
    const raw = failThenOk('1');
    await expect(retryingFetch(raw, { signal: AbortSignal.abort(new Error('stop')) })('https://x/')).rejects.toThrow('stop');
    expect(raw).not.toHaveBeenCalled();
  });
});
