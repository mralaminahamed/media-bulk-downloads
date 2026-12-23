/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://anime-pictures.net/posts/1" }
 */
import { collectMedia } from '@mbd/core/collection/collect';
import { attempt } from '@mbd/core/resolvers';

it('a site resolver that throws on broken page data does not abort the scan', () => {
  const preview = `https://opreviews.anime-pictures.net/abc/${'a'.repeat(32)}_bp.avif`;
  document.head.innerHTML = '<meta property="og:image" content="https://">';
  document.body.innerHTML = `<img src="${preview}"><img src="https://cdn.test/other.jpg">`;
  expect(collectMedia().map((m) => m.src)).toEqual([preview, 'https://cdn.test/other.jpg']);
});

it('attempt returns the list, or nothing when the reader throws', () => {
  expect(attempt(() => [{ url: 'https://cdn.test/a.jpg', kind: 'image' }])).toHaveLength(1);
  expect(attempt(() => { throw new Error('bad page'); })).toEqual([]);
});
