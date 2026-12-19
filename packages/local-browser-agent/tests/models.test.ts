import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseChoice } from '../src/models/catalog.js';
import { downloadFile } from '../src/models/download.js';
import { describeHardware, parseNvidiaSmi, pickGpu } from '../src/models/hardware.js';
import type { RunResult, Sys } from '../src/models/sys.js';
import { downloadArgs, ensureLauncher, findPython, launchArgs } from '../src/models/tinkling.js';
import {
  ensureLinuxServer,
  ensureModelFiles,
  ensureWindowsRoot,
  fitPlan,
  gpuMiB,
  linuxServerArgs,
  TQWEN4,
  windowsStartArgs,
} from '../src/models/tqwen4.js';
import { prepare, readServerState, serverInfo, startServer, stopServer } from '../src/models/setup.js';
import { configureModel, parseContext } from '../src/models/configure.js';
import { applyModelConfig, providerEntry, removeModelConfig, type ModelProvider } from '../src/install/opencode.js';
import { localModelChecks, modelChecks } from '../src/doctor/checks.js';
import { makeZip } from './zip.js';

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lba-models-'));
  return () => rmSync(dir, { recursive: true, force: true });
});

/** Answers by path: a function of the URL, or a fixed body. */
type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface FakeSys extends Sys {
  runs: { cmd: string; args: string[]; env?: NodeJS.ProcessEnv }[];
  starts: { cmd: string; args: string[]; env?: NodeJS.ProcessEnv; log: string }[];
  stopped: number[];
  lines: string[];
}

function fakeSys(opts: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  route?: Route;
  run?: (cmd: string, args: string[]) => Partial<RunResult> | undefined;
  alive?: (pid: number) => boolean;
  memory?: number;
} = {}): FakeSys {
  const sys: FakeSys = {
    platform: opts.platform ?? 'linux',
    env: opts.env ?? {},
    fetch: (async (input: string | URL, init?: RequestInit) => {
      if (!opts.route) throw new Error('offline');
      return opts.route(String(input), init);
    }) as typeof fetch,
    runs: [],
    starts: [],
    stopped: [],
    lines: [],
    run(cmd, args, o = {}) {
      sys.runs.push({ cmd, args, ...(o.env ? { env: o.env } : {}) });
      const r = opts.run?.(cmd, args);
      return { status: 0, stdout: '', stderr: '', ...r };
    },
    start(cmd, args, o) {
      sys.starts.push({ cmd, args, ...(o.env ? { env: o.env } : {}), log: o.log });
      return 4242;
    },
    alive: opts.alive ?? (() => true),
    stop(pid) {
      sys.stopped.push(pid);
    },
    log(line) {
      sys.lines.push(line);
    },
    sleep: async () => {},
    memory: () => ({ total: opts.memory ?? 64 * 1024 ** 3, available: 48 * 1024 ** 3 }),
  };
  return sys;
}

const python = (cmd: string, args: string[]) =>
  (cmd === 'python3' || cmd === 'py') && args.includes('-c') ? { stdout: '3.12\n' } : undefined;

/** A llama-server that answers once it has "loaded": /health 503 for the first `after` polls. */
function llamaServer(model: string, ctx: number, vision: boolean, after = 2): Route {
  let polls = 0;
  let up = after < 0;
  return (url) => {
    if (url.endsWith('/health')) {
      up = ++polls > after;
      return new Response('', { status: up ? 200 : 503 });
    }
    if (!up) throw new Error('connection refused');
    if (url.endsWith('/v1/models')) return json({ data: [{ id: model, owned_by: 'llamacpp' }] });
    if (url.endsWith('/props')) return json({ default_generation_settings: { n_ctx: ctx }, modalities: { vision }, total_slots: 1 });
    return new Response('', { status: 404 });
  };
}

