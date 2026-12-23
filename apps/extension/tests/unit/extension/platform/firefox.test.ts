import { firefoxDownloader } from '@/extension/platform/firefox';

describe('firefoxDownloader', () => {
  const published: Blob[] = [];
  beforeEach(() => {
    published.length = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { published.push(b as Blob); return 'blob:moz-extension/1'; });
    vi.mocked(chrome.downloads.download).mockReset().mockImplementation(((o: { url: string }, cb: (id: number) => void) => {
      if (o.url.startsWith('data:')) throw new Error('Type error for parameter options: Access denied for URL data:');
      cb(9);
    }) as never);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([
    ['a base64 text export', 'data:text/plain;base64,w6kgb2s=', 'é ok', 'text/plain'],
    ['an inline SVG', 'data:image/svg+xml,%3Csvg%2F%3E', '<svg/>', 'image/svg+xml'],
    ['an inline SVG with a bare percent sign', 'data:image/svg+xml,<svg width="100%"/>', '<svg width="100%"/>', 'image/svg+xml'],
  ])('saves %s through a blob URL, since Firefox refuses data: downloads', async (_name, url, text, type) => {
    expect(await firefoxDownloader.download({ url, filename: 'f' })).toBe(9);
    expect(vi.mocked(chrome.downloads.download).mock.lastCall![0]).toMatchObject({ url: 'blob:moz-extension/1', filename: 'f' });
    expect(published[0].type).toBe(type);
    expect(published[0].size).toBe(new TextEncoder().encode(text).length);
  });

  it('passes other URLs through and resolves undefined for a broken data: URL', async () => {
    expect(await firefoxDownloader.download({ url: 'https://cdn.test/a.jpg', filename: 'a.jpg' })).toBe(9);
    expect(published).toEqual([]);
    expect(await firefoxDownloader.download({ url: 'data:nonsense', filename: 'x' })).toBeUndefined();
  });
});
