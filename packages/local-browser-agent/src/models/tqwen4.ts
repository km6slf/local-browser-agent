// T-Qwen4 35B-A3B (huggingface.co/TernaryNet/T-Qwen4-35B-A3B-GGUF, Apache-2.0) on TernaryNet's llama.cpp fork.
// - The model: two files (32 GB), downloaded here with their sizes and SHA-256 pinned.
// - Windows: the maintainer's t-qwen4-windows scripts (github.com/km6slf/t-qwen4-windows, MIT) do the serving: start.ps1
//   sizes the context and the experts kept in RAM to the free GPU memory and starts llama-server with its continuation
//   relay in front; stop.ps1 stops both. This package fetches those scripts at a pinned commit (SHA-256 checked) and
//   their prebuilt server (the repository's release zip), or uses a clone the user already has.
// - Linux: llama-server is started here with the same settings and the same sizing (start.ps1's memory model, ported
//   below); the server is built from the fork's source, or given with --server. No relay.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { downloadFile, sha256File } from './download.js';
import { extractZip } from '../install/release.js';
import type { Sys } from './sys.js';

const HF = 'https://huggingface.co/TernaryNet/T-Qwen4-35B-A3B-GGUF/resolve/be9dcde2fb7c91a2a181b2941013ddaba4a19f9e';

export const TQWEN4 = {
  /** Hugging Face revision of the files below. */
  revision: 'be9dcde2fb7c91a2a181b2941013ddaba4a19f9e',
  files: [
    {
      name: 'T-Qwen4-35B-A3B-00001-of-00002.gguf',
      size: 10_138_676_000,
      sha256: '14bb9f07d171db6ae2983e81f4b262194f87594a486b5092d62fbcb2ec6a60bc',
    },
    {
      name: 'T-Qwen4-35B-A3B-00002-of-00002.gguf',
      size: 21_760_490_400,
      sha256: '01c2943116acf0c179a65b781fd56832534a88a1e9333120d0d8e4fda12a3719',
    },
  ],
  /** TernaryNet/llama.cpp: the tag the Linux build uses (source only; no prebuilt servers). */
  forkTag: 't-qwen4-v1.1-7e92780',
  windows: {
    repo: 'km6slf/t-qwen4-windows',
    commit: '916dccfc4d1bfd5d691c66ccccc3d93b31a98c69',
    scripts: {
      'start.ps1': 'f75adbb49e696f4a211034e9352873457ed6d3d06c7447f187e4ea5c1dffdb0b',
      'common.ps1': '8d4714085a211a4143288de3943879ad48ef7c84cb578bf83aa9fad18bee0964',
      'stop.ps1': '8f85d3380af5eee77fd6bd27cc14810ca144048095a941954c966bf07201d855',
      'context-relay.py': '51c36d95ca32a70fdc3e29e39c4c648411384064b7f5960444108a60aceb6357',
    } as Record<string, string>,
    runner: {
      url: 'https://github.com/km6slf/t-qwen4-windows/releases/download/v1.1/t-qwen4-llama-server-win-x64-cuda13-rtx20-50.zip',
      sha256: '8e29e7bd7bad2274251a3ac0cdc486c72287e83b5dbf2144570f1aac02ecca7a',
      size: 627_273_624,
    },
  },
};

export const fileUrl = (name: string) => `${HF}/${name}`;

/** Where T-Qwen4's files go: TQWEN4_HOME, else %LOCALAPPDATA%\T-Qwen4 or $XDG_DATA_HOME/t-qwen4. */
export function tqwen4Home(sys: Sys): string {
  if (sys.env.TQWEN4_HOME) return sys.env.TQWEN4_HOME;
  if (sys.platform === 'win32') return join(sys.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'T-Qwen4');
  return join(sys.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 't-qwen4');
}

// ---- sizing: start.ps1's GPU memory model (common.ps1), fitted on an RTX 5070 Ti Laptop -------------------------

const KV_BYTES: Record<string, number> = { f16: 1, q8_0: 34 / 64, q4_0: 18 / 64 };

/** GPU memory (MiB) for a context and N layers' experts in system RAM. */
export function gpuMiB(ctx: number, cpuMoe: number, k = 'f16', v = 'f16'): number {
  const perToken = 0.00977 * KV_BYTES[k]! + 0.00977 * KV_BYTES[v]! + 0.0019;
  return Math.floor(9124 - 175 * cpuMoe + perToken * ctx);
}

