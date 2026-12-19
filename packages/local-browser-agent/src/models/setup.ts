// Setting up a local model for OpenCode and nanobrowser: download what is missing, start its server in the
// background, and read back what it serves (its context per slot, images). The server's pid is kept in the state
// directory (model-server.json) so `model stop`, `uninstall` and a model switch stop it, and only it.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODELS, type ManagedModel } from './catalog.js';
import { describeHardware, detectGpus, pickGpu } from './hardware.js';
import type { Sys } from './sys.js';
import { LAUNCHER, downloadArgs, downloadHint, ensureLauncher, findPython, launchArgs } from './tinkling.js';

/** Pinned downloads, replaceable in tests. */
export interface Pins {
  launcher: { url: string; sha256: string };
}
const PINS: Pins = { launcher: LAUNCHER };
import {
  ensureLinuxServer,
  ensureModelFiles,
  ensureWindowsRoot,
  fitPlan,
  gpuMiB,
  linuxServerArgs,
  tqwen4Home,
  TQWEN4,
  windowsStartArgs,
  windowsStopArgs,
} from './tqwen4.js';

/** How a managed model's server is started; kept in the install record, so `launch` can start it again. */
export interface StartOptions {
  port: number;
  /** nvidia-smi index ("none": the CPU, T-Inkling only). */
  gpu?: string;
  /** An existing llama-server of the right fork. */
  server?: string;
  /** T-Inkling: existing model and image adapter files. */
  modelFile?: string;
  mmproj?: string;
  /** T-Qwen4: a folder with both model files. */
  modelDir?: string;
  /** T-Qwen4 on Windows: a t-qwen4-windows folder (the maintainer's scripts). */
  root?: string;
  /** Context in tokens (T-Inkling: 8k-128k; T-Qwen4: fixed instead of sized to the GPU). */
  context?: number;
}

export interface ServerState {
  model: ManagedModel;
  /** The program this package started (T-Inkling's launcher, or llama-server); none when start.ps1 started it. */
  pid?: number;
  /** T-Qwen4 on Windows: the folder whose stop.ps1 stops it. */
  root?: string;
  url: string;
  log?: string;
  startedAt: string;
}

export const serverStatePath = (stateDir: string) => join(stateDir, 'model-server.json');

export function readServerState(stateDir: string): ServerState | null {
  try {
    return JSON.parse(readFileSync(serverStatePath(stateDir), 'utf8')) as ServerState;
  } catch {
    return null;
  }
}

export const baseUrlFor = (port: number) => `http://127.0.0.1:${port}/v1`;
const root = (baseUrl: string) => baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');

/** What a server says about itself: its models, and on llama.cpp its context per slot and image support. */
export interface ServerInfo {
  models: string[];
  context?: number;
  images?: boolean;
}

export async function serverInfo(baseUrl: string, fetchFn: typeof fetch, apiKey?: string): Promise<ServerInfo | null> {
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const get = async (url: string) => {
    const r = await fetchFn(url, { headers, signal: AbortSignal.timeout(5_000) });
    return r.ok ? ((await r.json()) as Record<string, unknown>) : null;
  };
  let list: Record<string, unknown> | null;
  try {
    list = await get(`${root(baseUrl)}/v1/models`);
  } catch {
    return null;
  }
  if (!list) return null;
  const data = Array.isArray(list.data) ? (list.data as Record<string, unknown>[]) : [];
  const info: ServerInfo = { models: data.map((m) => String(m.id)) };
  const listed = data.map((m) => m.context_length ?? m.max_model_len ?? m.max_context_length).find((n) => typeof n === 'number');
  if (typeof listed === 'number') info.context = listed;
  try {
    const props = await get(`${root(baseUrl)}/props`);
    const settings = props?.default_generation_settings as Record<string, unknown> | undefined;
    if (typeof settings?.n_ctx === 'number' && settings.n_ctx > 0) info.context = settings.n_ctx;
    const modalities = props?.modalities as Record<string, unknown> | undefined;
    if (typeof modalities?.vision === 'boolean') info.images = modalities.vision;
  } catch {
    /* not llama.cpp */
  }
  return info;
}

