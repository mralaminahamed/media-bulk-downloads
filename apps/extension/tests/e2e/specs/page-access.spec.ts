import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect } from '../fixtures/extension';

test('a tab the extension is not running in can be reloaded from the error message', async ({ context, extensionId }) => {
  // The first load never finishes, so the browser never starts the content script.
  let loads = 0;
  const server = createServer((req, res) => {
    if (req.url !== '/') return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html' });
    res.write('<!doctype html><title>Slow</title><img alt="Photo" width="300" height="300" src="/photo.png">');
    if (++loads > 1) res.end();
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  try {
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.getByText("doesn't let extensions read")).toBeVisible();

    // The popup scans the active tab, so it stays in the background from here on.
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { waitUntil: 'commit' });
    await page.bringToFront();
    await popup.getByRole('button', { name: 'Try again' }).dispatchEvent('click');
    await popup.getByRole('button', { name: 'Reload this tab' }).dispatchEvent('click');
    await expect(popup.getByRole('button', { name: 'View Details' })).toHaveCount(1);
    expect(loads).toBe(2);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