describe('the choice', () => {
  it('reads --model and --context', () => {
    expect(parseChoice('t-inkling')).toBe('t-inkling');
    expect(parseChoice('T-Qwen4')).toBe('t-qwen4');
    expect(parseChoice('none')).toBe('none');
    expect(parseChoice('http://127.0.0.1:1234/v1')).toEqual({ url: 'http://127.0.0.1:1234/v1' });
    expect(parseChoice('gpt-9')).toBeNull();
    expect(parseContext('64k')).toBe(65536);
    expect(parseContext('98304')).toBe(98304);
    expect(() => parseContext('lots')).toThrow(/--context/);
  });

  it('reads nvidia-smi and picks the GPU', () => {
    const gpus = parseNvidiaSmi('0, NVIDIA GeForce RTX 5070 Laptop GPU, 12227, 600, 11627\n1, RTX 4070, 12282, 394, 11888\n');
    expect(gpus).toHaveLength(2);
    expect(pickGpu(gpus, undefined, {})?.index).toBe(1); // most free
    expect(pickGpu(gpus, '0', {})?.index).toBe(0);
    expect(pickGpu(gpus, undefined, { CUDA_VISIBLE_DEVICES: '0' })?.index).toBe(0);
    expect(pickGpu(gpus, '7', {})).toBeNull();
    expect(describeHardware(gpus, { total: 64 * 1024 ** 3, available: 40 * 1024 ** 3 }).join('\n')).toMatch(
      /GPU 0: NVIDIA GeForce RTX 5070 Laptop GPU, 11.9 GB \(11.4 GB free\)[\s\S]*System RAM: 64 GB \(40 GB available\)/,
    );
  });
});

