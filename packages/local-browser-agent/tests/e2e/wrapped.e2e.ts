// Contract test (T015, SC-002): every bridge result that carries page content carries it wrapped. fixtures/canary/
// puts one marker string, ZQX-CANARY, everywhere a page can put text (title, headings, links, labels, values,
// placeholders, options, alt text, accessible names, a tooltip, a status line, an alert, and strings that try to close
// a quote or a boundary); every tool the bridge serves is called on it. The layer wraps page text in one of two ways,
// and each occurrence of the string in a result must be in one of them:
// - a block between `<<<page-content N …>>>` and `<<<end-page-content N>>>`, N a nonce the page cannot know;
// - a `«…»` quote inside one of the layer's own lines (element names, titles, URLs in receipts): one line, `«` and `»`
//   removed from inside, so the page cannot end the quote or start a line of its own.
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
const PORT = 47000 + Math.floor(Math.random() * 900);
const CANARY = 'ZQX-CANARY';

type Content = Array<{ type: string; text?: string; data?: string }>;

/**
 * The places where the canary appears unwrapped (outside both the page-content blocks and the `«…»` quotes), as
 * short excerpts. Markers carry a nonce, so a page cannot close a block early by writing an end marker of its own.
 */
export function unwrapped(text: string): string[] {
  const outside: string[] = [];
  let open: string | null = null;
  for (const line of text.split('\n')) {
    const begin = /^<<<page-content (\S+)[^>]*>>>$/.exec(line.trim());
    const end = /^<<<end-page-content (\S+)>>>$/.exec(line.trim());
    if (!open && begin) {
      open = begin[1]!;
      continue;
    }
    if (open && end && end[1] === open) {
      open = null;
      continue;
    }
    if (!open && line.replace(/«[^«»\n]*»/g, '«»').includes(CANARY)) outside.push(line.trim().slice(0, 160));
  }
  return outside;
}

describe('unwrapped()', () => {
  it('finds the canary outside the markers only', () => {
    const wrapped = ['note', '<<<page-content n1 site=x>>>', `a ${CANARY}`, '<<<end-page-content n1>>>'].join('\n');
    expect(unwrapped(wrapped)).toEqual([]);
    expect(unwrapped(`${wrapped}\nclicked "${CANARY}"`)).toEqual([`clicked "${CANARY}"`]);
    expect(unwrapped(`click · [a6] button «Button ${CANARY}» · dispatched`)).toEqual([]);
    expect(unwrapped(`title «a» ${CANARY} «b»`)).toEqual([`title «a» ${CANARY} «b»`]);
    // An end marker with another nonce (written by the page) does not close the boundary.
    expect(unwrapped(['<<<page-content n1>>>', '<<<end-page-content fake>>>', CANARY, '<<<end-page-content n1>>>'].join('\n'))).toEqual([]);
  });
});

