// T-Inkling 2 Mini Prime through its own launcher, tinkling.py (github.com/km6slf/T-Inkling-2-Mini-Prime, Apache-2.0):
// one Python file (standard library) that downloads the model, its image adapter and a prebuilt llama-server of
// TernaryNet's fork for this system, checks their SHA-256, places the model on the GPU(s) and starts the server. This
// package fetches the launcher from the repository at a pinned commit, checks its SHA-256, and runs it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { Sys } from './sys.js';

const COMMIT = '40e45cf3641b49bf5e29ceb5c50ad92ce455c5d3';

export const LAUNCHER = {
  repo: 'km6slf/T-Inkling-2-Mini-Prime',
  commit: COMMIT,
  sha256: 'f4b87d5ae177d1eaa063c1af747283c7d370f80f650f8e1071d900a6da526417',
  url: `https://raw.githubusercontent.com/km6slf/T-Inkling-2-Mini-Prime/${COMMIT}/tinkling.py`,
  /** The release of prebuilt servers the launcher downloads from. */
  runnerRelease: 'runner-inkling-v1.1-93375f4',
  forkTag: 'inkling-v1.1-93375f4',
};

export interface TinklingOptions {
  port: number;
  /** nvidia-smi index, or "none" for the CPU. */
  gpu?: string;
  /** An existing llama-server of the fork (skips the runner download). */
  server?: string;
  /** Existing model files (skip their download; checked once by the launcher). */
  modelFile?: string;
  mmproj?: string;
  /** 8k, 32k, 64k, 128k or a number of tokens (default 64k, what agents need). */
  context?: string;
}

/** A Python 3.9 or later: the command and the arguments that come before the script. */
export function findPython(sys: Sys): { cmd: string; pre: string[] } | null {
  const candidates: [string, string[]][] =
    sys.platform === 'win32' ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]];
  for (const [cmd, pre] of candidates) {
    const r = sys.run(cmd, [...pre, '-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { timeoutMs: 20_000 });
    const m = /^(\d+)\.(\d+)/.exec(r.stdout.trim());
    if (r.status === 0 && m && (Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 9))) return { cmd, pre };
  }
  return null;
}

/** The launcher in `dir`, fetched and checked unless the copy there already matches. */
export async function ensureLauncher(dir: string, sys: Sys, pinned: { url: string; sha256: string } = LAUNCHER): Promise<string> {
  const path = join(dir, 'tinkling.py');
  const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
  if (existsSync(path) && sha(readFileSync(path)) === pinned.sha256) return path;
  let response: Response;
  try {
    response = await sys.fetch(pinned.url, { redirect: 'follow' });
  } catch (e) {
    throw new Error(`Could not download T-Inkling's launcher from ${pinned.url}: ${(e as Error).message}`);
  }
  if (!response.ok) throw new Error(`Could not download T-Inkling's launcher from ${pinned.url}: HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (sha(data) !== pinned.sha256) {
    throw new Error(`T-Inkling's launcher does not match its pinned SHA-256 (got ${sha(data)}). Nothing was run.`);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, data);
  return path;
}

function common(o: TinklingOptions): string[] {
  return [
    ...(o.gpu !== undefined ? ['--gpu', o.gpu] : []),
    ...(o.server ? ['--server', o.server] : []),
    ...(o.modelFile ? ['--model', o.modelFile] : []),
    ...(o.mmproj ? ['--mmproj', o.mmproj] : []),
    '--vision',
    'on',
  ];
}

/** `download`: the model, the image adapter and (without --server) the runner. */
export const downloadArgs = (o: TinklingOptions) => ['download', ...common(o)];

/** `launch` without questions: 64K context, images on, this machine only, no chat page. */
export const launchArgs = (o: TinklingOptions) => [
  'launch',
  '--yes',
  '--context',
  o.context ?? '64k',
  '--listen',
  'local',
  '--port',
  String(o.port),
  '--no-browser',
  ...common(o),
];

/** What to tell the user when the launcher's download failed (its own message is above, on the terminal). */
export function downloadHint(o: TinklingOptions): string {
  const resume = 'Run the command again to resume a download; --model-file and --mmproj use files you already have.';
  if (o.server) return resume;
  return (
    `${resume} If the prebuilt server is what failed (release ${LAUNCHER.runnerRelease} of ${LAUNCHER.repo}), build ` +
    `TernaryNet's llama.cpp fork (tag ${LAUNCHER.forkTag}; the model's docs/INSTALL-linux.md or docs/INSTALL-windows.md) ` +
    'and give --server <path to llama-server>.'
  );
}