describe('downloads', () => {
  let server: Server;
  let base: string;
  const body = Buffer.from('0123456789'.repeat(1000));
  let ranges: (string | undefined)[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      ranges.push(req.headers.range);
      const m = /bytes=(\d+)-/.exec(req.headers.range ?? '');
      if (req.url === '/norange' || !m) {
        res.writeHead(200, { 'content-length': body.length });
        res.end(body);
        return;
      }
      const from = Number(m[1]);
      if (from >= body.length) {
        res.writeHead(416);
        res.end();
        return;
      }
      res.writeHead(206, { 'content-length': body.length - from });
      res.end(body.subarray(from));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  beforeEach(() => {
    ranges = [];
  });

  it('downloads, checks the SHA-256, and resumes a partial file with a Range request', async () => {
    const dest = join(dir, 'm.gguf');
    writeFileSync(`${dest}.part`, body.subarray(0, 4000));
    await downloadFile({ url: `${base}/f`, sha256: sha(body), size: body.length }, dest, fetch);
    expect(ranges).toEqual(['bytes=4000-']);
    expect(readFileSync(dest)).toEqual(body);
    expect(existsSync(`${dest}.part`)).toBe(false);
  });

  it('starts again when the server ignores the range, and deletes a file that does not match', async () => {
    const dest = join(dir, 'n.gguf');
    writeFileSync(`${dest}.part`, 'garbage');
    await downloadFile({ url: `${base}/norange`, sha256: sha(body), size: body.length }, dest, fetch);
    expect(readFileSync(dest)).toEqual(body);
    const bad = join(dir, 'bad.gguf');
    await expect(downloadFile({ url: `${base}/f`, sha256: 'ab'.repeat(32), size: body.length }, bad, fetch)).rejects.toThrow(
      /does not match its pinned SHA-256/,
    );
    expect(existsSync(`${bad}.part`)).toBe(false);
    expect(existsSync(bad)).toBe(false);
  });

  it('takes a complete part (416) and refuses a short download', async () => {
    const dest = join(dir, 'o.gguf');
    writeFileSync(`${dest}.part`, body);
    await downloadFile({ url: `${base}/f`, sha256: sha(body), size: body.length }, dest, fetch);
    expect(ranges).toEqual([]); // complete by size: not even asked
    const short = join(dir, 'p.gguf');
    await expect(downloadFile({ url: `${base}/f`, sha256: sha(body), size: body.length + 5 }, short, fetch)).rejects.toThrow(
      /got 10000 bytes of 10005; run the command again to resume/,
    );
  });
});

describe('T-Inkling through its launcher', () => {
  const script = '#!/usr/bin/env python3\nprint("launcher")\n';
  const pinned = { url: 'https://raw.example/tinkling.py', sha256: sha(script) };

  it('fetches the launcher at its pinned SHA-256, reuses a matching copy, and refuses another', async () => {
    let fetched = 0;
    const sys = fakeSys({ route: () => (fetched++, new Response(script)) });
    const path = await ensureLauncher(dir, sys, pinned);
    expect(readFileSync(path, 'utf8')).toBe(script);
    await ensureLauncher(dir, sys, pinned);
    expect(fetched).toBe(1);
    const tampered = fakeSys({ route: () => new Response(script + '#x') });
    await expect(ensureLauncher(join(dir, 'other'), tampered, pinned)).rejects.toThrow(/does not match its pinned SHA-256/);
    expect(existsSync(join(dir, 'other', 'tinkling.py'))).toBe(false);
  });

  it('finds Python 3.9+ and builds the launcher commands', () => {
    expect(findPython(fakeSys({ run: python }))).toEqual({ cmd: 'python3', pre: [] });
    expect(findPython(fakeSys({ platform: 'win32', run: python }))).toEqual({ cmd: 'py', pre: ['-3'] });
    expect(findPython(fakeSys({ run: () => ({ stdout: '3.8\n' }) }))).toBeNull();
    expect(downloadArgs({ port: 8080, server: '/x/llama-server', gpu: '0' })).toEqual([
      'download', '--gpu', '0', '--server', '/x/llama-server', '--vision', 'on',
    ]);
    expect(launchArgs({ port: 5203, modelFile: '/m.gguf', mmproj: '/p.gguf' })).toEqual([
      'launch', '--yes', '--context', '64k', '--listen', 'local', '--port', '5203', '--no-browser',
      '--model', '/m.gguf', '--mmproj', '/p.gguf', '--vision', 'on',
    ]);
  });

  it('starts the pinned launcher in the background, waits until /health answers, and stops it by its pid', async () => {
    const route = llamaServer('t-inkling-2-mini-prime', 65536, true);
    const sys = fakeSys({ run: python, route: (url, init) => (url === pinned.url ? new Response(script) : route(url, init)) });
    const state = await startServer('t-inkling', { port: 5203, gpu: '0' }, dir, sys, 60_000, { launcher: pinned });
    const launcher = join(dir, 'models', 't-inkling', 'tinkling.py');
    expect(sys.starts).toHaveLength(1);
    expect(sys.starts[0]!.cmd).toBe('python3');
    expect(sys.starts[0]!.args).toEqual([launcher, ...launchArgs({ port: 5203, gpu: '0' })]);
    expect(state).toMatchObject({ model: 't-inkling', pid: 4242, url: 'http://127.0.0.1:5203/v1' });
    expect(readServerState(dir)?.pid).toBe(4242);
    expect(await serverInfo(state.url, sys.fetch)).toEqual({ models: ['t-inkling-2-mini-prime'], context: 65536, images: true });
    expect(stopServer(dir, sys)).toMatch(/Stopped T-Inkling 2 Mini Prime v1.1 \(pid 4242\)/);
    expect(sys.stopped).toEqual([4242]);
    expect(readServerState(dir)).toBeNull();
  });

  it('prepares with the launcher: Python needed, its download run, a failure explained', async () => {
    const noPython = fakeSys({ run: () => ({ status: 1 }) });
    await expect(prepare('t-inkling', { port: 8080 }, dir, noPython, { launcher: pinned })).rejects.toThrow(/needs Python 3.9 or later/);
    const fails = fakeSys({
      run: (cmd, args) => python(cmd, args) ?? (args.includes('download') ? { status: 2 } : undefined),
      route: () => new Response(script),
    });
    await expect(prepare('t-inkling', { port: 8080 }, dir, fails, { launcher: pinned })).rejects.toThrow(
      /launcher stopped \(exit 2\)[\s\S]*runner-inkling-v1.1-93375f4[\s\S]*--server/,
    );
    const ok = fakeSys({ run: python, route: () => new Response(script) });
    await prepare('t-inkling', { port: 8080, modelFile: '/m.gguf', mmproj: '/p.gguf', server: '/s' }, dir, ok, { launcher: pinned });
    expect(ok.runs.at(-1)!.args.slice(1)).toEqual(downloadArgs({ port: 8080, modelFile: '/m.gguf', mmproj: '/p.gguf', server: '/s' }));
  });
});

describe('the server', () => {
  it('uses a server of the same model already on the port, refuses another, and reports one that dies', async () => {
    const same = fakeSys({ run: python, route: llamaServer('t-qwen4-35b-a3b', 98304, false, -1) });
    await expect(startServer('t-qwen4', { port: 8070 }, dir, same)).resolves.toMatchObject({ model: 't-qwen4' });
    expect(same.starts).toEqual([]);
    const other = fakeSys({ route: llamaServer('gemma', 8192, false, -1) });
    await expect(startServer('t-qwen4', { port: 8070 }, dir, other)).rejects.toThrow(/Another server answers at .*gemma.*--port/);

    const log = join(dir, 'model-server.log');
    writeFileSync(log, 'loading\nCUDA error: out of memory\n');
    const dies = fakeSys({
      run: (cmd, args) => (cmd === 'nvidia-smi' ? { stdout: '0, RTX 5060 Ti, 16311, 13, 16298\n' } : python(cmd, args)),
      route: (url) => (url.endsWith('/health') ? new Response('', { status: 503 }) : Promise.reject(new Error('refused'))),
      alive: () => false,
    });
    const server = join(dir, 'llama-server');
    writeFileSync(server, '');
    await expect(startServer('t-qwen4', { port: 8070, server, modelDir: dir }, dir, dies)).rejects.toThrow(
      /stopped while starting[\s\S]*out of memory/,
    );
    expect(readServerState(dir)).toBeNull();
  });
});

describe('T-Qwen4', () => {
  it("sizes the server as start.ps1 does: 96K on 12 GB, fewer layers' experts in RAM first", () => {
    expect(gpuMiB(98304, 0)).toBe(11231);
    expect(fitPlan(12227 - 200 - 400)).toEqual({ ctx: 98304, cpuMoe: 0, fits: true });
    // With 600 MiB taken by the desktop, the context steps down rather than an expert moving.
    expect(fitPlan(12227 - 600 - 400)).toEqual({ ctx: 90112, cpuMoe: 0, fits: true });
    // 10 GB free: the context shrinks to 32K before experts move.
    expect(fitPlan(10240 - 400)).toMatchObject({ ctx: 32768, fits: true });
    expect(fitPlan(10240 - 400).cpuMoe).toBeLessThanOrEqual(4);
    // 6 GB: many layers in RAM; nothing fits in 2 GB.
    expect(fitPlan(6144 - 400).cpuMoe).toBeGreaterThan(20);
    expect(fitPlan(2000)).toEqual({ ctx: 32768, cpuMoe: 40, fits: false });
    expect(fitPlan(16000, 65536)).toEqual({ ctx: 65536, cpuMoe: 0, fits: true });
  });

  it('starts llama-server on Linux with the table in RAM, sized to the chosen GPU', async () => {
    const server = join(dir, 'llama-server');
    writeFileSync(server, '');
    const sys = fakeSys({
      run: (cmd) => (cmd === 'nvidia-smi' ? { stdout: '0, RTX 5070, 12227, 600, 11627\n2, RTX 5060 Ti, 16311, 13, 16298\n' } : undefined),
      route: llamaServer('t-qwen4-35b-a3b', 98304, false),
      memory: 16 * 1024 ** 3,
    });
    await startServer('t-qwen4', { port: 5201, server, modelDir: '/models', gpu: '2' }, dir, sys);
    expect(sys.starts).toHaveLength(1);
    const { cmd, args, env } = sys.starts[0]!;
    expect(cmd).toBe(server);
    expect(args).toEqual(linuxServerArgs(TQWEN4.files.map((f) => `/models/${f.name}`), { ctx: 98304, cpuMoe: 0, fits: true }, 5201));
    expect(args.join(' ')).toMatch(/--ple \/models\/T-Qwen4-35B-A3B-00002-of-00002.gguf -ot per_layer_token_embd=CPU .*--jinja/);
    expect(env).toMatchObject({ CUDA_DEVICE_ORDER: 'PCI_BUS_ID', CUDA_VISIBLE_DEVICES: '2' });
    expect(sys.lines.join('\n')).toMatch(/GPU 2 \(RTX 5060 Ti\): context 98304 tokens, experts of 0 of 40 layers/);
    expect(sys.lines.join('\n')).toMatch(/needs 32 GB or more/);
  });

  it('checks model files it is given once, and downloads missing ones from the pinned revision', async () => {
    const a = Buffer.from('part one');
    const b = Buffer.from('part two!');
    const files = [
      { name: 'a.gguf', size: a.length, sha256: sha(a) },
      { name: 'b.gguf', size: b.length, sha256: sha(b), url: 'https://hf.example/b.gguf' },
    ];
    const models = join(dir, 'models');
    mkdirSync(models);
    writeFileSync(join(models, 'a.gguf'), a);
    let fetched = 0;
    const sys = fakeSys({ route: () => (fetched++, new Response(b)) });
    const paths = await ensureModelFiles(models, join(dir, 'state'), sys, files);
    expect(paths).toEqual([join(models, 'a.gguf'), join(models, 'b.gguf')]);
    expect(readFileSync(join(models, 'b.gguf'))).toEqual(b);
    expect(sys.lines.join('\n')).toMatch(/Checking a.gguf \(SHA-256, once/);
    // Second run: nothing checked or downloaded again.
    const again = fakeSys({ route: () => (fetched++, new Response(b)) });
    await ensureModelFiles(models, join(dir, 'state'), again, files);
    expect(again.lines).toEqual([]);
    expect(fetched).toBe(1);
    writeFileSync(join(models, 'a.gguf'), 'other');
    await expect(ensureModelFiles(models, join(dir, 'state'), again, files)).rejects.toThrow(/is 5 bytes, not 8/);
    // The real pins: the Hugging Face revision and both files' sizes.
    expect(TQWEN4.files.map((f) => f.size)).toEqual([10_138_676_000, 21_760_490_400]);
  });

  it('builds the fork on Linux only with its tools, or uses --server', () => {
    const home = join(dir, 'tq');
    expect(() => ensureLinuxServer(home, join(dir, 'nope'), fakeSys())).toThrow(/--server: .* not found/);
    const noTools = fakeSys({ run: (cmd) => (cmd === 'nvcc' || cmd === 'cmake' ? { status: 1 } : undefined) });
    expect(() => ensureLinuxServer(home, undefined, noTools)).toThrow(/missing: cmake, nvcc \(CUDA toolkit\)[\s\S]*--server/);
    const builds = fakeSys({
      run: (cmd, args) => {
        if (cmd === 'cmake' && args[0] === '--build') {
          mkdirSync(join(home, 'llama.cpp', 'build', 'bin'), { recursive: true });
          writeFileSync(join(home, 'llama.cpp', 'build', 'bin', 'llama-server'), '');
        }
        return undefined;
      },
    });
    expect(ensureLinuxServer(home, undefined, builds)).toBe(join(home, 'llama.cpp', 'build', 'bin', 'llama-server'));
    const steps = builds.runs.filter((r) => !r.args.includes('--version')).map((r) => `${r.cmd} ${r.args.join(' ')}`);
    expect(steps).toEqual([
      `git clone --depth 1 --branch ${TQWEN4.forkTag} https://github.com/TernaryNet/llama.cpp ${join(home, 'llama.cpp')}`,
      `cmake -S ${join(home, 'llama.cpp')} -B ${join(home, 'llama.cpp', 'build')} -DCMAKE_BUILD_TYPE=Release -DGGML_CUDA=ON -DLLAMA_CURL=OFF -DCMAKE_CUDA_ARCHITECTURES=native`,
      `cmake --build ${join(home, 'llama.cpp', 'build')} --config Release -j --target llama-server`,
    ]);
    // Built once: used as it is from then on.
    const later = fakeSys();
    expect(ensureLinuxServer(home, undefined, later)).toMatch(/llama-server$/);
    expect(later.runs).toEqual([]);
  });

  it("on Windows fetches the maintainer's scripts by their pins and the server zip, and keeps a clone's own", async () => {
    const start = 'param([int]$Port = 8070)\n';
    const zip = makeZip({ 'llama.cpp/build/bin/llama-server.exe': 'MZ', 'llama.cpp/build/bin/ggml-cuda.dll': 'x' });
    const w = {
      ...TQWEN4.windows,
      scripts: { 'start.ps1': sha(start) },
      runner: { url: 'https://github.example/runner.zip', sha256: sha(zip), size: zip.length },
    };
    const urls: string[] = [];
    const sys = fakeSys({
      platform: 'win32',
      route: (url) => (urls.push(url), new Response(url.endsWith('.zip') ? zip : start)),
    });
    const root = join(dir, 't-qwen4-windows');
    await ensureWindowsRoot(root, sys, w);
    expect(urls[0]).toBe(`https://raw.githubusercontent.com/km6slf/t-qwen4-windows/${TQWEN4.windows.commit}/scripts/start.ps1`);
    expect(readFileSync(join(root, 'scripts', 'start.ps1'), 'utf8')).toBe(start);
    expect(readFileSync(join(root, 'llama.cpp', 'build', 'bin', 'llama-server.exe'), 'utf8')).toBe('MZ');
    // A changed script is refused.
    const bad = fakeSys({ platform: 'win32', route: () => new Response('changed') });
    await expect(ensureWindowsRoot(join(dir, 'other'), bad, w)).rejects.toThrow(/start.ps1 from km6slf\/t-qwen4-windows does not match/);
    expect(windowsStartArgs(root, 8070)).toEqual([
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'start.ps1'), '-Detach', '-Port', '8070', '-ServerPort', '8071',
    ]);
  });
});

describe('OpenCode config for the model', () => {
  const inkling: ModelProvider = {
    providerId: 'tinkling',
    providerName: 'T-Inkling (llama.cpp, local)',
    modelId: 't-inkling-2-mini-prime',
    modelName: 'T-Inkling 2 Mini Prime v1.1',
    baseUrl: 'http://127.0.0.1:8080/v1',
    context: 65536,
    images: true,
    reasoning: true,
  };

  it('writes the provider with the served context, in the layout the config uses', () => {
    expect(providerEntry(inkling, false)).toMatchObject({
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: 'http://127.0.0.1:8080/v1', apiKey: 'none' },
      models: {
        't-inkling-2-mini-prime': {
          capabilities: { tools: true, input: ['text', 'image'], reasoning: { supported: true } },
          limit: { context: 65536, input: 57344, output: 8192 },
        },
      },
    });
    expect(providerEntry({ ...inkling, context: 98304, images: false }, true)).toMatchObject({
      npm: '@ai-sdk/openai-compatible',
      options: { baseURL: 'http://127.0.0.1:8080/v1' },
      models: { 't-inkling-2-mini-prime': { tool_call: true, attachment: false, limit: { context: 98304, output: 12288 } } },
    });
    const older = applyModelConfig({ provider: { mine: {} } }, inkling, false);
    expect(Object.keys(older.config.provider as object)).toEqual(['mine', 'tinkling']);
    expect(older.config.providers).toBeUndefined();
  });

  it('makes it the default, remembers the default before, and undoes only what it added', () => {
    const r = applyModelConfig({ model: 'ollama/gpt-oss:120b-cloud' }, inkling, true);
    expect(r.changes).toEqual([
      'added the "tinkling" provider (http://127.0.0.1:8080/v1, 65536 tokens)',
      'made tinkling/t-inkling-2-mini-prime the default model',
    ]);
    expect(r.previousModel).toBe('ollama/gpt-oss:120b-cloud');
    expect(applyModelConfig(r.config, inkling, true).changes).toEqual([]);
    const moved = applyModelConfig(r.config, { ...inkling, context: 32768 }, true);
    expect(moved.changes).toEqual(['updated the "tinkling" provider (http://127.0.0.1:8080/v1, 32768 tokens)']);
    const undone = removeModelConfig(r.config, { ...inkling, addedProvider: true, previousModel: 'ollama/gpt-oss:120b-cloud' });
    expect(undone.config).toEqual({ model: 'ollama/gpt-oss:120b-cloud', providers: {} });
  });
});

