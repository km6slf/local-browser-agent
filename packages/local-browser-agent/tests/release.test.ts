import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { RELEASE, extractZip, installRelease, type Release } from '../src/install/release.js';

/** A zip of the given files: deflated, or stored when `store` is set. CRCs are not checked by the reader. */
function makeZip(files: Record<string, string>, store = false): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const body = store ? data : deflateRawSync(data);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(store ? 0 : 8, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, body);
    centrals.push(central, n);
    offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const serve = (body: Buffer, status = 200) =>
  (async () => new Response(new Uint8Array(body), { status })) as unknown as typeof fetch;

let dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'lba-release-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe('release', () => {
  it('pins a release of the fork with a SHA-256', () => {
    expect(RELEASE.url).toBe(`https://github.com/km6slf/nanobrowser/releases/download/${RELEASE.tag}/${RELEASE.asset}`);
    expect(RELEASE.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('extracts deflated and stored entries, folders included', () => {
    const dir = join(temp(), 'out');
    extractZip(makeZip({ 'manifest.json': '{"a":1}', 'assets/': '', 'assets/x.js': 'x()'.repeat(100) }), dir);
    expect(readFileSync(join(dir, 'manifest.json'), 'utf8')).toBe('{"a":1}');
    expect(readFileSync(join(dir, 'assets', 'x.js'), 'utf8')).toBe('x()'.repeat(100));
    const stored = join(temp(), 'stored');
    extractZip(makeZip({ 'a.txt': 'plain' }, true), stored);
    expect(readFileSync(join(stored, 'a.txt'), 'utf8')).toBe('plain');
  });

  it('refuses entries that would land outside the folder', () => {
    for (const name of ['../evil.txt', 'a/../../evil.txt', '/abs.txt', 'C:/abs.txt', '..\\evil.txt']) {
      const root = temp();
      expect(() => extractZip(makeZip({ [name]: 'x' }), join(root, 'out')), name).toThrow(/Refused/);
      expect(existsSync(join(root, 'evil.txt'))).toBe(false);
    }
  });

  it('installs a matching download, replacing the old build in the same folder', async () => {
    const zip = makeZip({ 'manifest.json': '{"v":2}' });
    const release: Release = { tag: 't', asset: 'a.zip', sha256: sha(zip), url: 'https://example.invalid/a.zip' };
    const dir = join(temp(), 'extension');
    mkdirSync(dir);
    writeFileSync(join(dir, 'old.js'), 'old');
    await installRelease(dir, serve(zip), release);
    expect(readFileSync(join(dir, 'manifest.json'), 'utf8')).toBe('{"v":2}');
    expect(existsSync(join(dir, 'old.js'))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, '.release.json'), 'utf8'))).toEqual({ tag: 't', sha256: sha(zip) });
    expect(existsSync(`${dir}.new`)).toBe(false);
  });

  it('installs nothing when the SHA-256 differs, the download fails or the zip has no manifest', async () => {
    const dir = join(temp(), 'extension');
    mkdirSync(dir);
    writeFileSync(join(dir, 'manifest.json'), 'kept');
    const zip = makeZip({ 'manifest.json': '{}' });
    const release: Release = { tag: 't', asset: 'a.zip', sha256: '0'.repeat(64), url: 'https://example.invalid/a.zip' };
    await expect(installRelease(dir, serve(zip), release)).rejects.toThrow(/does not match its pinned SHA-256/);
    await expect(installRelease(dir, serve(zip, 404), { ...release, sha256: sha(zip) })).rejects.toThrow(/HTTP 404/);
    const noManifest = makeZip({ 'other.txt': 'x' });
    await expect(installRelease(dir, serve(noManifest), { ...release, sha256: sha(noManifest) })).rejects.toThrow(/no manifest/);
    expect(readFileSync(join(dir, 'manifest.json'), 'utf8')).toBe('kept');
    expect(existsSync(`${dir}.new`)).toBe(false);
  });
});
