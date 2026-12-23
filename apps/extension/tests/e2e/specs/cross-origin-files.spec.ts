import { readFile } from 'node:fs/promises';
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect, serviceWorker } from '../fixtures/extension';
import { openBubblePage, openPanel } from '../helpers/bubble';

const open = async (context: BrowserContext, files: string[], settings = {}): Promise<Page> => {
  const page = await openBubblePage(context, `/cross-origin.html?files=${encodeURIComponent(files.join(','))}`, settings);
  await openPanel(page);
  return page;
};

const finished = async (context: BrowserContext) =>
  (await serviceWorker(context)).evaluate(async () =>
    (await chrome.downloads.search({ state: 'complete' })).map(({ filename, fileSize, url }) => ({ filename, fileSize, url })));

/** The bubble runs in the page, which can't read these images or send a large
 *  message, so each file must be built in the extension. */
test.describe('files built from images on another host', () => {
  test('saves a ZIP larger than one extension message can be', async ({ context }) => {
    const page = await open(context, ['folder-check/owned.png?pad=40000000', 'folder-check/fresh.png?pad=40000000']);
    await page.getByRole('button', { name: /more download options/i }).click();
    await page.getByRole('menuitem', { name: /as zip archive/i }).click();

    await expect(page.getByText(/^Saved .*\.zip\.$/)).toBeVisible();
    await expect.poll(async () => (await finished(context)).map((d) => d.fileSize)).toEqual([expect.any(Number)]);
    const [zip] = await finished(context);
    expect(zip.url).toMatch(/^blob:chrome-extension:/);
    expect(zip.fileSize).toBeGreaterThan(80_000_000);
  });

  test('converts a rotated photo without turning it twice', async ({ context }) => {
    const page = await open(context, ['rotated.jpg'], { convertImagesTo: 'png', convertMetadata: 'preserve' });
    await page.getByRole('button', { name: /^download (all|1)/i }).first().click();

    await expect(page.getByText('Converted 1 image to PNG.')).toBeVisible();
    await expect.poll(async () => (await finished(context)).length).toBe(1);
    const png = (await readFile((await finished(context))[0].filename)).toString('base64');
    const size = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }, `data:image/png;base64,${png}`);
    expect(size).toEqual([60, 120]);
  });

  test('finds near-duplicates', async ({ context }) => {
    const page = await open(context, ['rotated.jpg', 'rotated-large.jpg']);
    await page.getByRole('button', { name: /near-duplicates/i }).first().click();
    await expect(page.getByText('Found 1 near-duplicate.')).toBeVisible();
  });

  test('shows the result although the footer is full of buttons', async ({ context }) => {
    const files = Array.from({ length: 100 }, (_, i) => `copy-${i}/folder-check/fresh.png`);
    const page = await open(context, files);
    await expect(page.getByRole('button', { name: /check sizes \(100\)/i })).toBeVisible();
    await page.getByRole('button', { name: /more download options/i }).click();
    await page.getByRole('menuitem', { name: /as zip archive/i }).click();
    await expect(page.getByText(/^Saved .*\.zip\.$/)).toBeVisible();
  });
});
