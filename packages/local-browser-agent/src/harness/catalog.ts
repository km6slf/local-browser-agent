// The agent apps ("harnesses") that can use the local model and nanobrowser's browser tools: OpenCode, Hermes Agent
// and OpenClaw. Finding them, and installing a missing one at the version tested, the way the maintainer's
// t-qwen4-windows does it (scripts/connect.ps1): npm for OpenCode and OpenClaw, Hermes' own installer at a pinned tag.
import { accessSync, constants, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { sha256Bytes } from '../models/download.js';
import type { RunResult, Sys } from '../models/sys.js';

export type HarnessId = 'opencode' | 'hermes' | 'openclaw';
export const HARNESS_IDS: HarnessId[] = ['opencode', 'hermes', 'openclaw'];

export interface HarnessInfo {
  id: HarnessId;
  title: string;
  cmd: string;
  /** The version tested with the local models and the browser tools; the one installed. */
  tested: string;
  npm?: string;
}

/** The same versions t-qwen4-windows pins (connect.ps1, `$Apps`); raise one only after a real task worked with it. */
export const HARNESSES: Record<HarnessId, HarnessInfo> = {
  opencode: { id: 'opencode', title: 'OpenCode', cmd: 'opencode', tested: '2.5.1', npm: '@opencode/cli' },
  hermes: { id: 'hermes', title: 'Hermes Agent', cmd: 'hermes', tested: '2026.9.24' },
  openclaw: { id: 'openclaw', title: 'OpenClaw', cmd: 'openclaw', tested: '2026.10.35', npm: 'openclaw' },
};

/** Hermes Agent's own installer, at the commit of tag v2026.9.24, checked by SHA-256 before it runs. */
export const HERMES_INSTALLER = {
  tag: 'v2026.9.24',
  commit: 'f97608f178d1ffeca59860195ab7da295f7c8e5f',
  sh: { file: 'install.sh', sha256: '2017ddf0cc7bc6cfb70d40dc9fba1d916f47dbcccf5fe73bdee2cf93a11262af' },
  ps1: { file: 'install.ps1', sha256: '0a80dfeb7434229933bac32e73140d10086dff81bd84b156e71be9abc87cddf2' },
};
export const hermesInstallerUrl = (file: string, commit = HERMES_INSTALLER.commit) =>
  `https://raw.githubusercontent.com/NousResearch/hermes-agent/${commit}/scripts/${file}`;

export function parseHarness(v: string): HarnessId | null {
  const k = v.toLowerCase();
  if (k === 'hermes-agent') return 'hermes';
  return (HARNESS_IDS as string[]).includes(k) ? (k as HarnessId) : null;
}

/** "hermes,openclaw", "all" or "none". */
export function parseHarnessList(v: string): HarnessId[] | null {
  if (v === 'none' || v === '') return [];
  if (v === 'all') return [...HARNESS_IDS];
  const ids = v.split(',').map((s) => parseHarness(s.trim()));
  return ids.every((i): i is HarnessId => i !== null) ? [...new Set(ids)] : null;
}

/** The version in what `<app> --version` prints. */
export function versionOf(text: string): string | null {
  return (
    /\((\d{4}\.\d+\.\d+(?:\.\d+)?)\)/.exec(text)?.[1] ?? // Hermes Agent v0.21.5 (2026.9.24)
    /(\d{4}\.\d+\.\d+(?:\.\d+)?)/.exec(text)?.[1] ?? // OpenClaw 2026.10.35 (eff307f)
    /v?(\d+\.\d+\.\d+)/.exec(text)?.[1] ?? // opencode v2.5.1
    null
  );
}

/**
 * Runs an app's command. On Windows npm installs `.cmd` shims, which only a shell starts: there the arguments are
 * quoted for cmd.exe.
 */
export function runApp(
  sys: Sys,
  cmd: string,
  args: string[],
  opts: { inherit?: boolean; stdin?: boolean; cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): RunResult {
  if (sys.platform !== 'win32') return sys.run(cmd, args, opts);
  const q = (a: string) => (/^[\w./:=@,+-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`);
  return sys.run(cmd, args.map(q), { ...opts, shell: true });
}

export interface Found {
  installed: boolean;
  version?: string | null;
}

export function findHarness(id: HarnessId, sys: Sys): Found {
  const r = runApp(sys, HARNESSES[id].cmd, ['--version'], { timeoutMs: 30_000 });
  if (r.error || r.status !== 0) return { installed: false };
  return { installed: true, version: versionOf(`${r.stdout}\n${r.stderr}`) };
}

/** Why this Node.js cannot run the app, or null. OpenClaw needs Node 24.16+ (not 25) or 26.1+. */
export function nodeProblem(id: HarnessId, nodeVersion: string): string | null {
  if (id !== 'openclaw') return null;
  const [maj = 0, min = 0] = nodeVersion.replace(/^v/, '').split('.').map(Number);
  if ((maj === 24 && min >= 16) || (maj === 26 && min >= 1) || maj >= 27) return null;
  return `OpenClaw needs Node.js 24.16+ or 26.1+; this is ${nodeVersion}.`;
}

/**
 * Where `npm install -g` can write without administrator rights: npm's own global folder when it is writable (on
 * Windows it is in the user's profile), else ~/.local (its bin folder is on PATH in most Linux desktops).
 */
export function npmPrefix(sys: Sys): { prefix: string | null; bin: string } {
  const r = runApp(sys, 'npm', ['prefix', '-g']);
  const global = r.status === 0 ? r.stdout.trim() : '';
  if (sys.platform === 'win32') return { prefix: null, bin: global };
  const lib = join(global, 'lib', 'node_modules');
  try {
    accessSync(global ? lib : '/nonexistent', constants.W_OK);
    return { prefix: null, bin: join(global, 'bin') };
  } catch {
    const home = sys.env.HOME ?? homedir();
    return { prefix: join(home, '.local'), bin: join(home, '.local', 'bin') };
  }
}

export interface InstallOptions {
  /** The newest release instead of the tested one. */
  latest?: boolean;
  /** Where the Hermes installer is saved before it runs. */
  tmpDir: string;
  nodeVersion?: string;
  installer?: typeof HERMES_INSTALLER;
}

/** Installs the app at its tested version. Throws with what to do when it cannot. */
export async function installHarness(id: HarnessId, sys: Sys, o: InstallOptions): Promise<void> {
  const app = HARNESSES[id];
  const want = o.latest ? 'latest' : app.tested;
  if (app.npm) {
    const node = o.nodeVersion ?? process.version;
    const problem = nodeProblem(id, node);
    if (problem) throw new Error(`${problem} Update Node.js (nodejs.org, or winget upgrade OpenJS.NodeJS.LTS), then run this again.`);
    if (runApp(sys, 'npm', ['--version']).status !== 0) throw new Error(`${app.title} installs with npm, which was not found: install Node.js (nodejs.org).`);
    const { prefix, bin } = npmPrefix(sys);
    const args = ['install', '-g', `${app.npm}@${want}`, '--no-audit', '--no-fund', ...(prefix ? ['--prefix', prefix] : [])];
    sys.log(`npm ${args.join(' ')}`);
    const r = runApp(sys, 'npm', args, { inherit: true });
    if (r.status !== 0) throw new Error(`npm could not install ${app.npm}@${want} (exit ${r.status}).`);
    const path = (sys.env.PATH ?? sys.env.Path ?? '').split(delimiter);
    if (bin && !path.includes(bin)) sys.log(`Add ${bin} to your PATH (then open a new terminal) to run ${app.cmd}.`);
    return;
  }
  // Hermes: its official installer (uv-managed Python; puts `hermes` in ~/.local/bin or on the user PATH).
  const inst = o.installer ?? HERMES_INSTALLER;
  const win = sys.platform === 'win32';
  const file = win ? inst.ps1 : inst.sh;
  const url = hermesInstallerUrl(file.file, inst.commit);
  sys.log(`Downloading the Hermes installer (${inst.tag}) …`);
  const res = await sys.fetch(url);
  if (!res.ok) throw new Error(`Could not download ${url} (HTTP ${res.status}).`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!o.latest && sha256Bytes(bytes) !== file.sha256) {
    throw new Error(`The Hermes installer at ${url} does not match its pinned SHA-256; not run.`);
  }
  mkdirSync(o.tmpDir, { recursive: true });
  const path = join(o.tmpDir, `hermes-${file.file}`);
  writeFileSync(path, bytes);
  sys.log('Running it (a few minutes: it sets up Python with uv and the agent; its own browser is skipped, nanobrowser is the browser) …');
  const r = win
    ? sys.run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path, '-SkipSetup', '-NonInteractive', ...(o.latest ? [] : ['-Tag', inst.tag])], { inherit: true })
    : sys.run('bash', [path, ...(o.latest ? [] : ['--branch', inst.tag]), '--skip-setup', '--non-interactive', '--skip-browser', '--skip-computer-use'], { inherit: true });
  if (r.status !== 0) throw new Error(`The Hermes installer stopped (exit ${r.status}).`);
}