describe('configureModel', () => {
  it('a server you run: its model, context and images go to OpenCode as "local-server"', async () => {
    const sys = fakeSys({
      route: (url) =>
        url.endsWith('/v1/models')
          ? json({ data: [{ id: 'google/gemma-4-12b', context_length: 32768 }] })
          : new Response('', { status: 404 }),
    });
    const r = await configureModel({ url: 'http://127.0.0.1:1234' }, {}, { stateDir: dir, config: {}, previous: undefined, sys });
    expect(r!.record).toMatchObject({
      choice: 'url',
      providerId: 'local-server',
      modelId: 'google/gemma-4-12b',
      baseUrl: 'http://127.0.0.1:1234/v1',
      context: 32768,
      images: false,
      previousModel: null,
      addedProviders: ['local-server'],
    });
    expect(r!.config.model).toBe('local-server/google/gemma-4-12b');
    const several = fakeSys({ route: () => json({ data: [{ id: 'a' }, { id: 'b' }] }) });
    await expect(
      configureModel({ url: 'http://127.0.0.1:1234/v1' }, {}, { stateDir: dir, config: {}, previous: undefined, sys: several }),
    ).rejects.toThrow(/lists a, b: choose one with --model-id/);
    await expect(
      configureModel({ url: 'http://127.0.0.1:9/v1' }, {}, { stateDir: dir, config: {}, previous: undefined, sys: fakeSys() }),
    ).rejects.toThrow(/No OpenAI-compatible server answers/);
  });

  it('T-Qwen4 on Linux: checked files, --server, started on the GPU, and OpenCode set to the context it runs', async () => {
    const models = join(dir, 'models');
    mkdirSync(models);
    // Sparse files of the right sizes, recorded as checked (by path, size and time): no 32 GB to hash.
    const verified: string[] = [];
    for (const f of TQWEN4.files) {
      const path = join(models, f.name);
      writeFileSync(path, '');
      truncateSync(path, f.size);
      verified.push(`${path}|${f.size}|${Math.floor(statSync(path).mtimeMs)}`);
    }
    writeFileSync(join(dir, 'verified.json'), JSON.stringify(verified));
    const server = join(dir, 'llama-server');
    writeFileSync(server, '');
    const sys = fakeSys({
      run: (cmd) => (cmd === 'nvidia-smi' ? { stdout: '2, RTX 5060 Ti, 16311, 13, 16298\n' } : undefined),
      route: llamaServer('t-qwen4-35b-a3b', 98304, false),
    });
    const r = await configureModel('t-qwen4', { 'model-dir': models, server, port: '5201' }, { stateDir: dir, config: { model: 'strata/strata' }, previous: undefined, sys });
    expect(sys.starts[0]!.cmd).toBe(server);
    expect(r!.record).toMatchObject({
      choice: 't-qwen4',
      providerId: 'tqwen4',
      modelId: 't-qwen4-35b-a3b',
      baseUrl: 'http://127.0.0.1:5201/v1',
      context: 98304,
      images: false,
      start: { port: 5201, server, modelDir: models },
      previousModel: 'strata/strata',
      addedProviders: ['tqwen4'],
    });
    expect((r!.config.providers as Record<string, { models: Record<string, { limit: unknown }> }>).tqwen4!.models['t-qwen4-35b-a3b']!.limit).toEqual({
      context: 98304,
      input: 86016,
      output: 12288,
    });
    // --no-start: configured for the context it is expected to run, nothing started.
    const quiet = fakeSys({ run: () => undefined });
    const n = await configureModel('t-qwen4', { 'model-dir': models, server, 'no-start': true, 'keep-default': true }, { stateDir: dir, config: {}, previous: undefined, sys: quiet });
    expect(quiet.starts).toEqual([]);
    expect(n!.record.context).toBe(98304);
    expect(n!.config.model).toBeUndefined();
  });

  it('keeps the user’s own default across a switch, and --keep-default leaves it', async () => {
    const route = llamaServer('t-qwen4-35b-a3b', 98304, false, -1);
    const sys = fakeSys({ route });
    const previous = {
      choice: 't-inkling' as const,
      providerId: 'tinkling',
      providerName: 'T-Inkling',
      modelId: 't-inkling-2-mini-prime',
      baseUrl: 'http://127.0.0.1:8080/v1',
      context: 65536,
      images: true,
      previousModel: 'ollama/gpt-oss:120b-cloud',
      addedProviders: ['tinkling'],
    };
    const config = { model: 'tinkling/t-inkling-2-mini-prime', providers: { tinkling: {} } };
    // T-Qwen4 is "already running" on its port, so nothing is prepared beyond the platform check: use a server
    // address instead of a managed model for this record test.
    const r = await configureModel({ url: 'http://127.0.0.1:8070/v1' }, {}, { stateDir: dir, config, previous, sys });
    expect(r!.record.previousModel).toBe('ollama/gpt-oss:120b-cloud');
    expect(r!.record.addedProviders).toEqual(['tinkling', 'local-server']);
    expect(r!.record.context).toBe(98304);
    const kept = await configureModel({ url: 'http://127.0.0.1:8070/v1' }, { 'keep-default': true }, { stateDir: dir, config, previous, sys });
    expect(kept!.config.model).toBe('tinkling/t-inkling-2-mini-prime');
  });
});

