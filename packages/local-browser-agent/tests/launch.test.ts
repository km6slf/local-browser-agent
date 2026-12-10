import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { browserArgs, chromiumTime, tabsToClose, extensionIdForPath, prepareProfile, refreshWorkerCache } from '../src/launch/browser.js';
import { CdpPipe } from '../src/launch/cdp-pipe.js';

describe('launch', () => {
  it('predicts the ID Chromium gives an unpacked extension from its path', () => {
    // The same formula gave the ID Edge and Chrome for Testing showed for a build on this machine.
    expect(extensionIdForPath('C:\\Users\\me\\nanobrowser\\dist', 'win32')).toBe(
      'fkkmjembcdhacehlbemghfbmkcjdojid',
    );
    // A lower-case drive letter gives the same ID.
    expect(extensionIdForPath('c:\\Users\\me\\nanobrowser\\dist', 'win32')).toBe(
      'fkkmjembcdhacehlbemghfbmkcjdojid',
    );
    expect(extensionIdForPath('/opt/nanobrowser/dist', 'linux')).toMatch(/^[a-p]{32}$/);
  });

  it('starts the browser over a pipe, with no account, no sync and the extension kept on', () => {
    const args = browserArgs({ extensionDir: 'X', profileDir: 'P' });
    expect(args).toEqual(
      expect.arrayContaining([
        '--user-data-dir=P',
        '--load-extension=X',
        '--disable-extensions-except=X',
        '--remote-debugging-pipe',
        '--disable-sync',
        '--disable-features=msImplicitSignin,msTieUnpackedExtensionsToDevMode',
      ]),
    );
    expect(args.some((a) => a.startsWith('--remote-debugging-port'))).toBe(false);
  });
});

describe('Edge developer-mode prompt', () => {
  it('writes Chromium time: microseconds since 1601', () => {
    expect(chromiumTime(new Date(Date.UTC(1970, 0, 1)))).toBe('11644473600000000');
  });

  it('snoozes the prompt and marks the last exit normal, in a new profile and in one with preferences, keeping the others', () => {
    const fresh = mkdtempSync(join(tmpdir(), 'lba-prefs-'));
    prepareProfile(fresh, new Date(Date.UTC(2100, 0, 1)));
    const read = (dir: string) => JSON.parse(readFileSync(join(dir, 'Default', 'Preferences'), 'utf8'));
    expect(read(fresh).extensions.ui.dev_mode_warning_snooze_end_time).toBe(chromiumTime(new Date(Date.UTC(2100, 0, 1))));

    const used = mkdtempSync(join(tmpdir(), 'lba-prefs-'));
    mkdirSync(join(used, 'Default'));
    writeFileSync(join(used, 'Default', 'Preferences'), JSON.stringify({ homepage: 'x', extensions: { ui: { developer_mode: true } } }));
    prepareProfile(used);
    expect(read(used)).toMatchObject({ homepage: 'x', extensions: { ui: { developer_mode: true } } });
    expect(read(used).extensions.ui.dev_mode_warning_snooze_end_time).toMatch(/^\d{17}$/);
    expect(read(used).profile).toEqual({ exit_type: 'Normal', exited_cleanly: true });
  });
});

describe('a rebuilt extension', () => {
  it('clears the cached service worker only when the build changed', () => {
    const profile = mkdtempSync(join(tmpdir(), 'lba-sw-'));
    const ext = mkdtempSync(join(tmpdir(), 'lba-ext-'));
    writeFileSync(join(ext, 'manifest.json'), JSON.stringify({ background: { service_worker: 'background.js' } }));
    writeFileSync(join(ext, 'background.js'), 'one');
    const cache = join(profile, 'Default', 'Service Worker');
    mkdirSync(cache, { recursive: true });
    expect(refreshWorkerCache(profile, ext)).toBe(false); // first start: nothing to compare with, cache cleared anyway
    mkdirSync(cache, { recursive: true });
    expect(refreshWorkerCache(profile, ext)).toBe(false);
    expect(existsSync(cache)).toBe(true);
    writeFileSync(join(ext, 'background.js'), 'two');
    expect(refreshWorkerCache(profile, ext)).toBe(true);
    expect(existsSync(cache)).toBe(false);
  });
});

