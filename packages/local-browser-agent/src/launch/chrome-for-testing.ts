// Chrome for Testing, the fallback browser for `launch` on a machine with neither Brave nor Edge. Google's branded
// Chrome ignores --load-extension since version 137; Chrome for Testing, the build Google publishes for automated
// testing (and the one nanobrowser's own checks use), still loads an unpacked extension. It is downloaded once, from
// Google's own listing of the current stable build, into the state directory.
//
// Google publishes no checksums for these downloads: the listing and the archive come over HTTPS from Google's hosts
// only (googlechromelabs.github.io and storage.googleapis.com), and any other address in the listing is refused.
import { existsSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractZip } from '../install/release.js';

export const LISTING = 'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json';
/** A Chrome for Testing archive is about 150-200 MB; anything far larger is not it. */
const MAX_ARCHIVE = 512 * 1024 * 1024;

type Fetch = typeof fetch;

/** Chrome for Testing's name for this platform, or null where it has no build. */
export function cftPlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  if (platform === 'linux' && arch === 'x64') return 'linux64';
  if (platform === 'win32') return arch === 'ia32' ? 'win32' : 'win64';
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  return null;
}

/** The browser program inside an unpacked archive for that platform. */
export function cftExecutable(dir: string, cft: string): string {
  if (cft.startsWith('win')) return join(dir, `chrome-${cft}`, 'chrome.exe');
  if (cft.startsWith('mac')) {
    return join(dir, `chrome-${cft}`, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
  }
  return join(dir, `chrome-${cft}`, 'chrome');
}

/** The folder Chrome for Testing goes in: one per version, in the state directory. */
export function cftRoot(stateDir: string): string {
  return join(stateDir, 'chrome-for-testing');
}

/** An installed Chrome for Testing in the state directory (the newest one), or null. */
export function installedChromeForTesting(stateDir: string, cft = cftPlatform()): string | null {
  if (!cft) return null;
  const root = cftRoot(stateDir);
  let versions: string[] = [];
  try {
    versions = readdirSync(root).filter((v) => /^\d+(\.\d+){3}$/.test(v));
  } catch {
    return null;
  }
  versions.sort((a, b) => {
    const x = a.split('.').map(Number);
    const y = b.split('.').map(Number);
    for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return y[i]! - x[i]!;
    return 0;
  });
  for (const version of versions) {
    const program = cftExecutable(join(root, version), cft);
    if (existsSync(program) && existsSync(join(root, version, '.complete'))) return program;
  }
  return null;
}

/** The stable build's version and archive address for this platform, from Google's listing. */
export function stableDownload(listing: unknown, cft: string): { version: string; url: string } {
  const stable = (listing as { channels?: Record<string, unknown> })?.channels?.Stable as
    | { version?: unknown; downloads?: { chrome?: { platform?: unknown; url?: unknown }[] } }
    | undefined;
  const version = typeof stable?.version === 'string' ? stable.version : '';
  const url = stable?.downloads?.chrome?.find((d) => d.platform === cft)?.url;
  if (!/^\d+(\.\d+){3}$/.test(version) || typeof url !== 'string') {
    throw new Error(`Chrome for Testing's listing has no stable build for ${cft}.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Chrome for Testing's listing gave an invalid address: ${url}`);
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'storage.googleapis.com') {
    throw new Error(`Refused a Chrome for Testing download from ${parsed.host}: only storage.googleapis.com is used.`);
  }
  return { version, url };
}

/**
 * Chrome for Testing's current stable build, downloaded and unpacked into the state directory unless one is there.
 * Returns the browser program.
 */
export async function ensureChromeForTesting(
  stateDir: string,
  log: (line: string) => void = () => undefined,
  fetchFn: Fetch = fetch,
  cft = cftPlatform(),
): Promise<string> {
  if (!cft) throw new Error(`Chrome for Testing has no build for ${process.platform} ${process.arch}.`);
  const installed = installedChromeForTesting(stateDir, cft);
  if (installed) return installed;
  const listingResponse = await fetchFn(LISTING, { signal: AbortSignal.timeout(30_000) });
  if (!listingResponse.ok) throw new Error(`Could not read ${LISTING}: HTTP ${listingResponse.status}`);
  const { version, url } = stableDownload(await listingResponse.json(), cft);
  log(`downloading Chrome for Testing ${version} (${cft}, about 150-200 MB) from ${url}`);
  const response = await fetchFn(url, { signal: AbortSignal.timeout(15 * 60_000) });
  if (!response.ok) throw new Error(`Could not download ${url}: HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (archive.length > MAX_ARCHIVE) throw new Error(`The download is ${archive.length} bytes, far more than Chrome for Testing.`);
  const dir = join(cftRoot(stateDir), version);
  const next = `${dir}.new`;
  rmSync(next, { recursive: true, force: true });
  try {
    extractZip(archive, next, { maxEntryBytes: MAX_ARCHIVE, unix: true });
    if (!existsSync(cftExecutable(next, cft))) throw new Error(`The archive has no ${cftExecutable('', cft)}.`);
  } catch (e) {
    rmSync(next, { recursive: true, force: true });
    throw e;
  }
  rmSync(dir, { recursive: true, force: true });
  renameSync(next, dir);
  writeFileSync(join(dir, '.complete'), JSON.stringify({ version, url, at: new Date().toISOString() }) + '\n');
  log(`Chrome for Testing ${version} is in ${dir}`);
  return cftExecutable(dir, cft);
}
