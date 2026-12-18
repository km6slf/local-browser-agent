import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import type { StatePaths } from '../paths.js';
import { readClientToken } from '../state.js';
import type { Logger } from '../log.js';
import { MAX_FRAME_BYTES, parseJson, type ClientResult, type ToolSpec, type TranscriptEntry } from '../protocol.js';

export interface ToolsReply {
  connected: boolean;
  paired: boolean;
  tools: ToolSpec[];
}

export interface DaemonClientOptions {
  host: string;
  port: number;
  paths: StatePaths;
  logger: Logger;
  /** Start `local-browser-agent daemon` (detached) when the daemon cannot be reached. */
  autoSpawn: boolean;
  /** How long to keep retrying after spawning (contract: 5 s). */
  spawnWaitMs?: number;
  /** Background reconnect interval once a connection was lost. 0 disables. */
  reconnectMs?: number;
  /** Upper bound for one call as seen from here (daemon enforces the real deadline). */
  callTimeoutMs?: number;
  onToolsChanged?: () => void;
  /** A thread's conversation in the side panel was opened again and starts empty: send it the whole transcript. */
  onThreadReopened?: (thread: string) => void;
  /** The user typed a message for a thread in the side panel; resolves with whether the terminal took it. */
  onPrompt?: (thread: string, text: string) => Promise<{ ok: boolean; message?: string }>;
  /** The user pressed Stop in a thread's conversation in the side panel: end the terminal agent's turn. */
  onInterrupt?: (thread: string) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The MCP adapter's connection to the daemon's `/client` path. */
export class DaemonClient {
  private ws: WebSocket | null = null;
  private connecting: Promise<boolean> | null = null;
  private toolsWaiters: Array<(r: ToolsReply | null) => void> = [];
  private calls = new Map<string, (r: ClientResult) => void>();
  private seq = 0;
  private lastSpawn = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private closed = false;
  /** Threads this connection carries the conversation of (`link`); said again after each reconnect. */
  private links = new Set<string>();

  constructor(private readonly opts: DaemonClientOptions) {}

