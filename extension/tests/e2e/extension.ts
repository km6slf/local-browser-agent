import { test as base, chromium, type BrowserContext } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const extPath = resolve(fileURLToPath(new URL('../../.output/chrome-mv3', import.meta.url)));

/** A fake Strata /health so e2e never depends on the real server. */
export function fakeStrata(body: object): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    if (req.url === '/health') res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    else res.writeHead(404).end();
  });
  return new Promise((ok) =>
    server.listen(0, '127.0.0.1', () => {
      const a = server.address();
      ok({ url: `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`, server });
    }),
  );
}

export const test = base.extend<{ context: BrowserContext; extensionId: string }>({
  context: async ({ channel }, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: channel ?? 'chromium',
      args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
    });
    await use(context);
    await context.close();
  },
  extensionId: async ({ context }, use) => {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker');
    await use(new URL(sw.url()).host);
  },
});
export const expect = test.expect;
