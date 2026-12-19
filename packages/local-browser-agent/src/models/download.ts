// Downloads of large files (a model, a runner): through `<file>.part`, resumed with a Range request after an
// interruption, then checked against the size and SHA-256 pinned in this package before the file takes its name.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, basename } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface Pinned {
  url: string;
  sha256: string;
  size?: number;
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

const mb = (n: number) => `${(n / 1e6).toFixed(0)} MB`;

/** Downloads `file.url` to `dest` (resuming a `.part`), checks it, and returns `dest`. */
export async function downloadFile(
  file: Pinned,
  dest: string,
  fetchFn: typeof fetch,
  progress: (line: string) => void = () => {},
): Promise<string> {
  mkdirSync(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  let have = existsSync(part) ? statSync(part).size : 0;
  if (file.size !== undefined && have > file.size) {
    rmSync(part);
    have = 0;
  }
  if (file.size === undefined || have < file.size) {
    let response: Response;
    try {
      response = await fetchFn(file.url, { redirect: 'follow', headers: have ? { Range: `bytes=${have}-` } : {} });
    } catch (e) {
      throw new Error(`Could not download ${file.url}: ${(e as Error).message}`);
    }
    if (response.status === 416 && have) {
      // The part is complete already.
    } else if (!response.ok || !response.body) {
      throw new Error(`Could not download ${file.url}: HTTP ${response.status}`);
    } else {
      // A server that ignores the range sends the whole file again.
      if (have && response.status !== 206) have = 0;
      const total = file.size ?? (Number(response.headers.get('content-length') ?? 0) + have || undefined);
      let done = have;
      let last = 0;
      const counted = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream).on('data', (chunk: Buffer) => {
        done += chunk.length;
        if (Date.now() - last > 5_000) {
          last = Date.now();
          progress(`  ${basename(dest)}: ${total ? `${((100 * done) / total).toFixed(1)}%` : mb(done)} (${mb(done)})`);
        }
      });
      await pipeline(counted, createWriteStream(part, { flags: have ? 'a' : 'w' }));
    }
  }
  const size = statSync(part).size;
  if (file.size !== undefined && size !== file.size) {
    throw new Error(`${basename(dest)}: got ${size} bytes of ${file.size}; run the command again to resume.`);
  }
  progress(`  checking ${basename(dest)} (SHA-256)…`);
  const sha = await sha256File(part);
  if (sha !== file.sha256) {
    rmSync(part);
    throw new Error(`${basename(dest)} does not match its pinned SHA-256 (got ${sha}); the download was deleted.`);
  }
  renameSync(part, dest);
  return dest;
}

export const sha256Bytes = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
