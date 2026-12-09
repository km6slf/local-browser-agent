// `launch`: a browser with a profile of its own and the forked nanobrowser loaded, its bridge turned on with the paired
// token, starting with one tab and the side panel open on every tab. The launcher holds DevTools over the browser's
// pipe for as long as the browser runs: Chrome opens a side panel only in a user's gesture, which DevTools can give.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { CdpPipe, type CdpEvent } from './cdp-pipe.js';
import { applyModelScript, type NanobrowserModel } from './model.js';

export interface LaunchOptions {
  /** The browser program: "edge" (default on Windows), or a path to a Chromium-based browser. */
  browser?: string;
  extensionDir: string;
  profileDir: string;
  /** The bridge token the extension presents to the daemon. */
  token: string;
  port: number;
  /** The model for nanobrowser's own agent, set when it has none. */
  model?: NanobrowserModel;
  /** Open nanobrowser's side panel on each tab (default true). */
  panel?: boolean;
  log?: (line: string) => void;
}

export interface Launched {
  child: ChildProcess;
  cdp: CdpPipe;
  extensionId: string;
  /** Resolves when the browser has exited. */
  exited: Promise<void>;
}

const EDGE_PATHS = [
  join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  '/usr/bin/microsoft-edge',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

/** The browser to start: a path as given, or Edge where it is installed. */
export function findBrowser(choice = 'edge'): string | null {
  if (choice !== 'edge') return existsSync(choice) ? choice : null;
  return EDGE_PATHS.find((path) => existsSync(path)) ?? null;
}

/**
 * The ID Chromium gives an unpacked extension without a manifest key: the SHA-256 of its absolute path (UTF-16 on
 * Windows), its first 32 hex digits written as the letters a-p. Lets `launch` check the pairing before starting.
 */
export function extensionIdForPath(dir: string, platform: NodeJS.Platform = process.platform): string {
  const path = resolve(dir);
  const bytes = Buffer.from(platform === 'win32' ? path.charAt(0).toUpperCase() + path.slice(1) : path, platform === 'win32' ? 'utf16le' : 'utf8');
  return [...createHash('sha256').update(bytes).digest('hex').slice(0, 32)]
    .map((h) => String.fromCharCode(97 + parseInt(h, 16)))
    .join('');
}

/** Chromium's time in preferences: microseconds since 1601-01-01, as a string. */
export function chromiumTime(date: Date): string {
  return String((BigInt(date.getTime()) + 11_644_473_600_000n) * 1000n);
}

/**
 * Edge asks at every start to turn off extensions in developer mode, and one click on its default button turns
 * nanobrowser off. No switch hides it; its "Not now" writes a snooze time into the profile, which is set here far ahead
 * before the browser starts. Other preferences in the file are kept.
 */
export function snoozeDevModeWarning(profileDir: string, until = new Date(Date.UTC(2100, 0, 1))): void {
  const dir = join(profileDir, 'Default');
  const file = join(dir, 'Preferences');
  let prefs: Record<string, unknown> = {};
  try {
    prefs = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    /* a new profile, or unreadable: start from an empty one */
  }
  const extensions = (prefs.extensions ??= {}) as Record<string, unknown>;
  const ui = (extensions.ui ??= {}) as Record<string, unknown>;
  ui.dev_mode_warning_snooze_end_time = chromiumTime(until);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(prefs));
}

export function browserArgs(options: Pick<LaunchOptions, 'extensionDir' | 'profileDir'>): string[] {
  return [
    `--user-data-dir=${options.profileDir}`,
    `--disable-extensions-except=${options.extensionDir}`,
    `--load-extension=${options.extensionDir}`,
    '--remote-debugging-pipe',
    '--no-first-run',
    '--no-default-browser-check',
    // No "didn't shut down correctly" bubble after the window was closed by force.
    '--hide-crash-restore-bubble',
    // A profile the agent drives keeps no account: Edge otherwise signs it in to the Windows user's Microsoft account
    // and syncs its passwords, history and favorites into it.
    '--disable-sync',
    // msTieUnpackedExtensionsToDevMode: Edge keeps an unpacked extension on only while developer mode is on, so
    // nanobrowser would be off from the second start of the profile.
    '--disable-features=msImplicitSignin,msTieUnpackedExtensionsToDevMode',
  ];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
}

async function targets(cdp: CdpPipe): Promise<TargetInfo[]> {
  return (await cdp.send<{ targetInfos: TargetInfo[] }>('Target.getTargets')).targetInfos;
}

/** Evaluates in a target, through a session that is detached again. */
async function evaluate(cdp: CdpPipe, targetId: string, expression: string, userGesture = false): Promise<unknown> {
  const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
  try {
    const result = await cdp.send<{
      result?: { value?: unknown };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture },
      sessionId,
    );
    const failed = result.exceptionDetails;
    if (failed) throw new Error(failed.exception?.description ?? failed.text ?? 'evaluation failed');
    return result.result?.value;
  } finally {
    await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
  }
}

