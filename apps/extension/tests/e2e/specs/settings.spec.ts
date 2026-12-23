import { test, expect, serviceWorker } from '../fixtures/extension';
import { openBubblePage, openPanel, itemCount, expectItemCount } from '../helpers/bubble';
import type { Page, BrowserContext } from '@playwright/test';

const panel = (page: Page) => page.getByRole('dialog', { name: /settings/i });
const openSettings = (page: Page) => page.getByRole('button', { name: 'Settings' }).click();
const save = (page: Page) => panel(page).getByRole('button', { name: 'Save', exact: true });
const selectTab = (page: Page, name: RegExp) => panel(page).getByRole('tab', { name }).click();
const openAdvanced = (page: Page) => panel(page).getByRole('button', { name: 'Advanced', exact: true }).click();

async function stored(context: BrowserContext): Promise<Record<string, unknown>> {
  const w = await serviceWorker(context);
  return w.evaluate(() => new Promise((r) => chrome.storage.sync.get('settings', (x) => r((x.settings ?? {}) as Record<string, unknown>))));
}

test.describe('settings panel (draft + Save)', () => {
  test('opens with controls; Save is disabled until an edit, and re-disabled when reverted', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    await openSettings(page);

    await expect(panel(page)).toBeVisible();
    await expect(save(page)).toBeDisabled();

    await selectTab(page, /Media/i);
    const sw = panel(page).getByRole('switch', { name: /exclude base64 images/i });
    await sw.click();
    await expect(save(page)).toBeEnabled();
    await sw.click();
    await expect(save(page)).toBeDisabled();
  });

  test('every switch flips its stored value through Save', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    await openSettings(page);

    const switches: Array<[RegExp, string, (() => Promise<void>) | undefined]> = [
      [/ask where to save/i, 'saveAs', undefined],
      [/exclude base64 images/i, 'excludeBase64Images', () => selectTab(page, /Media/i)],
      [/exclude emoji/i, 'excludeEmoji', undefined],
      [/smart page defaults/i, 'smartPageDefaults', undefined],
      [/resolve exact originals/i, 'resolveOriginals', undefined],
      [/capture video streams/i, 'captureHlsStreams', undefined],
      [/click .*load more/i, 'deepScanClickLoadMore', () => openAdvanced(page)],
      [/show image count/i, 'showImageCount', () => selectTab(page, /Display/i)],
    ];
    const initial: Record<string, boolean> = {};
    for (const [name, key, nav] of switches) {
      if (nav) await nav();
      const sw = panel(page).getByRole('switch', { name });
      initial[key] = (await sw.getAttribute('aria-checked')) === 'true';
      await sw.click();
    }
    await save(page).click();

    const s = await stored(context);
    for (const [, key] of switches) expect(s[key], key).toBe(!initial[key]);
  });

  test('every number field persists through Save', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    await openSettings(page);

    const numbers: Array<[RegExp, string, number, (() => Promise<void>) | undefined]> = [
      [/minimum image size/i, 'minimumImageSize', 250, () => selectTab(page, /Media/i)],
      [/max items/i, 'deepScanMaxItems', 2000, () => openAdvanced(page)],
      [/max time/i, 'deepScanMaxSeconds', 60, undefined],
      [/max scroll steps/i, 'deepScanMaxScrolls', 100, undefined],
      [/thumbnail size/i, 'thumbnailSize', 180, () => selectTab(page, /Display/i)],
      [/preview size/i, 'previewSize', 500, () => openAdvanced(page)],
    ];
    for (const [name, , value, nav] of numbers) {
      if (nav) await nav();
      const field = panel(page).getByRole('spinbutton', { name });
      await field.fill(String(value));
      await field.blur();
    }
    await save(page).click();

    const s = await stored(context);
    for (const [, key, value] of numbers) expect(s[key], key).toBe(value);
  });

  test('text fields (subfolder + filename prefix) persist through Save', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    await openSettings(page);

    await panel(page).getByRole('textbox', { name: /save to subfolder/i }).fill('Media/{domain}');
    await panel(page).getByRole('button', { name: 'Prefixed', exact: true }).click();
    await panel(page).getByRole('textbox', { name: /file name prefix/i }).fill('pic_');
    await save(page).click();

    const s = await stored(context);
    expect(s.downloadPath).toBe('Media/{domain}');
    expect(s.fileNamePrefix).toBe('pic_');
  });

  test('selects (convert format, bubble corner, panel position) persist through Save', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    await openSettings(page);

    await panel(page).getByRole('combobox', { name: /convert images/i }).selectOption('jpeg');
    await selectTab(page, /Display/i);
    await panel(page).getByRole('combobox', { name: /bubble corner/i }).selectOption('top-left');
    await panel(page).getByRole('combobox', { name: /panel position/i }).selectOption('center');
    await save(page).click();

    const s = await stored(context) as { convertImagesTo?: string; bubblePosition?: { corner?: string }; bubblePanelPlacement?: string };
    expect(s.convertImagesTo).toBe('jpeg');
    expect(s.bubblePosition?.corner).toBe('top-left');
    expect(s.bubblePanelPlacement).toBe('center');
  });

  test('naming mode (Original → Prefixed) persists through Save', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    await openSettings(page);
    await panel(page).getByRole('button', { name: 'Prefixed', exact: true }).click();
    await save(page).click();
    expect((await stored(context)).namingMode).toBe('prefixed');
  });

  test('number fields clamp to their bounds on blur', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    await openSettings(page);

    await selectTab(page, /Media/i);
    await openAdvanced(page);
    const maxItems = panel(page).getByRole('spinbutton', { name: /max items/i });
    await maxItems.fill('99999');
    await maxItems.blur();
    await expect(maxItems).toHaveValue('5000');

    const maxTime = panel(page).getByRole('spinbutton', { name: /max time/i });
    await maxTime.fill('1');
    await maxTime.blur();
    await expect(maxTime).toHaveValue('5');
  });

  test('editing then Save applies "Exclude Base64 images" on the next scan', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    expect(await itemCount(page)).toBe(5);

    await openSettings(page);
    await selectTab(page, /Media/i);
    await panel(page).getByRole('switch', { name: /exclude base64 images/i }).click();
    await save(page).click();
    await expect(panel(page)).toHaveCount(0);

    await page.getByRole('button', { name: 'Rescan page' }).click();
    await expectItemCount(page, 2);
  });

  test('Cancel discards the draft (nothing persists)', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    await openSettings(page);
    await selectTab(page, /Media/i);
    await panel(page).getByRole('switch', { name: /exclude emoji/i }).click();
    await panel(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(panel(page)).toHaveCount(0);
    expect((await stored(context)).excludeEmoji).toBeUndefined();
  });

  test('Escape discards the draft (nothing persists)', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    await openSettings(page);
    await selectTab(page, /Media/i);
    await panel(page).getByRole('switch', { name: /resolve exact originals/i }).click();
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    expect((await stored(context)).resolveOriginals).toBeUndefined();
  });

  test('"Notify when downloads finish" persists the intent immediately when enabled', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    await openSettings(page);
    await openAdvanced(page);
    const notify = panel(page).getByRole('switch', { name: /notify when downloads finish/i });
    await notify.click();
    await expect(notify).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await stored(context)).notifyOnComplete).toBe(true);
  });

  test('Export backup confirms it exported', async ({ context }) => {
    const page = await openBubblePage(context, '/media.html');
    await openPanel(page);
    await openSettings(page);
    await selectTab(page, /Data/i);

    await panel(page).getByRole('button', { name: /export backup/i }).click();
    await expect(panel(page).getByText(/backup exported/i)).toBeVisible();
  });
});
