import type { Mock } from 'vitest';
import { collectMedia } from '../../src/collection/collect';
import { coubMediaFromJson } from '@mbd/core/resolvers/sites/coub';
import { fanboxPageMedia } from '@mbd/core/resolvers/sites/fanbox';
import { tiktokPageMedia } from '@mbd/core/resolvers/sites/tiktok';
import { patreonPageMedia } from '@mbd/core/resolvers/sites/patreon';
import { eromePageMedia } from '@mbd/core/resolvers/sites/erome';
import { imgchestPageMedia } from '@mbd/core/resolvers/sites/imagechest';
import { kemonoPageMedia } from '@mbd/core/resolvers/sites/kemono';
import { fapelloPageMedia } from '@mbd/core/resolvers/sites/fapello';
import { cheveretoPageMedia } from '@mbd/core/resolvers/sites/chevereto';
import { imgurPageMedia } from '@mbd/core/resolvers/sites/imgur';
import { tenorPageMedia } from '@mbd/core/resolvers/sites/tenor';
import { pexelsPageMedia } from '@mbd/core/resolvers/sites/pexels';
import { xvideosPageMedia } from '@mbd/core/resolvers/sites/xvideos';
import { xhamsterPageMedia } from '@mbd/core/resolvers/sites/xhamster';
import { pornhubPageMedia } from '@mbd/core/resolvers/sites/pornhub';
import { lensdumpPageMedia } from '@mbd/core/resolvers/sites/lensdump';
import { motherlessPageMedia } from '@mbd/core/resolvers/sites/motherless';
import { imagehostsPageMedia } from '@mbd/core/resolvers/sites/imagehosts';
import { imgpilePageMedia } from '@mbd/core/resolvers/sites/imgpile';
import { szurubooruPageMedia } from '@mbd/core/resolvers/sites/szurubooru';
import { okruPageMedia } from '@mbd/core/resolvers/sites/odnoklassniki';

vi.mock('@mbd/core/resolvers/sites/coub', { spy: true });
vi.mock('@mbd/core/resolvers/sites/fanbox', { spy: true });
vi.mock('@mbd/core/resolvers/sites/tiktok', { spy: true });
vi.mock('@mbd/core/resolvers/sites/patreon', { spy: true });
vi.mock('@mbd/core/resolvers/sites/erome', { spy: true });
vi.mock('@mbd/core/resolvers/sites/imagechest', { spy: true });
vi.mock('@mbd/core/resolvers/sites/kemono', { spy: true });
vi.mock('@mbd/core/resolvers/sites/fapello', { spy: true });
vi.mock('@mbd/core/resolvers/sites/chevereto', { spy: true });
vi.mock('@mbd/core/resolvers/sites/imgur', { spy: true });
vi.mock('@mbd/core/resolvers/sites/tenor', { spy: true });
vi.mock('@mbd/core/resolvers/sites/pexels', { spy: true });
vi.mock('@mbd/core/resolvers/sites/xvideos', { spy: true });
vi.mock('@mbd/core/resolvers/sites/xhamster', { spy: true });
vi.mock('@mbd/core/resolvers/sites/pornhub', { spy: true });
vi.mock('@mbd/core/resolvers/sites/lensdump', { spy: true });
vi.mock('@mbd/core/resolvers/sites/motherless', { spy: true });
vi.mock('@mbd/core/resolvers/sites/imagehosts', { spy: true });
vi.mock('@mbd/core/resolvers/sites/imgpile', { spy: true });
vi.mock('@mbd/core/resolvers/sites/szurubooru', { spy: true });
vi.mock('@mbd/core/resolvers/sites/odnoklassniki', { spy: true });

const { jsdom } = globalThis as unknown as { jsdom: { reconfigure: (o: { url: string }) => void } };
const FOUND = 'https://media.test/original.jpg';

const SITES: [host: string, extract: unknown][] = [
  ['coub.com', coubMediaFromJson],
  ['artist.fanbox.cc', fanboxPageMedia],
  ['www.tiktok.com', tiktokPageMedia],
  ['www.patreon.com', patreonPageMedia],
  ['www.erome.com', eromePageMedia],
  ['imgchest.com', imgchestPageMedia],
  ['kemono.cr', kemonoPageMedia],
  ['coomer.st', kemonoPageMedia],
  ['fapello.com', fapelloPageMedia],
  ['jpg6.su', cheveretoPageMedia],
  ['imgur.com', imgurPageMedia],
  ['tenor.com', tenorPageMedia],
  ['www.pexels.com', pexelsPageMedia],
  ['www.xvideos.com', xvideosPageMedia],
  ['xhamster2.com', xhamsterPageMedia],
  ['www.pornhub.com', pornhubPageMedia],
  ['lensdump.com', lensdumpPageMedia],
  ['motherless.com', motherlessPageMedia],
  ['imgspice.com', imagehostsPageMedia],
  ['imgpile.com', imgpilePageMedia],
  ['snootbooru.com', szurubooruPageMedia],
  ['ok.ru', okruPageMedia],
];

/** Each site's extractor has its own tests; this checks that the collector runs it on that site only. */
describe('collectMedia: site page extractors', () => {
  const startUrl = location.href;
  afterEach(() => { vi.resetAllMocks(); jsdom.reconfigure({ url: startUrl }); });

  it.each(SITES)('%s: adds what its extractor finds, and not on a look-alike host', (host, extract) => {
    (extract as Mock).mockReturnValue([{ url: FOUND, kind: 'image' }]);
    const collected = (url: string) => {
      jsdom.reconfigure({ url });
      return collectMedia().map((m) => m.src);
    };
    expect(collected(`https://${host}/some/page`)).toContain(FOUND);
    expect(collected(`https://${host}.evil.test/some/page`)).not.toContain(FOUND);
  });
});
