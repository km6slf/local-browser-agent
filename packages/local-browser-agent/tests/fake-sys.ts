import type { RunResult, Sys } from '../src/models/sys.js';

/** Answers by path: a function of the URL, or a fixed body. */
export type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export interface FakeSys extends Sys {
  runs: { cmd: string; args: string[]; env?: NodeJS.ProcessEnv }[];
  starts: { cmd: string; args: string[]; env?: NodeJS.ProcessEnv; log: string }[];
  stopped: number[];
  lines: string[];
}

export function fakeSys(opts: {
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

export const python = (cmd: string, args: string[]) =>
  (cmd === 'python3' || cmd === 'py') && args.includes('-c') ? { stdout: '3.12\n' } : undefined;

/** A llama-server that answers once it has "loaded": /health 503 for the first `after` polls. */
export function llamaServer(model: string, ctx: number, vision: boolean, after = 2): Route {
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