/** The server's /health answers 200 (llama-server, and the relay in front of it). */
export async function healthy(baseUrl: string, fetchFn: typeof fetch): Promise<boolean> {
  try {
    return (await fetchFn(`${root(baseUrl)}/health`, { signal: AbortSignal.timeout(3_000) })).status === 200;
  } catch {
    return false;
  }
}

function tail(path: string | undefined, lines = 15): string {
  if (!path || !existsSync(path)) return '';
  return readFileSync(path, 'utf8').split('\n').slice(-lines).join('\n');
}

/** Downloads (and on Linux, for T-Qwen4, builds) what the model needs. Nothing is started. */
export async function prepare(model: ManagedModel, o: StartOptions, stateDir: string, sys: Sys, pins: Pins = PINS): Promise<void> {
  if (model === 't-inkling') {
    const python = findPython(sys);
    if (!python) {
      throw new Error(
        "T-Inkling's launcher needs Python 3.9 or later. Install it (python.org; on Windows `winget install " +
          'Python.Python.3.13`) and run this again.',
      );
    }
    const launcher = await ensureLauncher(join(stateDir, 'models', 't-inkling'), sys, pins.launcher);
    sys.log('Downloading T-Inkling (model, image adapter' + (o.server ? '' : ', prebuilt server') + ") with its launcher; files you already have are kept…");
    const r = sys.run(python.cmd, [...python.pre, launcher, ...downloadArgs(tinklingOptions(o))], { inherit: true });
    if (r.status !== 0) throw new Error(`T-Inkling's launcher stopped (exit ${r.status}). ${downloadHint(tinklingOptions(o))}`);
    return;
  }
  if (sys.platform === 'win32') {
    const dir = o.root ?? join(tqwen4Home(sys), 't-qwen4-windows');
    if (o.modelDir && o.modelDir !== join(dir, 'models')) {
      throw new Error(`On Windows, start.ps1 reads the model from ${join(dir, 'models')}: move the files there, or give --tqwen4-dir <your t-qwen4-windows folder>.`);
    }
    await ensureWindowsRoot(dir, sys);
    await ensureModelFiles(join(dir, 'models'), stateDir, sys);
    return;
  }
  if (sys.platform !== 'linux') {
    throw new Error('`install --model t-qwen4` sets T-Qwen4 up on Linux and Windows. On this system, start it yourself and give its address: --model http://127.0.0.1:<port>/v1.');
  }
  await ensureModelFiles(o.modelDir ?? join(tqwen4Home(sys), 'models'), stateDir, sys);
  ensureLinuxServer(tqwen4Home(sys), o.server, sys);
}

function tinklingOptions(o: StartOptions) {
  return {
    port: o.port,
    ...(o.gpu !== undefined ? { gpu: o.gpu } : {}),
    ...(o.server ? { server: o.server } : {}),
    ...(o.modelFile ? { modelFile: o.modelFile } : {}),
    ...(o.mmproj ? { mmproj: o.mmproj } : {}),
    ...(o.context ? { context: String(o.context) } : {}),
  };
}

/**
 * Starts the model's server and waits until it answers. A server of this model already answering on the port is
 * used as it is; another server there is an error.
 */
