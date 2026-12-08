import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { startDaemon, type Daemon, type DaemonOptions } from '../src/daemon/server.js';
import { statePaths, type StatePaths } from '../src/paths.js';
import { readClientToken, writePairing } from '../src/state.js';

export const EXT_ID = 'abc';
export const TOOLS = [
  { name: 'navigate', description: 'Open a URL.', inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }, readOnly: true },
  { name: 'snapshot', description: 'Snapshot of the page.', inputSchema: { type: 'object', properties: {} }, readOnly: true },
];

export interface Ctx {
  dir: string;
  paths: StatePaths;
  token: string;
  daemon: Daemon;
  cleanup(): Promise<void>;
}

export async function setup(
  opts: Partial<DaemonOptions> & { pair?: boolean; extensionId?: string } = {},
): Promise<Ctx> {
  const dir = mkdtempSync(join(tmpdir(), 'lba-test-'));
  const paths = statePaths(dir);
  const token = randomBytes(32).toString('base64url');
  if (opts.pair !== false) writePairing(paths, { token, ...(opts.extensionId ? { extensionId: opts.extensionId } : {}) });
  const { pair: _p, extensionId: _e, ...daemonOpts } = opts;
  const daemon = await startDaemon({ port: 0, stateDir: dir, ...daemonOpts });
  return {
    dir,
    paths,
    token,
    daemon,
    async cleanup() {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A ws peer that queues incoming JSON messages. */
export class Peer {
  readonly msgs: any[] = [];
  private waiters: Array<{ pred: (m: any) => boolean; resolve: (m: any) => void }> = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly opened: Promise<void>;
  rejected: Promise<number>;

  constructor(readonly ws: WebSocket) {
    this.closed = new Promise((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() })));
    this.opened = new Promise((r) => ws.on('open', () => r()));
    this.rejected = new Promise((r) => ws.on('unexpected-response', (_q, res) => r(res.statusCode ?? 0)));
    ws.on('error', () => {});
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      const i = this.waiters.findIndex((w) => w.pred(m));
      if (i >= 0) this.waiters.splice(i, 1)[0]!.resolve(m);
      else this.msgs.push(m);
    });
  }

  next(type: string, timeoutMs = 3000): Promise<any> {
    const pred = (m: any) => m.type === type;
    const i = this.msgs.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.msgs.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeoutMs);
      this.waiters.push({ pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
    });
  }

  has(type: string): boolean {
    return this.msgs.some((m) => m.type === type);
  }

  send(m: unknown): void {
    this.ws.send(JSON.stringify(m));
  }

  close(): void {
    this.ws.close();
  }
}

export function extension(ctx: Ctx, origin: string | null = `chrome-extension://${EXT_ID}`): Peer {
  const headers: Record<string, string> = {};
  if (origin !== null) headers.Origin = origin;
  return new Peer(new WebSocket(`ws://127.0.0.1:${ctx.daemon.port}/bridge`, { headers }));
}

export async function connectedExtension(ctx: Ctx, opts: { tools?: unknown[]; origin?: string } = {}): Promise<Peer> {
  const ext = extension(ctx, opts.origin);
  await ext.opened;
  ext.send({ type: 'hello', protocol: 1, token: ctx.token, extensionVersion: '0.3.0', browser: 'chrome', tools: opts.tools ?? TOOLS });
  await ext.next('welcome');
  return ext;
}

export function client(ctx: Ctx, opts: { token?: string | null; origin?: string } = {}): Peer {
  const headers: Record<string, string> = {};
  const token = opts.token === undefined ? readClientToken(ctx.paths) : opts.token;
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  if (opts.origin) headers.Origin = opts.origin;
  return new Peer(new WebSocket(`ws://127.0.0.1:${ctx.daemon.port}/client`, { headers }));
}

/** Make the fake extension answer session.open automatically. */
export function autoSessions(ext: Peer): void {
  ext.ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'session.open') ext.send({ type: 'session.opened', session: m.session });
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
