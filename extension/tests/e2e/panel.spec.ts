import { expect, fakeStrata, test } from './extension';

// M0 checkpoint: the side panel opens and shows Strata's /health status.
test('side panel shows model, context and images from /health', async ({ context, extensionId }) => {
  const { url, server } = await fakeStrata({ status: 'ok', max_context: 131072, model: 'fake-model',
    images: true, api_key: false, loaded: true, service: 'strata' });
  const sw = context.serviceWorkers()[0]!;
  await sw.evaluate((endpoint) => chrome.storage.local.set({ endpoint }), url);

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  const status = page.getByTestId('status');
  await expect(status).toHaveAttribute('data-state', 'up');
  await expect(status).toContainText('fake-model');
  await expect(status).toContainText('context 128K');
  await expect(page.getByTestId('images')).toHaveText('images on');
  server.close();
});

test('side panel shows a clear error when Strata is down', async ({ context, extensionId }) => {
  const sw = context.serviceWorkers()[0]!;
  await sw.evaluate(() => chrome.storage.local.set({ endpoint: 'http://127.0.0.1:9' }));
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(page.getByTestId('status')).toHaveAttribute('data-state', 'down');
  await expect(page.getByTestId('status')).toContainText('Strata not reachable at http://127.0.0.1:9');
});