export async function startServer(
  model: ManagedModel,
  o: StartOptions,
  stateDir: string,
  sys: Sys,
  waitMs = 20 * 60_000,
  pins: Pins = PINS,
): Promise<ServerState> {
  const info = MODELS[model];
  const url = baseUrlFor(o.port);
  const running = await serverInfo(url, sys.fetch);
  if (running) {
    if (running.models.includes(info.modelId) || (model === 't-qwen4' && sys.platform === 'win32')) {
      sys.log(`${info.name} already answers at ${url}.`);
      return readServerState(stateDir) ?? { model, url, startedAt: new Date().toISOString() };
    }
    throw new Error(`Another server answers at ${url} (${running.models.join(', ') || 'no models'}): stop it, or choose another port with --port.`);
  }
  mkdirSync(stateDir, { recursive: true });
  const log = join(stateDir, 'model-server.log');
  let state: ServerState;
  if (model === 't-inkling') {
    const python = findPython(sys);
    if (!python) throw new Error("T-Inkling's launcher needs Python 3.9 or later.");
    const launcher = await ensureLauncher(join(stateDir, 'models', 't-inkling'), sys, pins.launcher);
    sys.log(`Starting T-Inkling with its launcher (${o.context ? `${Math.round(o.context / 1024)}K` : '64K'} context, images on, 127.0.0.1:${o.port}); log: ${log}`);
    const pid = sys.start(python.cmd, [...python.pre, launcher, ...launchArgs(tinklingOptions(o))], { log });
    state = { model, pid, url, log, startedAt: new Date().toISOString() };
  } else if (sys.platform === 'win32') {
    const dir = o.root ?? join(tqwen4Home(sys), 't-qwen4-windows');
    sys.log(`Starting T-Qwen4 with ${join(dir, 'scripts', 'start.ps1')} (sized to the free GPU memory; relay on ${o.port})…`);
    const r = sys.run('powershell.exe', windowsStartArgs(dir, o.port), { inherit: true });
    if (r.status !== 0) throw new Error(`start.ps1 failed (exit ${r.status}); see ${join(dir, 'logs')}.`);
    state = { model, root: dir, url, log: join(dir, 'logs', 'server.log'), startedAt: new Date().toISOString() };
  } else {
    const home = tqwen4Home(sys);
    const files = TQWEN4.files.map((f) => join(o.modelDir ?? join(home, 'models'), f.name));
    const server = ensureLinuxServer(home, o.server, sys);
    const gpus = detectGpus(sys);
    const gpu = pickGpu(gpus, o.gpu, sys.env);
    if (!gpu) throw new Error(`No NVIDIA GPU ${o.gpu ?? ''} found (nvidia-smi): T-Qwen4 is set up for NVIDIA GPUs.`);
    const plan = fitPlan(gpu.freeMiB - 400, o.context ?? 0);
    sys.log(
      `GPU ${gpu.index} (${gpu.name}): context ${plan.ctx} tokens, experts of ${plan.cpuMoe} of 40 layers in system RAM, ` +
        `about ${gpuMiB(plan.ctx, plan.cpuMoe)} MiB on the GPU.`,
    );
    if (!plan.fits) sys.log('Warning: it does not fit in the free GPU memory even with every expert in RAM; close other GPU programs.');
    const memory = sys.memory();
    if (memory.total < 31 * 1024 ** 3) sys.log(`Warning: ${describeHardware([], memory)[0]}: T-Qwen4 needs 32 GB or more (its 21.8 GB table stays in RAM).`);
    const env = { ...sys.env, CUDA_DEVICE_ORDER: 'PCI_BUS_ID', CUDA_VISIBLE_DEVICES: String(gpu.index) };
    sys.log(`Starting T-Qwen4 on 127.0.0.1:${o.port}; log: ${log}`);
    const pid = sys.start(server, linuxServerArgs(files, plan, o.port), { log, env });
    state = { model, pid, url, log, startedAt: new Date().toISOString() };
  }
  writeFileSync(serverStatePath(stateDir), JSON.stringify(state, null, 2) + '\n');
  // Loading takes a minute or two; the first T-Inkling start also checks the files' SHA-256.
  const until = Date.now() + waitMs;
  let next = Date.now() + 30_000;
  while (Date.now() < until) {
    if (await healthy(url, sys.fetch)) return state;
    if (state.pid && !sys.alive(state.pid)) {
      rmSync(serverStatePath(stateDir), { force: true });
      throw new Error(`The ${info.name} server stopped while starting. Last lines of ${state.log}:\n${tail(state.log)}`);
    }
    if (Date.now() > next) {
      sys.log(`  still loading… (log: ${state.log})`);
      next = Date.now() + 30_000;
    }
    await sys.sleep(1_000);
  }
  throw new Error(`The ${info.name} server did not answer within ${Math.round(waitMs / 60_000)} minutes; see ${state.log}.`);
}

/** Stops the server this package started, if it runs. Returns what it did. */
export function stopServer(stateDir: string, sys: Sys): string | null {
  const state = readServerState(stateDir);
  if (!state) return null;
  rmSync(serverStatePath(stateDir), { force: true });
  if (state.root) {
    sys.run('powershell.exe', windowsStopArgs(state.root), { inherit: true });
    return `Stopped ${MODELS[state.model].name} (stop.ps1 in ${state.root}).`;
  }
  if (state.pid && sys.alive(state.pid)) {
    sys.stop(state.pid);
    return `Stopped ${MODELS[state.model].name} (pid ${state.pid}).`;
  }
  return null;
}