describe('doctor and the local model', () => {
  it('says when the server install set up does not answer, and when OpenCode uses another model', async () => {
    const model = { choice: 't-inkling', providerId: 'tinkling', modelId: 't-inkling-2-mini-prime', baseUrl: 'http://127.0.0.1:8080/v1', start: { port: 8080 } };
    const down = await localModelChecks(model, 'ollama/x', async () => {
      throw new Error('refused');
    });
    expect(down.map((c) => [c.level, c.detail])).toEqual([
      ['warn', 'tinkling/t-inkling-2-mini-prime (set up by install) does not answer at http://127.0.0.1:8080/v1'],
      ['info', "OpenCode's default model is ollama/x; nanobrowser's own agent gets tinkling/t-inkling-2-mini-prime at launch"],
    ]);
    expect(down[0]!.fix).toMatch(/model start/);
    const up = await localModelChecks(model, 'tinkling/t-inkling-2-mini-prime', async () => ({ ok: true, status: 200, json: async () => ({}) }));
    expect(up).toEqual([{ name: 'Local model', level: 'ok', detail: 'tinkling/t-inkling-2-mini-prime answers at http://127.0.0.1:8080/v1' }]);
  });

  it("checks T-Qwen4's sampling and context like T-Inkling's", async () => {
    const fake = async (url: string, init?: { method?: string }) => {
      const body = url.endsWith('/models')
        ? { data: [{ id: 't-qwen4-35b-a3b', owned_by: 'llamacpp' }] }
        : url.endsWith('/props')
          ? { default_generation_settings: { n_ctx: 16384, params: { temperature: 0.8, top_p: 0.95, top_k: 40, min_p: 0.05 } }, modalities: { vision: false } }
          : init?.method === 'POST'
            ? {}
            : {};
      return { ok: true, status: 200, json: async () => body };
    };
    const checks = await modelChecks({ providerId: 'tqwen4', modelId: 't-qwen4-35b-a3b', baseUrl: 'http://127.0.0.1:8070/v1', declaredContext: 16384 }, fake);
    const by = (name: string) => checks.filter((c) => c.name === name);
    expect(by('Context window').some((c) => c.level === 'warn' && /16384 tokens per slot/.test(c.detail))).toBe(true);
    expect(by('Sampling')[0]).toMatchObject({ level: 'info', fix: 'Start it with --temp 1.0 --top-p 0.95 --top-k 20 --min-p 0, as its run scripts do.' });
    expect(by('Sampling')[0]!.detail).toMatch(/T-Qwen4's tested settings \(temperature 0.8, top_k 40, min_p 0.05\)/);
  });
});
