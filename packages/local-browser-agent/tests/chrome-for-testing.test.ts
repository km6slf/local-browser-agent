import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdtempSync, readlinkSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import {
  LISTING,
  cftExecutable,
  cftPlatform,
  ensureChromeForTesting,
  installedChromeForTesting,
  stableDownload,
} from '../src/launch/chrome-for-testing.js';

/** A zip made on Unix: each entry with its mode (a symbolic link's data is its target). */
function unixZip(entries: { name: string; data: string; mode: number }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data: text, mode } of entries) {
    const data = Buffer.from(text);
    const body = deflateRawSync(data);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, body);
    centrals.push(central, n);
    offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const listing = (url: string) => ({
  channels: { Stable: { version: '150.0.7000.1', downloads: { chrome: [{ platform: 'linux64', url }] } } },
});
const ARCHIVE = 'https://storage.googleapis.com/chrome-for-testing-public/150.0.7000.1/linux64/chrome-linux64.zip';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('Chrome for Testing', () => {
  it('names the platform and the program in the archive', () => {
    expect(cftPlatform('linux', 'x64')).toBe('linux64');
    expect(cftPlatform('linux', 'arm64')).toBeNull();
    expect(cftPlatform('win32', 'x64')).toBe('win64');
    expect(cftPlatform('darwin', 'arm64')).toBe('mac-arm64');
    expect(cftExecutable('/d', 'linux64')).toBe(join('/d', 'chrome-linux64', 'chrome'));
    expect(cftExecutable('/d', 'win64')).toBe(join('/d', 'chrome-win64', 'chrome.exe'));
    expect(cftExecutable('/d', 'mac-x64')).toMatch(/Google Chrome for Testing\.app/);
  });

  it('takes the stable build from Google’s listing, and only from Google’s storage', () => {
    expect(stableDownload(listing(ARCHIVE), 'linux64')).toEqual({ version: '150.0.7000.1', url: ARCHIVE });
    expect(() => stableDownload(listing('https://example.com/chrome.zip'), 'linux64')).toThrow(/storage\.googleapis\.com/);
    expect(() => stableDownload(listing(ARCHIVE.replace('https', 'http')), 'linux64')).toThrow(/Refused/);
    expect(() => stableDownload(listing(ARCHIVE), 'win64')).toThrow(/no stable build/);
  });

  it.skipIf(process.platform === 'win32')('downloads once, keeps executables and links, and reuses the build', async () => {
    const state = mkdtempSync(join(tmpdir(), 'lba-cft-'));
    dirs.push(state);
    const zip = unixZip([
      { name: 'chrome-linux64/chrome', data: '#!/bin/sh\n', mode: 0o100755 },
      { name: 'chrome-linux64/resources.pak', data: 'x', mode: 0o100644 },
      { name: 'chrome-linux64/lib/current', data: '../resources.pak', mode: 0o120777 },
    ]);
    const seen: string[] = [];
    const fetchFn = (async (url: string) => {
      seen.push(url);
      if (url === LISTING) return new Response(JSON.stringify(listing(ARCHIVE)));
      if (url === ARCHIVE) return new Response(zip);
      return new Response('', { status: 404 });
    }) as typeof fetch;
    const program = await ensureChromeForTesting(state, () => undefined, fetchFn, 'linux64');
    expect(program).toBe(join(state, 'chrome-for-testing', '150.0.7000.1', 'chrome-linux64', 'chrome'));
    expect(statSync(program).mode & 0o111).not.toBe(0);
    const link = join(state, 'chrome-for-testing', '150.0.7000.1', 'chrome-linux64', 'lib', 'current');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe('../resources.pak');
    expect(installedChromeForTesting(state, 'linux64')).toBe(program);
    expect(await ensureChromeForTesting(state, () => undefined, fetchFn, 'linux64')).toBe(program);
    expect(seen).toEqual([LISTING, ARCHIVE]);
  });

  it('refuses a link out of the folder and leaves nothing installed', async () => {
    const state = mkdtempSync(join(tmpdir(), 'lba-cft-'));
    dirs.push(state);
    const zip = unixZip([
      { name: 'chrome-linux64/chrome', data: '#!/bin/sh\n', mode: 0o100755 },
      { name: 'chrome-linux64/escape', data: '../../../../etc/passwd', mode: 0o120777 },
    ]);
    const fetchFn = (async (url: string) =>
      new Response(url === LISTING ? JSON.stringify(listing(ARCHIVE)) : zip)) as typeof fetch;
    await expect(ensureChromeForTesting(state, () => undefined, fetchFn, 'linux64')).rejects.toThrow(/outside the folder/);
    expect(installedChromeForTesting(state, 'linux64')).toBeNull();
    expect(existsSync(join(state, 'chrome-for-testing', '150.0.7000.1'))).toBe(false);
  });
});