export async function launchBrowser(options: LaunchOptions): Promise<Launched> {
  const log = options.log ?? (() => undefined);
  const program = findBrowser(options.browser);
  if (!program) throw new Error(`No browser found (${options.browser ?? 'edge'}). Give one with --browser <path>.`);
  if (!existsSync(join(options.extensionDir, 'manifest.json'))) {
    throw new Error(`No extension at ${options.extensionDir} (no manifest.json). Run \`local-browser-agent install\`.`);
  }
  snoozeDevModeWarning(options.profileDir);
  const child = spawn(program, browserArgs(options), { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const cdp = new CdpPipe(child.stdio[3] as Writable, child.stdio[4] as Readable);
  log(`started ${program}`);
  try {
    return await prepare(cdp, child, exited, options, log);
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function prepare(
  cdp: CdpPipe,
  child: ChildProcess,
  exited: Promise<void>,
  options: LaunchOptions,
  log: (line: string) => void,
): Promise<Launched> {

  // nanobrowser's service worker. Edge runs extensions of its own too, so it is found by the ID its path gives it.
  const prefix = `chrome-extension://${extensionIdForPath(options.extensionDir)}/`;
  let worker: TargetInfo | undefined;
  for (let i = 0; i < 100 && !worker; i++) {
    worker = (await targets(cdp)).find((t) => t.type === 'service_worker' && t.url.startsWith(prefix));
    if (!worker) await sleep(150);
  }
  if (!worker) {
    const already = child.exitCode !== null;
    throw new Error(
      already
        ? 'The browser handed the window to one already open with this profile. Use that window, or close it and launch again.'
        : 'The browser did not load the extension. Branded Chrome ignores --load-extension; use Edge.',
    );
  }
  const extensionId = new URL(worker.url).host;
  await evaluate(
    cdp,
    worker.targetId,
    `chrome.storage.local.set({ 'nb.bridge': { enabled: true, token: ${JSON.stringify(options.token)}, port: ${Number(options.port)} } })`,
  );
  log(`extension ${extensionId}: bridge on`);
  if (options.model) {
    const done = await evaluate(cdp, worker.targetId, applyModelScript(options.model));
    log(`model: ${String(done)}`);
  }
  await tidyTabs(cdp);
  if (options.panel !== false) await followTabsWithPanel(cdp, extensionId, worker.targetId, log);
  return { child, cdp, extensionId, exited };
}

/** One tab at start: nanobrowser's welcome page (it opens on every start of an unpacked build) is closed. */
async function tidyTabs(cdp: CdpPipe): Promise<void> {
  await sleep(2_000);
  const pages = (await targets(cdp)).filter((t) => t.type === 'page');
  const welcome = pages.filter((t) => t.url.endsWith('/welcome.html'));
  const others = pages.filter((t) => !t.url.endsWith('/welcome.html'));
  if (!others.length && welcome.length) await cdp.send('Target.createTarget', { url: 'about:blank' });
  for (const page of welcome) await cdp.send('Target.closeTarget', { targetId: page.targetId }).catch(() => undefined);
}

/**
 * nanobrowser's side panel on every tab, yours or the agent's: opened from an extension page (an open side panel, or a
 * short-lived options page) with a gesture given through DevTools. A panel the user closes stays closed.
 */
async function followTabsWithPanel(
  cdp: CdpPipe,
  extensionId: string,
  workerId: string,
  log: (line: string) => void,
): Promise<void> {
  const seen = new Set<number>();
  let busy = Promise.resolve();
  const sweep = () =>
    (busy = busy
      .then(async () => {
        // The worker can list the tabs, though not open a panel: a page is needed only when there is a new tab.
        const fresh = (await evaluate(
          cdp,
          workerId,
          `(async () => (await chrome.tabs.query({})).filter(t => !/^chrome-extension:|^devtools:/.test(t.url || t.pendingUrl || '')).map(t => t.id))()`,
        )) as number[];
        if (!(fresh ?? []).some((id) => !seen.has(id))) return;
        const all = await targets(cdp);
        let host = all.find((t) => t.url === `chrome-extension://${extensionId}/sidepanel.html`);
        let temporary: string | null = null;
        if (!host) {
          const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', {
            url: `chrome-extension://${extensionId}/options.html`,
            background: true,
          });
          temporary = targetId;
          await sleep(500);
          host = { targetId, type: 'page', url: '' };
        }
        try {
          const opened = (await evaluate(
            cdp,
            host.targetId,
            `(async () => {
              const seen = new Set(${JSON.stringify([...seen])});
              const tabs = (await chrome.tabs.query({})).filter(t => !/^chrome-extension:|^devtools:/.test(t.url || t.pendingUrl || '') && !seen.has(t.id));
              for (const t of tabs) {
                chrome.sidePanel.setOptions({ tabId: t.id, path: 'sidepanel.html', enabled: true });
                chrome.sidePanel.open({ tabId: t.id }).catch(() => undefined);
              }
              return tabs.map(t => t.id);
            })()`,
            true,
          )) as number[];
          for (const id of opened ?? []) seen.add(id);
        } finally {
          if (temporary) await cdp.send('Target.closeTarget', { targetId: temporary }).catch(() => undefined);
        }
      })
      .catch((error: unknown) => log(`side panel not opened: ${(error as Error).message}`)));
  await cdp.send('Target.setDiscoverTargets', { discover: true });
  cdp.on((event: CdpEvent) => {
    if (event.method !== 'Target.targetCreated') return;
    const info = event.params.targetInfo as TargetInfo | undefined;
    if (info?.type === 'page' && !info.url.startsWith('chrome-extension://')) setTimeout(() => void sweep(), 300);
  });
  await sweep();
}
