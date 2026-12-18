// End to end, the hardening acceptance (spec US6, T031): two MCP clients at once, each in its own layer session and
// tab scope; nanobrowser's service worker restarting under a connected client; and budgets that end as errors.
//   NANOBROWSER_DIST=<fork>/dist npm run test:e2e
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type BrowserContext } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const cli = resolve(here, '../../dist/cli.js');
const repoRoot = resolve(here, '../../../..');
const dist = process.env.NANOBROWSER_DIST;
const PORT = 46000 + Math.floor(Math.random() * 900);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Content = Array<{ type: string; text?: string }>;
type Call = (name: string, args?: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;

describe.skipIf(!dist)('hardening: several clients, a worker restart, budgets', () => {
  let stateDir = '';
  let profile = '';
  let context: BrowserContext;
  let fixtures: Server;
  let site = '';
  let extensionId = '';
  const clients: Client[] = [];
  const token = randomBytes(32).toString('base64url');
  let env: Record<string, string> = {};

  async function mcpClient(name: string): Promise<Call> {
    const client = new Client({ name, version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', '--port', String(PORT)], env }),
    );
    clients.push(client);
    return async (tool, args = {}) => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { content: Content; isError?: boolean };
      return { isError: r.isError, text: r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n') };
    };
  }

  /** Until a call works (the browser connected), or the time is up; how long it took. */
  async function untilConnected(call: Call, ms: number): Promise<number> {
    const start = Date.now();
    while (Date.now() - start < ms) {
      if (!(await call('tabs', { action: 'list' })).isError) return Date.now() - start;
      await sleep(100);
    }
    return Infinity;
  }

  const tabIdIn = (text: string, path: string): number | undefined => {
    const line = text.split('\n').find((l) => l.includes(path));
    const m = line?.match(/\btab(?:Id)?[ :=#]*(\d+)|\[(\d+)\]|^\D*(\d+)/i);
    return m ? Number(m[1] ?? m[2] ?? m[3]) : undefined;
  };

  beforeAll(async () => {
    stateDir = mkdtempSync(join(tmpdir(), 'lba-e2e-state-'));
    profile = mkdtempSync(join(tmpdir(), 'lba-e2e-profile-'));
    // No browser of its own: this test's browser is Playwright's.
    env = { ...process.env, LBA_STATE_DIR: stateDir, LBA_AUTOLAUNCH: '0' } as Record<string, string>;
    const { startFixtureServer } = await import(pathToFileURL(join(repoRoot, 'scripts/serve-fixtures.mjs')).href);
    fixtures = await startFixtureServer(0);
    const address = fixtures.address();
    site = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    execFileSync(process.execPath, [cli, 'pair', token], { env });
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    });
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    extensionId = new URL(worker.url()).host;
    await worker.evaluate(
      ([t, p]) => (globalThis as any).chrome.storage.local.set({ 'nb.bridge': { enabled: true, token: t, port: p } }),
      [token, PORT] as const,
    );
  }, 60_000);

  afterAll(async () => {
    for (const c of clients) await c.close().catch(() => {});
    await context?.close().catch(() => {});
    fixtures?.close();
    try {
      process.kill(Number(readFileSync(join(stateDir, 'daemon.pid'), 'utf8').split('\n')[0]));
    } catch {}
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true });
  });

  let a: Call;
  let b: Call;

  it('gives two clients a session each: neither sees nor reads the other’s tabs', async () => {
    a = await mcpClient('opencode');
    b = await mcpClient('pi');
    expect(await untilConnected(a, 30_000)).toBeLessThan(30_000);
    expect((await a('tabs', { action: 'open', url: `${site}/article/` })).isError).toBeFalsy();
    expect((await b('tabs', { action: 'open', url: `${site}/shop/` })).isError).toBeFalsy();
    const listA = (await a('tabs', { action: 'list' })).text;
    const listB = (await b('tabs', { action: 'list' })).text;
    expect(listA).toContain('/article/');
    expect(listA).not.toContain('/shop/');
    expect(listB).toContain('/shop/');
    expect(listB).not.toContain('/article/');
    const articleTab = tabIdIn(listA, '/article/');
    expect(articleTab, listA).toBeTypeOf('number');
    const foreign = await b('read', { tabId: articleTab });
    if (process.env.LBA_DEBUG) console.log(listA, '\n---\n', foreign.text);
    expect(foreign.isError, foreign.text).toBe(true);
    expect(foreign.text).not.toContain('Holloway-Strand');
    expect((await a('read', {})).text).toContain('Holloway-Strand');
  });

  it('reconnects within 5 s of the worker starting again; old refs fail closed; the next call works', async () => {
    await a('navigate', { url: `${site}/shop/` });
    const snap = await a('snapshot', {});
    const ref = snap.text.match(/\[([a-z]+\d+)\] button "Add Enamel Camp Mug to cart"/)?.[1];
    expect(ref, snap.text.slice(0, 300)).toBeTruthy();

    // The worker stops, as Chrome stops an idle or crashed worker.
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const { targetInfos } = await cdp.send('Target.getTargets');
    const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(extensionId));
    expect(sw).toBeTruthy();
    await cdp.send('Target.closeTarget', { targetId: sw!.targetId });
    await sleep(500);
    expect((await a('tabs', { action: 'list' })).isError).toBe(true);

    // Anything that starts the worker again (here an extension page; else the next alarm, within 30 s).
    const started = Date.now();
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    expect(await untilConnected(a, 10_000)).toBeLessThan(10_000);
    expect(Date.now() - started).toBeLessThan(5_000);

    const stale = await a('click', { target: { ref }, intent: 'Add the mug to the cart' });
    expect(stale.isError, stale.text).toBe(true);
    expect(stale.text).toMatch(/ref|tab|session|snapshot/i);
    expect((await a('tabs', { action: 'open', url: `${site}/shop/` })).isError).toBeFalsy();
    expect((await a('find', { name: 'Add Enamel Camp Mug to cart' })).isError).toBeFalsy();
    expect((await b('tabs', { action: 'list' })).isError).toBeFalsy();
  }, 60_000);

  it('ends a wait that runs past its budget with an error that says so', async () => {
    const r = await a('wait', { text: 'This text is never on the page', timeoutMs: 1500 });
    expect(r.isError, r.text).toBe(true);
    expect(r.text).toMatch(/time|budget|did not/i);
  });
});