export interface FitPlan {
  ctx: number;
  cpuMoe: number;
  fits: boolean;
}

/** Fewest experts in RAM first, then the largest context (96K down to 32K) that fits the budget; as start.ps1. */
export function fitPlan(budgetMiB: number, ctx = 0, cpuMoe = -1, maxCtx = 98_304, minCtx = 32_768): FitPlan {
  const ctxs: number[] = [];
  if (ctx > 0) ctxs.push(ctx);
  else for (let c = maxCtx; c >= minCtx; c -= 8192) ctxs.push(c);
  const moes = cpuMoe >= 0 ? [cpuMoe] : Array.from({ length: 41 }, (_, i) => i);
  for (const m of moes) for (const c of ctxs) if (gpuMiB(c, m) <= budgetMiB) return { ctx: c, cpuMoe: m, fits: true };
  return { ctx: ctxs[ctxs.length - 1]!, cpuMoe: moes[moes.length - 1]!, fits: false };
}

// ---- the model files --------------------------------------------------------------------------------------------

/** Files checked once by SHA-256, by path, size and time, so a later run checks only their sizes. */
function verifiedPath(stateDir: string) {
  return join(stateDir, 'verified.json');
}

/** The two files in `dir`: downloaded when missing, checked when present. */
export async function ensureModelFiles(
  dir: string,
  stateDir: string,
  sys: Sys,
  files: { name: string; size: number; sha256: string; url?: string }[] = TQWEN4.files,
): Promise<string[]> {
  const paths: string[] = [];
  let verified: string[] = [];
  try {
    verified = JSON.parse(readFileSync(verifiedPath(stateDir), 'utf8')) as string[];
  } catch {
    /* none yet */
  }
  for (const f of files) {
    const path = join(dir, f.name);
    if (existsSync(path)) {
      const st = statSync(path);
      if (st.size !== f.size) {
        throw new Error(`${path} is ${st.size} bytes, not ${f.size}: remove it, or give --model-dir with the right files.`);
      }
      const key = `${path}|${st.size}|${Math.floor(st.mtimeMs)}`;
      if (!verified.includes(key)) {
        sys.log(`Checking ${f.name} (SHA-256, once; about a minute)…`);
        const sha = await sha256File(path);
        if (sha !== f.sha256) throw new Error(`${path} does not match its SHA-256 (got ${sha}).`);
        verified.push(key);
        mkdirSync(stateDir, { recursive: true });
        writeFileSync(verifiedPath(stateDir), JSON.stringify(verified, null, 2) + '\n');
      }
    } else {
      sys.log(`Downloading ${f.name} (${(f.size / 1e9).toFixed(1)} GB) from Hugging Face…`);
      await downloadFile({ url: f.url ?? fileUrl(f.name), sha256: f.sha256, size: f.size }, path, sys.fetch, sys.log);
      const st = statSync(path);
      verified.push(`${path}|${st.size}|${Math.floor(st.mtimeMs)}`); // checked while downloading
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(verifiedPath(stateDir), JSON.stringify(verified, null, 2) + '\n');
    }
    paths.push(path);
  }
  return paths;
}

// ---- Linux: the server ------------------------------------------------------------------------------------------

/** llama-server's arguments, as start.ps1 runs it (f16 KV cache, the table in RAM, the model's sampling). */
export function linuxServerArgs(files: string[], plan: FitPlan, port: number): string[] {
  return [
    '-m', files[0]!, '--ple', files[1]!, '-ot', 'per_layer_token_embd=CPU',
    '-ngl', '99', '-fa', 'on', '-c', String(plan.ctx), '-np', '1', '--fit', 'off',
    '-ctk', 'f16', '-ctv', 'f16', '--jinja', '--cache-ram', '8192', '--n-cpu-moe', String(plan.cpuMoe),
    '--temp', '1.0', '--top-p', '0.95', '--top-k', '20', '--min-p', '0',
    '--alias', 't-qwen4-35b-a3b', '--host', '127.0.0.1', '--port', String(port),
  ];
}

