// `launch`: a browser with a profile of its own and the forked nanobrowser loaded, its bridge turned on with the paired
// token, starting with one tab and the side panel open on every tab. The launcher holds DevTools over the browser's
// pipe for as long as the browser runs: Chrome opens a side panel only in a user's gesture, which DevTools can give.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { CdpPipe, type CdpEvent } from './cdp-pipe.js';
import { applyModelScript, type NanobrowserModel } from './model.js';

export interface LaunchOptions {
  /** The browser: "brave", "edge" or "chrome" where installed, or a path to a Chromium-based browser. */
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

const LOCAL = process.env.LOCALAPPDATA ?? '';
const PF = process.env.ProgramFiles ?? 'C:\Program Files';
const PF86 = process.env['ProgramFiles(x86)'] ?? 'C:\Program Files (x86)';

/** Where each browser is installed, per platform. */
export const BROWSERS: Record<string, string[]> = {
  brave: [
    join(LOCAL, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    join(PF, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    join(PF86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    '/usr/bin/brave-browser',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ],
  edge: [
    join(PF86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(PF, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    '/usr/bin/microsoft-edge',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ],
  chrome: [
    join(PF, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(LOCAL, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ],
};

/**
 * The recommended browser that is installed: Brave, else Edge, else Chrome for Testing (downloaded by `launch`). Google
 * Chrome can't load the extension.
 */
export function defaultBrowser(): 'brave' | 'edge' | 'chrome-for-testing' {
  return findBrowser('brave') ? 'brave' : findBrowser('edge') ? 'edge' : 'chrome-for-testing';
}

/** The browser to start: a name from BROWSERS where it is installed, or a path as given. */
export function findBrowser(choice: string = defaultBrowser()): string | null {
  if (choice === 'chrome-for-testing') return null;
  const known = BROWSERS[choice];
  if (known) return known.find((path) => path && existsSync(path)) ?? null;
  return existsSync(choice) ? choice : null;
}

/**
 * The ID Chromium gives an unpacked extension without a manifest key: the SHA-256 of its absolute path (UTF-16 on
 * Windows), its first 32 hex digits written as the letters a-p. Lets `launch` check the pairing before starting.
 */
export function extensionIdForPath(dir: string, platform: NodeJS.Platform = process.platform): string {
  const path = (platform === 'win32' ? win32 : posix).resolve(dir);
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
 * The profile's preferences before the browser starts; the others in the file are kept.
 * - Edge asks at every start to turn off extensions in developer mode, and one click on its default button turns
 *   nanobrowser off. No switch hides it; its "Not now" writes a snooze time, set here far ahead.
 * - The last exit is marked normal, so a browser closed by force does not offer to restore its tabs.
 */
export function prepareProfile(profileDir: string, until = new Date(Date.UTC(2100, 0, 1))): void {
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
  const profile = (prefs.profile ??= {}) as Record<string, unknown>;
  profile.exit_type = 'Normal';
  profile.exited_cleanly = true;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(prefs));
}

/**
 * Brave and Chrome keep running an extension's cached service worker after its files change on disk, even across a
 * restart, so a rebuilt extension went on running its old background code. When the build differs from the one this
 * profile last started with, the profile's service-worker cache is cleared before the browser starts. The profile is
 * the agent's own, so sites' service workers there simply register again. Returns whether it was cleared.
 */
export function refreshWorkerCache(profileDir: string, extensionDir: string): boolean {
  let worker = 'background.js';
  try {
    const manifest = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8')) as {
      background?: { service_worker?: string };
    };
    worker = manifest.background?.service_worker ?? worker;
  } catch {
    /* checked by the caller */
  }
  let build: string;
  try {
    build = createHash('sha256').update(readFileSync(join(extensionDir, worker))).digest('hex');
  } catch {
    return false;
  }
  const stamp = join(profileDir, 'lba-extension-build');
  const last = existsSync(stamp) ? readFileSync(stamp, 'utf8').trim() : null;
  if (last === build) return false;
  rmSync(join(profileDir, 'Default', 'Service Worker'), { recursive: true, force: true });
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(stamp, build);
  return last !== null;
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

/**
 * Chromium on Linux needs its sandbox: Ubuntu 23.10 and later allow the user namespaces it uses only to programs with
 * an AppArmor profile, which Brave's and Edge's packages install and a downloaded Chrome for Testing has not. `launch`
 * does not turn the sandbox off; the user installs a browser or adds the profile.
 */
export function sandboxHelp(program: string): string {
  return (
    `The browser could not start its sandbox (${program}). On Ubuntu 23.10 and later, a browser that was not installed ` +
    'as a package needs an AppArmor profile to use it. Install Brave or Edge from their packages (recommended), or ' +
    'add a profile for this program as described in ' +
    'https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md.'
  );
}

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
  if (!program) {
    throw new Error(`${options.browser ?? 'Brave or Edge'} is not installed. Install Brave (brave.com), or give a browser with --browser <path>.`);
  }
  if (!existsSync(join(options.extensionDir, 'manifest.json'))) {
    throw new Error(`No extension at ${options.extensionDir} (no manifest.json). Run \`local-browser-agent install\`.`);
  }
  prepareProfile(options.profileDir);
  if (refreshWorkerCache(options.profileDir, options.extensionDir)) log('extension rebuilt: cleared the old cached background code');
  // For development only: a DevTools port on this machine, so test scripts can drive the side panel.
  const devPort = process.env.LBA_CDP_PORT;
  const args = [...browserArgs(options), ...(devPort ? [`--remote-debugging-port=${Number(devPort)}`] : [])];
  if (devPort) log(`WARNING: DevTools port ${Number(devPort)} is open (LBA_CDP_PORT): other programs here can drive this browser`);
  const child = spawn(program, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  // The browser's last words, kept short: why it exited at start, if it did.
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-4096);
  });
  const cdp = new CdpPipe(child.stdio[3] as Writable, child.stdio[4] as Readable);
  log(`started ${program}`);
  try {
    return await prepare(cdp, child, exited, options, log);
  } catch (error) {
    child.kill();
    if (cdp.closed && /No usable sandbox/i.test(stderr)) throw new Error(sandboxHelp(program));
    if (cdp.closed) {
      throw new Error(
        'The browser exited at start: a window with this profile is open or still closing. Close it, or wait a moment and launch again.',
      );
    }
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
        : 'The browser did not load the extension. Google Chrome ignores --load-extension since version 137; use Brave or Edge.',
    );
  }
  const extensionId = new URL(worker.url).host;
  // Brave lists the worker before its extension APIs exist: wait until they do.
  for (let i = 0; ; i++) {
    const ready = await evaluate(cdp, worker.targetId, `typeof chrome === 'object' && !!chrome.storage`).catch(() => false);
    if (ready) break;
    if (i >= 50) throw new Error('nanobrowser started, but its service worker never became ready.');
    await sleep(200);
  }
  // Tabs first, the bridge last: once the bridge is on, an agent waiting for this browser opens its tab at once, and a
  // tidy-up after that would close the agent's tab as a leftover.
  await tidyTabs(cdp, worker.targetId);
  if (options.model) {
    const done = await evaluate(cdp, worker.targetId, applyModelScript(options.model));
    log(`model: ${String(done)}`);
  }
  await evaluate(
    cdp,
    worker.targetId,
    `chrome.storage.local.set({ 'nb.bridge': { enabled: true, token: ${JSON.stringify(options.token)}, port: ${Number(options.port)} } })`,
  );
  log(`extension ${extensionId}: bridge on`);
  if (options.panel !== false) await followTabsWithPanel(cdp, extensionId, worker.targetId, log);
  return { child, cdp, extensionId, exited };
}

/**
 * One tab at start. Brave reopens the last session's tabs (its startup setting is protected, so it can't be preset),
 * and nanobrowser opens its welcome page at every start of an unpacked build. The profile is the agent's, so a new tab
 * page is kept and the rest closed; the tab kept is chosen first, so the window never loses its last tab.
 */
export function tabsToClose<T extends string | number>(
  pages: { targetId: T; url: string; agent?: boolean }[],
): { keep: T | null; close: T[] } {
  const blank = /^(chrome|edge|brave):\/\/(newtab|new-tab-page)\/?$|^about:blank$/;
  // A tab an agent works in is never closed: a waiting agent can open its tab while the browser is still starting.
  const keep = pages.find((p) => !p.agent && blank.test(p.url)) ?? pages.find((p) => p.agent) ?? null;
  return { keep: keep?.targetId ?? null, close: pages.filter((p) => p !== keep && !p.agent).map((p) => p.targetId) };
}

/**
 * Through nanobrowser's worker: its tab records (`nb.scope`) and the tab groups it puts the agent's tabs in tell an
 * agent's tab from a restored one, which DevTools targets cannot.
 */
async function tidyTabs(cdp: CdpPipe, workerId: string): Promise<void> {
  await sleep(2_000);
  const pages = (await evaluate(
    cdp,
    workerId,
    `(async () => {
      const scope = ((await chrome.storage.session.get('nb.scope'))['nb.scope'] || { tabs: {} }).tabs || {};
      return (await chrome.tabs.query({}))
        .filter(t => !/^devtools:/.test(t.url || t.pendingUrl || ''))
        .map(t => ({ targetId: t.id, url: t.url || t.pendingUrl || '', agent: String(t.id) in scope || t.groupId > -1 }));
    })()`,
  )) as { targetId: number; url: string; agent: boolean }[];
  const { keep, close } = tabsToClose(pages ?? []);
  if (!keep && close.length) await evaluate(cdp, workerId, `chrome.tabs.create({ url: 'about:blank' }).then(() => true)`);
  if (close.length) await evaluate(cdp, workerId, `chrome.tabs.remove(${JSON.stringify(close)}).then(() => true, () => false)`);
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
