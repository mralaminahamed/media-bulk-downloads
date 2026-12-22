import type { ImageInfo } from '@mbd/core/types';
import { clearFolder, saveFolder } from '@mbd/storage/folder-index';
import { buildEnqueueEntries } from '@/extension/background/download/enqueue-media';

const media = (kind: ImageInfo['kind']) =>
  ({ src: `https://x.test/${kind}`, kind, type: kind === 'image' ? 'jpeg' : 'mp4', alt: '', width: 1, height: 1, fileSize: 0 }) as ImageInfo;
const flags = async (skipDuplicates: boolean) =>
  (await buildEnqueueEntries([media('image'), media('video')], undefined, { skipDuplicates })).entries.map((e) => !!e.folderCheck);

describe('which downloads are compared with the folder', () => {
  afterEach(() => clearFolder());

  it('checks images only, and only when a folder is set and duplicates are skipped', async () => {
    expect(await flags(true)).toEqual([false, false]);
    await saveFolder({ name: 'Pics', count: 1, scannedAt: 1 }, []);
    expect(await flags(true)).toEqual([true, false]);
    expect(await flags(false)).toEqual([false, false]);
  });
});