/** The fork's llama-server: --server, else one built here earlier, else built now from the fork's source. */
export function ensureLinuxServer(home: string, given: string | undefined, sys: Sys): string {
  if (given) {
    if (!existsSync(given)) throw new Error(`--server: ${given} not found.`);
    return given;
  }
  const src = join(home, 'llama.cpp');
  const built = join(src, 'build', 'bin', 'llama-server');
  if (existsSync(built)) return built;
  const missing = ['git', 'cmake'].filter((cmd) => sys.run(cmd, ['--version']).status !== 0);
  const nvcc = sys.run('nvcc', ['--version']).status === 0 || existsSync('/usr/local/cuda/bin/nvcc');
  if (missing.length || !nvcc) {
    throw new Error(
      `Building TernaryNet's llama.cpp fork (tag ${TQWEN4.forkTag}) needs git, cmake, a C++ compiler and the CUDA ` +
        `toolkit; missing: ${[...missing, ...(nvcc ? [] : ['nvcc (CUDA toolkit)'])].join(', ')}. Install them, or build ` +
        'it elsewhere and give --server <path to llama-server>.',
    );
  }
  sys.log(`Building TernaryNet's llama.cpp fork (tag ${TQWEN4.forkTag}) in ${src}: about 15 minutes, once…`);
  const env = { ...sys.env, PATH: `${sys.env.PATH ?? ''}:/usr/local/cuda/bin` };
  const steps: [string, string[]][] = [
    ...(existsSync(join(src, 'CMakeLists.txt'))
      ? []
      : [['git', ['clone', '--depth', '1', '--branch', TQWEN4.forkTag, 'https://github.com/TernaryNet/llama.cpp', src]] as [string, string[]]]),
    ['cmake', ['-S', src, '-B', join(src, 'build'), '-DCMAKE_BUILD_TYPE=Release', '-DGGML_CUDA=ON', '-DLLAMA_CURL=OFF',
      '-DCMAKE_CUDA_ARCHITECTURES=native']],
    ['cmake', ['--build', join(src, 'build'), '--config', 'Release', '-j', '--target', 'llama-server']],
  ];
  for (const [cmd, args] of steps) {
    mkdirSync(home, { recursive: true });
    const r = sys.run(cmd, args, { inherit: true, env });
    if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 2).join(' ')} failed (exit ${r.status}); see above.`);
  }
  if (!existsSync(built)) throw new Error(`The build finished without ${built}.`);
  return built;
}

// ---- Windows: the maintainer's scripts ----------------------------------------------------------------------------

/** Their scripts and server in `root` (a t-qwen4-windows folder): fetched and checked when missing. */
export async function ensureWindowsRoot(root: string, sys: Sys, w: typeof TQWEN4.windows = TQWEN4.windows): Promise<void> {
  for (const [name, sha] of Object.entries(w.scripts)) {
    const path = join(root, 'scripts', name);
    if (existsSync(path)) continue; // a clone of the user's own: kept as it is
    const url = `https://raw.githubusercontent.com/${w.repo}/${w.commit}/scripts/${name}`;
    const response = await sys.fetch(url, { redirect: 'follow' });
    if (!response.ok) throw new Error(`Could not download ${url}: HTTP ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    const got = createHash('sha256').update(data).digest('hex');
    if (got !== sha) throw new Error(`${name} from ${w.repo} does not match its pinned SHA-256 (got ${got}).`);
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(path, data);
  }
  if (!existsSync(join(root, 'llama.cpp', 'build', 'bin', 'llama-server.exe'))) {
    sys.log(`Downloading the prebuilt T-Qwen4 server (${(w.runner.size / 1e6).toFixed(0)} MB, RTX 20-50, CUDA 13) from ${w.repo}…`);
    const zip = join(root, 'runner.zip');
    await downloadFile(w.runner, zip, sys.fetch, sys.log);
    // The zip holds llama.cpp/build/bin/… with the CUDA runtime: it needs only an NVIDIA driver 580 or newer.
    extractZip(readFileSync(zip), root, { maxEntryBytes: 2 * 1024 ** 3 });
    if (!existsSync(join(root, 'llama.cpp', 'build', 'bin', 'llama-server.exe'))) throw new Error('The server zip had no llama-server.exe.');
  }
}

/** start.ps1, detached: it sizes the server to the free GPU memory, starts it and the relay, and returns. */
export function windowsStartArgs(root: string, port: number): string[] {
  return [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'start.ps1'),
    '-Detach', '-Port', String(port), '-ServerPort', String(port + 1),
  ];
}

export const windowsStopArgs = (root: string) => ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'stop.ps1')];
