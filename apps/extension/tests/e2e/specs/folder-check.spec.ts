import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect, serviceWorker } from '../fixtures/extension';
import { openBubblePage, openPanel } from '../helpers/bubble';

const images = join(import.meta.dirname, '..', 'pages', 'folder-check');

const openFolderPage = async (context: BrowserContext, extensionId: string): Promise<Page> => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/folder.html`);
  return page;
};

const downloadBoth = async (context: BrowserContext): Promise<Page> => {
  const page = await openBubblePage(context, '/folder-check.html');
  await openPanel(page);
  await page.getByRole('button', { name: /^download (all|2)/i }).first().click();
  return page;
};

const startedDownloads = async (context: BrowserContext): Promise<string[]> =>
  (await serviceWorker(context)).evaluate(async () =>
    (await chrome.downloads.search({})).map((d) => new URL(d.url).pathname).sort());

test.describe('folder duplicate check', () => {
  test('skips an identical image under another name, and downloads it on request', async ({ context, extensionId }) => {
    const dir = await mkdtemp(join(tmpdir(), 'mbd-folder-'));
    try {
      await copyFile(join(images, 'owned.png'), join(dir, 'holiday 2019 (1).png'));
      const folder = await openFolderPage(context, extensionId);
      await folder.getByLabel('Folder to check').setInputFiles(dir);
      await expect(folder.getByText('1 image', { exact: true })).toBeVisible();

      const page = await downloadBoth(context);
      await expect(page.getByText('Already in folder')).toBeVisible();
      await expect(page.getByTitle(/holiday 2019/)).toHaveCount(0);
      await expect.poll(() => startedDownloads(context)).toEqual(['/folder-check/fresh.png']);

      await page.getByRole('button', { name: 'Download anyway' }).click();
      await expect.poll(() => startedDownloads(context)).toEqual(['/folder-check/fresh.png', '/folder-check/owned.png']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('rescans a stale folder in the background from its stored handle', async ({ context, extensionId }) => {
    const folder = await openFolderPage(context, extensionId);
    // The native picker cannot be driven; the origin-private folder is the same kind of handle.
    await folder.evaluate(() => {
      (window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle('Pics', { create: true });
    });
    await folder.getByRole('button', { name: 'Choose folder', exact: true }).click();
    await expect(folder.getByText('0 images', { exact: true })).toBeVisible();

    await folder.evaluate(async (bytes) => {
      const pics = await (await navigator.storage.getDirectory()).getDirectoryHandle('Pics');
      const file = await (await pics.getDirectoryHandle('sub', { create: true })).getFileHandle('copy.png', { create: true });
      const out = await file.createWritable();
      await out.write(new Uint8Array(bytes));
      await out.close();
      const { folderIndexMeta } = await chrome.storage.local.get('folderIndexMeta');
      await chrome.storage.local.set({ folderIndexMeta: { ...(folderIndexMeta as object), scannedAt: 1 } });
    }, [...(await readFile(join(images, 'owned.png')))]);
    await folder.close();

    const page = await downloadBoth(context);
    await expect(page.getByText('Already in folder')).toBeVisible();
    await expect.poll(() => startedDownloads(context)).toEqual(['/folder-check/fresh.png']);

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.getByTitle('Same file: sub/copy.png')).toBeVisible();
  });
});
