// The fork's release build: downloaded from km6slf/nanobrowser, checked against the SHA-256 pinned here, and unpacked
// into one folder of the state directory. The folder stays the same across updates, so the extension keeps its ID
// (Chromium derives an unpacked extension's ID from its path) and the pairing stays valid.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';

export interface Release {
  tag: string;
  asset: string;
  sha256: string;
  url: string;
}

const TAG = 'v0.3.0-mcp.4';
const ASSET = 'nanobrowser-mcp-bridge-0.3.0-mcp.4.zip';

/** The build this version of the package was tested with. */
export const RELEASE: Release = {
  tag: TAG,
  asset: ASSET,
  sha256: 'ed704756ed8937948e4cff2c705a3e47dd791d28f71afbb96d7109321cf61985',
  url: `https://github.com/km6slf/nanobrowser/releases/download/${TAG}/${ASSET}`,
};

/** A release zip holds about 1 MB; anything far larger is not it. */
const MAX_ZIP = 64 * 1024 * 1024;

type Fetch = typeof fetch;

/** Downloads the release, checks its SHA-256 and unpacks it into `dir`, replacing what was there. */
export async function installRelease(dir: string, fetchFn: Fetch = fetch, release: Release = RELEASE): Promise<string> {
  let response: Response;
  try {
    response = await fetchFn(release.url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) });
  } catch (e) {
    throw new Error(`Could not download ${release.url}: ${(e as Error).message}`);
  }
  if (!response.ok) throw new Error(`Could not download ${release.url}: HTTP ${response.status}`);
  const zip = Buffer.from(await response.arrayBuffer());
  if (zip.length > MAX_ZIP) throw new Error(`${release.asset} is ${zip.length} bytes, far more than a release build.`);
  const sha = createHash('sha256').update(zip).digest('hex');
  if (sha !== release.sha256) {
    throw new Error(`${release.asset} does not match its pinned SHA-256 (got ${sha}). Nothing was installed.`);
  }
  // Unpacked next to the target first: a broken archive leaves the installed build as it was.
  const next = `${dir}.new`;
  rmSync(next, { recursive: true, force: true });
  try {
    extractZip(zip, next);
    if (!existsSync(join(next, 'manifest.json'))) throw new Error(`${release.asset} has no manifest.json.`);
  } catch (e) {
    rmSync(next, { recursive: true, force: true });
    throw e;
  }
  rmSync(dir, { recursive: true, force: true });
  renameSync(next, dir);
  writeFileSync(join(dir, '.release.json'), JSON.stringify({ tag: release.tag, sha256: release.sha256 }) + '\n');
  return dir;
}

export interface ExtractOptions {
  /** The largest an entry may inflate to (default 64 MiB, a release build's bound). */
  maxEntryBytes?: number;
  /** Keep the Unix permissions and symbolic links the archive records (a browser's executables, a macOS app). */
  unix?: boolean;
}

/** Unpacks a zip (stored or deflated entries) into `dir`. Entries that would land outside `dir` are refused. */
export function extractZip(zip: Buffer, dir: string, options: ExtractOptions = {}): void {
  const maxEntry = options.maxEntryBytes ?? MAX_ZIP;
  // The end of central directory record: its signature within the last 64 KiB + 22 bytes.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a zip archive.');
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  mkdirSync(dir, { recursive: true });
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged zip: bad central directory.');
    const method = zip.readUInt16LE(p + 10);
    const compressed = zip.readUInt32LE(p + 20);
    const size = zip.readUInt32LE(p + 24);
    const nameLength = zip.readUInt16LE(p + 28);
    const extraLength = zip.readUInt16LE(p + 30);
    const commentLength = zip.readUInt16LE(p + 32);
    const madeBy = zip.readUInt16LE(p + 4) >> 8;
    const mode = madeBy === 3 ? zip.readUInt32LE(p + 38) >>> 16 : 0;
    const local = zip.readUInt32LE(p + 42);
    const name = zip.toString('utf8', p + 46, p + 46 + nameLength);
    p += 46 + nameLength + extraLength + commentLength;

    const relative = normalize(name.replace(/\\/g, '/'));
    if (!name || isAbsolute(name) || /^[a-zA-Z]:/.test(name) || relative.split(sep).includes('..')) {
      throw new Error(`Refused zip entry outside the folder: ${name}`);
    }
    const target = join(dir, relative);
    if (name.endsWith('/')) {
      mkdirSync(target, { recursive: true });
      continue;
    }
    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error(`Damaged zip: bad entry ${name}.`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + compressed);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: maxEntry });
    else throw new Error(`Unsupported compression (method ${method}) for ${name}.`);
    if (data.length !== size) throw new Error(`Damaged zip: ${name} has the wrong size.`);
    mkdirSync(dirname(target), { recursive: true });
    if (options.unix && (mode & 0o170000) === 0o120000) {
      // A symbolic link: its target must stay inside the folder too.
      const link = data.toString('utf8');
      const resolved = normalize(join(dirname(relative), link));
      if (isAbsolute(link) || resolved.split(sep).includes('..')) throw new Error(`Refused link outside the folder: ${name}`);
      rmSync(target, { force: true });
      symlinkSync(link, target);
      continue;
    }
    writeFileSync(target, data);
    if (options.unix && mode & 0o777 && process.platform !== 'win32') chmodSync(target, mode & 0o777);
  }
}