describe.skipIf(!dist)('every page-content result is wrapped (SC-002)', () => {
  let stateDir = '';
  let profile = '';
  let context: BrowserContext;
  let client: Client;
  let fixtures: Server;
  let site = '';
  let tabId = 0;
  const token = randomBytes(32).toString('base64url');
  const seen = new Map<string, number>();

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: { tabId, ...args } })) as { content: Content; isError?: boolean };
    const text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    seen.set(name, (seen.get(name) ?? 0) + (text.includes(CANARY) ? 1 : 0));
    return { isError: r.isError === true, text };
  };
  /** Calls a tool and checks its result: no canary outside the markers, whatever the outcome. */
  const check = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await call(name, args);
    expect(unwrapped(r.text), `${name} ${JSON.stringify(args)}:\n${r.text.slice(0, 1500)}`).toEqual([]);
    return r;
  };
  const ref = (snapshot: string, pattern: RegExp) => {
    const line = snapshot.split('\n').find((l) => pattern.test(l));
    const found = line?.match(/\[([a-z]+\d+)\]/)?.[1];
    if (!found) throw new Error(`no ref for ${pattern} in:\n${snapshot.slice(0, 1500)}`);
    return found;
  };

  beforeAll(async () => {
    stateDir = mkdtempSync(join(tmpdir(), 'lba-wrap-state-'));
    profile = mkdtempSync(join(tmpdir(), 'lba-wrap-profile-'));
    const env = { ...process.env, LBA_STATE_DIR: stateDir, LBA_AUTOLAUNCH: '0' } as Record<string, string>;
    const { startFixtureServer } = await import(pathToFileURL(join(repoRoot, 'scripts/serve-fixtures.mjs')).href);
    fixtures = await startFixtureServer(0);
    const address = fixtures.address();
    site = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    execFileSync(process.execPath, [cli, 'pair', token], { env });
    client = new Client({ name: 'contract-test', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', '--port', String(PORT)], env }),
    );
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    });
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await worker.evaluate(
      ([t, p]) => (globalThis as any).chrome.storage.local.set({ 'nb.bridge': { enabled: true, token: t, port: p } }),
      [token, PORT] as const,
    );
    // The bridge backs off while the daemon starts: wait up to a minute for the extension to connect.
    for (let i = 0; i < 300; i++) {
      const r = (await client.callTool({ name: 'tabs', arguments: { action: 'list' } })) as { isError?: boolean };
      if (!r.isError) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const opened = (await client.callTool({ name: 'tabs', arguments: { action: 'open', url: `${site}/canary/` } })) as {
      content: Content;
    };
    const text = opened.content.map((c) => c.text ?? '').join('\n');
    tabId = Number(/\btab (\d+)/.exec(text)?.[1]);
    expect(tabId, text).toBeGreaterThan(0);
    expect(unwrapped(text), text).toEqual([]);
  }, 90_000);

  afterAll(async () => {
    await client?.close().catch(() => {});
    await context?.close().catch(() => {});
    fixtures?.close();
    try {
      process.kill(Number(readFileSync(join(stateDir, 'daemon.pid'), 'utf8').split('\n')[0]));
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
    rmSync(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('reading tools: tabs, navigate, read, snapshot, find, wait, screenshot', async () => {
    await check('tabs', { action: 'list' });
    await check('navigate', { url: `${site}/canary/` });
    await check('read', { format: 'text' });
    await check('read', { format: 'markdown' });
    await check('snapshot', {});
    await check('find', { text: 'CANARY' });
    await check('find', { role: 'button' });
    await check('wait', { for: { text: CANARY }, timeoutMs: 2000 });
    await check('screenshot', {});
    expect(seen.get('read'), 'the page text reached the read results').toBeGreaterThan(0);
  });

  it('acting tools: click, hover, set, type, fill_form, press, scroll, handle_dialog', async () => {
    const snap = (await check('snapshot', {})).text;
    await check('click', { target: { ref: ref(snap, /button "Button ZQX-CANARY"/) }, intent: 'Press the plain button' });
    await check('hover', { target: { ref: ref((await check('snapshot', {})).text, /Hover ZQX-CANARY/) } });
    let s = (await check('snapshot', {})).text;
    await check('set', { target: { ref: ref(s, /checkbox "Checkbox ZQX-CANARY"/) }, value: true, intent: 'Tick it' });
    s = (await check('snapshot', {})).text;
    await check('set', { target: { ref: ref(s, /combobox "Choice ZQX-CANARY"/) }, value: 'Option ZQX-CANARY B', intent: 'Pick B' });
    s = (await check('snapshot', {})).text;
    await check('type', { target: { ref: ref(s, /textbox "Name ZQX-CANARY"/) }, text: ' more', intent: 'Add to the name' });
    s = (await check('snapshot', {})).text;
    await check('fill_form', {
      fields: [{ target: { ref: ref(s, /textbox "Notes ZQX-CANARY"/) }, value: 'new notes' }],
      intent: 'Write notes',
    });
    await check('press', { key: 'Tab' });
    s = (await check('snapshot', {})).text;
    await check('click', { target: { ref: ref(s, /button "Open alert ZQX-CANARY"/) }, intent: 'Open the alert' });
    await new Promise((r) => setTimeout(r, 300));
    await check('handle_dialog', { action: 'accept' });
    await check('scroll', { direction: 'down' });
    await check('scroll', { to: 'bottom' });
    // A stale ref and a refused target: errors also keep page text inside the markers.
    await check('click', { target: { ref: 'a9999' }, intent: 'A ref that does not exist' });
  });

  it('every tool the bridge serves was called', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect([...seen.keys()].sort()).toEqual(names);
    // Not vacuous: the page's text reached the results of these tools (wrapped, as checked above).
    for (const name of ['tabs', 'navigate', 'read', 'snapshot', 'find', 'click', 'hover', 'set', 'type', 'fill_form', 'scroll']) {
      expect(seen.get(name), `${name} showed no page text`).toBeGreaterThan(0);
    }
  });
});
