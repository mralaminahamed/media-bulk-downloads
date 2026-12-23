/** @vitest-environment jsdom */
import { resolveOriginalsBatch } from '@/extension/background/sniffer-store';

describe('resolveOriginalsBatch default deps', () => {
  it('retries a transient 503 on the default resolver fetch', async () => {
    let n = 0;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      n++;
      if (n === 1) return new Response('', { status: 503 });
      return new Response(JSON.stringify({}), { status: 200 });
    });
    try {
      await resolveOriginalsBatch([
        { src: 'https://pbs.twimg.com/media/A.jpg', hint: { platform: 'twitter', id: 'photo 1 1' } },
      ]);
      expect(n).toBeGreaterThanOrEqual(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('resolveOriginalsBatch authed gate', () => {
  const h = (src: string, platform: any, id: string) => ({ src, hint: { platform, id } });
  const ORIG = 'https://v.sankakucomplex.com/data/26/20/2620d86cb72802a5dcd9e1e189b75e64.jpg?e=1';
  const okDetail = (async () => ({ ok: true, json: async () => ({ data: { file_url: ORIG } }) })) as unknown as typeof fetch;
  const fail = (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch;

  it('skips a Sankaku hint when authed is false (never fires an authed call)', async () => {
    const spy = vi.fn(okDetail);
    const out = await resolveOriginalsBatch([h('p1', 'sankaku', 'vkr3E7Yo8MZ')], { fetch: spy as unknown as typeof fetch }, undefined, false);
    expect(out).toEqual({});
    expect(spy).not.toHaveBeenCalled();
  });

  it('resolves a Sankaku hint when authed is true', async () => {
    const out = await resolveOriginalsBatch([h('p1', 'sankaku', 'vkr3E7Yo8MZ')], { fetch: okDetail }, undefined, true);
    expect(out).toEqual({ p1: { url: ORIG } });
  });

  it('aborts an authed batch after repeated failure with no successes', async () => {
    const spy = vi.fn(fail);
    const hints = Array.from({ length: 8 }, (_, n) => h(`p${n}`, 'sankaku', `id${n}aaaaaaaa`));
    const out = await resolveOriginalsBatch(hints, { fetch: spy as unknown as typeof fetch }, undefined, true);
    expect(out).toEqual({});
    expect(spy.mock.calls.length).toBeLessThan(8);
  });
});

describe('resolveOriginalsBatch: Twitch clips', () => {
  it('asks for each clip separately although every request goes to the same URL', async () => {
    const fetchClip = vi.fn(async (_url: string, init?: RequestInit) => {
      const { slug } = JSON.parse(String(init?.body)).variables;
      return new Response(JSON.stringify({ data: { clip: {
        playbackAccessToken: { signature: 's', value: 't' },
        videoQualities: [{ quality: '1080', sourceURL: `https://production.assets.clips.twitchcdn.net/${slug}.mp4` }],
      } } }));
    });
    const out = await resolveOriginalsBatch(
      [{ src: 'a', hint: { platform: 'twitch', id: 'ClipOne' } }, { src: 'b', hint: { platform: 'twitch', id: 'ClipTwo' } }],
      { fetch: fetchClip as unknown as typeof fetch },
    );
    expect(out.a.url).toContain('/ClipOne.mp4');
    expect(out.b.url).toContain('/ClipTwo.mp4');
  });
});