  get url(): string {
    const h = this.opts.host.includes(':') ? `[${this.opts.host}]` : this.opts.host;
    return `ws://${h}:${this.opts.port}/client`;
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private connectOnce(): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const token = readClientToken(this.opts.paths);
      if (!token) return reject(new Error('no client token yet'));
      // No Origin header: the daemon refuses /client connections that carry one.
      const ws = new WebSocket(this.url, { headers: { Authorization: `Bearer ${token}` }, maxPayload: MAX_FRAME_BYTES });
      const fail = (e: Error) => {
        ws.removeAllListeners();
        ws.on('error', () => {});
        ws.terminate();
        reject(e);
      };
      ws.once('open', () => {
        ws.removeAllListeners();
        resolve(ws);
      });
      ws.once('error', fail);
      ws.once('unexpected-response', (_req, res) => fail(new Error(`daemon refused: HTTP ${res.statusCode}`)));
    });
  }

  private attach(ws: WebSocket): void {
    this.ws = ws;
    for (const thread of this.links) ws.send(JSON.stringify({ type: 'link', thread }));
    ws.on('message', (data) => this.onMessage(parseJson(data)));
    ws.on('error', (e) => this.opts.logger.log('warn', 'daemon socket error', { error: e.message }));
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.opts.logger.log('info', 'lost the daemon connection');
      for (const w of this.toolsWaiters.splice(0)) w(null);
      for (const [id, done] of this.calls) {
        this.calls.delete(id);
        done({ type: 'result', id, ok: false, error: { code: 'NOT_CONNECTED', message: 'daemon connection lost' } });
      }
      this.opts.onToolsChanged?.();
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    const ms = this.opts.reconnectMs ?? 3000;
    if (this.closed || ms <= 0 || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.closed || this.isConnected) return;
      try {
        this.attach(await this.connectOnce());
        this.opts.logger.log('info', 'reconnected to the daemon');
        this.opts.onToolsChanged?.();
      } catch {
        this.scheduleReconnect();
      }
    }, ms);
    this.reconnectTimer.unref();
  }

  private onMessage(msg: unknown): void {
    if (!msg || typeof msg !== 'object') return;
    const m = msg as Record<string, unknown>;
    if (m.type === 'tools') {
      const w = this.toolsWaiters.shift();
      w?.({
        connected: m.connected === true,
        paired: m.paired !== false,
        tools: Array.isArray(m.tools) ? (m.tools as ToolSpec[]) : [],
      });
    } else if (m.type === 'result' && typeof m.id === 'string') {
      const done = this.calls.get(m.id);
      if (done) {
        this.calls.delete(m.id);
        done(m as unknown as ClientResult);
      }
    } else if (m.type === 'tools-changed') {
      this.opts.onToolsChanged?.();
    } else if (m.type === 'thread.reopened' && typeof m.thread === 'string') {
      this.opts.onThreadReopened?.(m.thread);
    } else if (m.type === 'prompt' && typeof m.id === 'string' && typeof m.thread === 'string') {
      this.onPrompt(m.id, m.thread, m.text);
    } else if (m.type === 'thread.interrupt' && typeof m.thread === 'string') {
      this.opts.onInterrupt?.(m.thread);
    }
  }

  private onPrompt(id: string, thread: string, text: unknown): void {
    const ws = this.ws;
    const answer = (ok: boolean, message?: string) =>
      ws?.send(JSON.stringify({ type: 'prompt.result', id, ok, ...(message ? { message: message.slice(0, 500) } : {}) }));
    if (typeof text !== 'string' || !this.opts.onPrompt) return answer(false, 'This client takes no messages.');
    this.opts.onPrompt(thread, text).then(
      (r) => answer(r.ok, r.message),
      (e: unknown) => answer(false, (e as Error).message),
    );
  }

  /**
   * Carry the conversation of a thread whose calls another connection makes (with the same thread key): its prompts
   * and Stop come here, and `transcript` and `activity` from here go to it.
   */
  link(thread: string): void {
    this.links.add(thread);
    if (this.isConnected) this.ws?.send(JSON.stringify({ type: 'link', thread }));
  }

  unlink(thread: string): void {
    if (!this.links.delete(thread)) return;
    if (this.isConnected) this.ws?.send(JSON.stringify({ type: 'unlink', thread }));
  }

  /** A thread's new messages, for its conversation in the side panel. Dropped while the daemon is unreachable. */
  transcript(thread: string, entries: TranscriptEntry[]): void {
    if (this.isConnected) this.ws?.send(JSON.stringify({ type: 'transcript', thread, entries }));
  }

  /** A thread's terminal started or finished a turn. Dropped while the daemon is unreachable. */
  activity(thread: string, busy: boolean): void {
    if (this.isConnected) this.ws?.send(JSON.stringify({ type: 'activity', thread, busy }));
  }

  private spawnDaemon(): void {
    // dist/mcp/daemon-client.js -> dist/cli.js. Started with this Node binary so it does not depend on PATH.
    const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
    if (!existsSync(cli)) {
      this.opts.logger.log('warn', 'cannot start the daemon: cli.js not found', { cli });
      return;
    }
    const args = [cli, 'daemon', '--port', String(this.opts.port)];
    this.opts.logger.log('info', 'starting the daemon', { args });
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: process.env,
    });
    child.on('error', (e) => this.opts.logger.log('warn', 'daemon spawn failed', { error: e.message }));
    child.unref();
  }

  /** Connect if needed; start the daemon (at most every 30 s) and retry for up to `spawnWaitMs`. */
  ensureConnected(): Promise<boolean> {
    if (this.isConnected) return Promise.resolve(true);
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      try {
        this.attach(await this.connectOnce());
        return true;
      } catch {
        /* fall through */
      }
      if (!this.opts.autoSpawn || Date.now() - this.lastSpawn < 30000) return false;
      this.lastSpawn = Date.now();
      this.spawnDaemon();
      const until = Date.now() + (this.opts.spawnWaitMs ?? 5000);
      while (Date.now() < until && !this.closed) {
        await sleep(200);
        try {
          this.attach(await this.connectOnce());
          return true;
        } catch {
          /* retry */
        }
      }
      return false;
    })().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  /** The extension's tools, or null if the daemon cannot be reached. */
  async tools(): Promise<ToolsReply | null> {
    if (!(await this.ensureConnected()) || !this.ws) return null;
    const ws = this.ws;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const i = this.toolsWaiters.indexOf(waiter);
        if (i >= 0) this.toolsWaiters.splice(i, 1);
        resolve(null);
      }, 5000);
      const waiter = (r: ToolsReply | null) => {
        clearTimeout(timer);
        resolve(r);
      };
      this.toolsWaiters.push(waiter);
      ws.send(JSON.stringify({ type: 'tools' }));
    });
  }

  async call(tool: string, args: Record<string, unknown>, client?: string, thread?: string): Promise<ClientResult> {
    const id = String(++this.seq);
    if (!(await this.ensureConnected()) || !this.ws) {
      return { type: 'result', id, ok: false, error: { code: 'NOT_CONNECTED', message: 'daemon not reachable' } };
    }
    const ws = this.ws;
    const limit = this.opts.callTimeoutMs ?? 16 * 60 * 1000;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        resolve({
          type: 'result',
          id,
          ok: false,
          error: { code: 'TIMEOUT', message: `The browser did not answer within ${Math.round(limit / 1000)} s.` },
        });
      }, limit);
      this.calls.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      ws.send(JSON.stringify({ type: 'call', id, tool, args, ...(client ? { client } : {}), ...(thread ? { thread } : {}) }));
    });
  }

  close(): void {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }
}