describe('one tab at start', () => {
  it('keeps a new tab page and closes restored tabs and the welcome page', () => {
    const pages = [
      { targetId: 'a', url: 'http://127.0.0.1:5179/shop/cart/' },
      { targetId: 'b', url: 'chrome://newtab/' },
      { targetId: 'c', url: 'chrome-extension://x/welcome.html' },
    ];
    expect(tabsToClose(pages)).toEqual({ keep: 'b', close: ['a', 'c'] });
    expect(tabsToClose([{ targetId: 'e', url: 'edge://newtab/' }])).toEqual({ keep: 'e', close: [] });
    // Nothing to keep: a blank tab is opened before the others close.
    expect(tabsToClose([pages[0]!])).toEqual({ keep: null, close: ['a'] });
    // An agent's tab, opened while the browser was starting, stays; with no blank tab it is the one kept.
    const withAgent = [...pages, { targetId: 'd', url: 'https://www.amazon.com/', agent: true }];
    expect(tabsToClose(withAgent)).toEqual({ keep: 'b', close: ['a', 'c'] });
    expect(tabsToClose([pages[0]!, withAgent[3]!])).toEqual({ keep: 'd', close: ['a'] });
  });
});

describe('CdpPipe', () => {
  it('matches replies to requests, passes events on, and fails pending calls when the browser closes', async () => {
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    const cdp = new CdpPipe(toBrowser, fromBrowser);
    const events: string[] = [];
    cdp.on((e) => events.push(e.method));
    const sent: string[] = [];
    toBrowser.on('data', (chunk: Buffer) => sent.push(...chunk.toString().split('\0').filter(Boolean)));

    const reply = cdp.send('Target.getTargets');
    const failing = cdp.send('Bad.method');
    await new Promise((r) => setImmediate(r));
    expect(sent.map((s) => JSON.parse(s).method)).toEqual(['Target.getTargets', 'Bad.method']);
    // One reply split across chunks, then an event and an error in one chunk.
    fromBrowser.write('{"id":1,"result":{"targ');
    fromBrowser.write('etInfos":[]}}\0{"method":"Target.targetCreated","params":{}}\0{"id":2,"error":{"message":"nope"}}\0');
    await expect(reply).resolves.toEqual({ targetInfos: [] });
    await expect(failing).rejects.toThrow('nope');
    expect(events).toEqual(['Target.targetCreated']);

    const pending = cdp.send('Never.answered');
    fromBrowser.end();
    fromBrowser.destroy();
    await expect(pending).rejects.toThrow('The browser closed.');
    expect(cdp.closed).toBe(true);
  });
});

describe('nanobrowser model at launch', () => {
  it('maps OpenCode’s default model to a nanobrowser provider of the right kind', async () => {
    const { nanobrowserModel, applyModelScript } = await import('../src/launch/model.js');
    const strata = nanobrowserModel({
      providerId: 'strata',
      modelId: 'strata',
      baseUrl: 'http://127.0.0.1:8080/v1',
      declaredContext: 131072,
    });
    expect(strata).toEqual({
      provider: {
        id: 'strata',
        kind: 'openai-compatible',
        name: 'strata',
        baseUrl: 'http://127.0.0.1:8080/v1',
        models: [{ name: 'strata', overrides: { contextWindow: 131072 } }],
      },
      defaultModel: { providerId: 'strata', model: 'strata' },
    });
    expect(nanobrowserModel({ providerId: 'local', modelId: 'm', baseUrl: 'http://localhost:11434/v1' }).provider.kind).toBe('ollama');
    const lm = nanobrowserModel({ providerId: 'lmstudio', modelId: 'g', baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'k' });
    expect(lm.provider.kind).toBe('lmstudio');
    expect(lm.apiKey).toBe('k');
    // The script keeps a default model chosen in nanobrowser's Settings.
    expect(applyModelScript(lm)).toContain("if (settings.defaultModel) return 'kept '");
  });
});
