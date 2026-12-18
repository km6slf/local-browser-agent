// Test browser for the bridge: Playwright's Chromium with the forked nanobrowser loaded, its bridge turned on with the
// paired token, and its side panel open on every tab. For trying the bridge and for development; your everyday browser
// with the extension installed does not need it.
//
//   node scripts/test-browser.cjs <fork>/dist [profile-dir] [token]
//
// - profile-dir: kept between runs, so nanobrowser's settings (model providers, keys) and conversations stay.
//   Default: test-profile in the state directory (LBA_STATE_DIR, else %LOCALAPPDATA%\local-browser-agent on Windows,
//   else $XDG_STATE_HOME or ~/.local/state, /local-browser-agent).
// - token: default, the one `local-browser-agent pair` stored (pairing.json in the state directory).
// - CDP_PORT=<n>: also listen for DevTools on 127.0.0.1:<n>, for inspection.
// - NB_PANEL=0: do not open the side panel on each tab.
// - LBA_PORT=<n>: the daemon's port, if not 47811.
//
// Needs Playwright's Chromium once: `cd packages/local-browser-agent && npx playwright install chromium`.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(path.join(__dirname, '..', 'packages', 'local-browser-agent', 'node_modules', 'playwright'));

function stateDir() {
  if (process.env.LBA_STATE_DIR) return process.env.LBA_STATE_DIR;
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'local-browser-agent');
  }
  const xdg = process.env.XDG_STATE_HOME;
  return path.join(xdg ? xdg : path.join(os.homedir(), '.local', 'state'), 'local-browser-agent');
}

function pairedToken() {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateDir(), 'pairing.json'), 'utf8')).token ?? null;
  } catch {
    return null;
  }
}

const [dist, profileArg, tokenArg] = process.argv.slice(2);
if (!dist || !fs.existsSync(path.join(dist, 'manifest.json'))) {
  console.error('usage: node scripts/test-browser.cjs <nanobrowser fork>/dist [profile-dir] [token]');
  process.exit(2);
}
const profile = profileArg || path.join(stateDir(), 'test-profile');
const token = tokenArg || pairedToken();
if (!token) {
  console.error('No token: give one, or pair first (nanobrowser Settings → Outside agents, then `local-browser-agent pair <token>`).');
  process.exit(2);
}
const port = Number(process.env.LBA_PORT || 47811);

// Chrome keeps running an unpacked extension's old service worker code from this cache; without it, the worker is
// registered again from the current build. Settings and conversations live elsewhere in the profile and stay.
fs.rmSync(path.join(profile, 'Default', 'Service Worker'), { recursive: true, force: true });

(async () => {
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: false,
    viewport: null,
    args: [
      `--disable-extensions-except=${path.resolve(dist)}`,
      `--load-extension=${path.resolve(dist)}`,
      // No "Chromium didn't shut down correctly" bubble after the window was closed by force.
      '--hide-crash-restore-bubble',
      ...(process.env.CDP_PORT
        ? [`--remote-debugging-port=${process.env.CDP_PORT}`, '--remote-debugging-address=127.0.0.1']
        : []),
    ],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await worker.evaluate(([t, p]) => chrome.storage.local.set({ 'nb.bridge': { enabled: true, token: t, port: p } }), [
    token,
    port,
  ]);
  console.log('browser ready, extension', new URL(worker.url()).host);

  // One tab at start: nanobrowser's welcome page (it opens on every start of a loaded unpacked build) and extra blank
  // tabs are closed. Chromium has no switch for this.
  const extra = page => page.url().endsWith('/welcome.html') || page.url() === 'about:blank';
  await new Promise(resolve => setTimeout(resolve, 2500));
  // The tab that stays is chosen before any closes, so the window never loses its last tab.
  const keep =
    context.pages().find(page => !extra(page)) ??
    context.pages().find(page => page.url() === 'about:blank') ??
    (await context.newPage());
  for (const page of context.pages()) if (page !== keep && extra(page)) await page.close().catch(() => {});

  // nanobrowser's side panel on every tab: at start on the first tab, then on each new tab, yours or the agent's.
  // Chrome opens a side panel only in a user's gesture, so the call is made from an extension page (an open side
  // panel, or a short-lived options page) with a gesture simulated through DevTools. A panel you close stays closed.
  if (process.env.NB_PANEL !== '0') {
    const extension = new URL(worker.url()).host;
    const tabIds = () =>
      worker.evaluate(async () =>
        (await chrome.tabs.query({})).filter(t => !/^chrome-extension:/.test(t.url || t.pendingUrl || '')).map(t => t.id),
      );
    const openPanel = async tabId => {
      let host = context.pages().find(page => page.url().endsWith('/sidepanel.html'));
      const temporary = !host;
      if (temporary) {
        host = await context.newPage();
        await host.goto(`chrome-extension://${extension}/options.html`);
      }
      try {
        const cdp = await context.newCDPSession(host);
        await cdp.send('Runtime.evaluate', {
          userGesture: true,
          awaitPromise: true,
          expression: `chrome.sidePanel.setOptions({ tabId: ${Number(tabId)}, path: 'sidepanel.html', enabled: true });
            chrome.sidePanel.open({ tabId: ${Number(tabId)} }).catch(() => undefined)`,
        });
        await cdp.detach().catch(() => {});
      } finally {
        if (temporary) await host.close().catch(() => {});
      }
    };
    const seen = new Set();
    let busy = Promise.resolve();
    const sweep = () =>
      (busy = busy.then(async () => {
        for (const tabId of await tabIds().catch(() => [])) {
          if (seen.has(tabId)) continue;
          seen.add(tabId);
          await openPanel(tabId).catch(error => console.error('side panel not opened:', error.message));
        }
      }));
    await sweep();
    context.on('page', page => {
      if (!page.url().startsWith('chrome-extension://')) setTimeout(sweep, 300);
    });
  }
  context.on('close', () => process.exit(0));
})().catch(error => {
  console.error(error);
  process.exit(1);
});
