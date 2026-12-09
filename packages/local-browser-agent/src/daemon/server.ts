import { createServer, type IncomingMessage } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import { DEFAULT_HOST, DEFAULT_PORT, statePaths, stateDir as defaultStateDir, type StatePaths } from '../paths.js';
import { ensureClientToken, ensureStateDir, readPairing, safeEqual, writePairing } from '../state.js';
import { fileLogger, maskArgs, type Logger } from '../log.js';
import {
  CLOSE,
  ClientFrameSchema,
  ExtensionFrameSchema,
  FORBIDDEN_TOOLS,
  HelloSchema,
  MAX_FRAME_BYTES,
  PROTOCOL,
  ToolSpecSchema,
  parseJson,
  type ClientResult,
  type ToolSpec,
} from '../protocol.js';

export interface DaemonOptions {
  port?: number;
  host?: string;
  stateDir?: string;
  helloTimeoutMs?: number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  /** Deadline for each call (contract: 30000). */
  defaultDeadlineMs?: number;
  /** Total budget for a call once the extension reports `awaiting_user` (15 min). */
  maxAwaitingUserMs?: number;
  sessionOpenTimeoutMs?: number;
  logger?: Logger;
  writePidFile?: boolean;
}

export interface Daemon {
  port: number;
  host: string;
  paths: StatePaths;
  close(): Promise<void>;
}

interface Bridge {
  ws: WebSocket;
  extensionId: string;
  browser?: string;
  version?: string;
  tools: ToolSpec[];
  connectedAt: number;
  lastPongAt: number;
  pingTimer?: NodeJS.Timeout;
}

interface ClientConn {
  ws: WebSocket;
  sessionId: string;
  clientName: string;
  sessionOpenOn: Bridge | null;
  opening: { bridge: Bridge; promise: Promise<void> } | null;
  calls: Map<string, PendingCall>;
  closed: boolean;
}

interface PendingCall {
  extId: string;
  clientId: string;
  client: ClientConn;
  bridge: Bridge;
  tool: string;
  startedAt: number;
  deadlineMs: number;
  awaitingUser: boolean;
  timer?: NodeJS.Timeout;
}

const ORIGIN_RE = /^chrome-extension:\/\/([a-z0-9]{1,64})$/;

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } finally {
    socket.destroy();
  }
}

function send(ws: WebSocket, msg: unknown): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

export function isLoopback(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

export async function startDaemon(opts: DaemonOptions = {}): Promise<Daemon> {
  const paths = statePaths(opts.stateDir ?? defaultStateDir());
  ensureStateDir(paths);
  const clientToken = ensureClientToken(paths);
  const log = opts.logger ?? fileLogger(paths.log);
  const host = opts.host ?? DEFAULT_HOST;
  const helloTimeoutMs = opts.helloTimeoutMs ?? 5000;
  const pingIntervalMs = opts.pingIntervalMs ?? 20000;
  const pongTimeoutMs = opts.pongTimeoutMs ?? 60000;
  const defaultDeadlineMs = opts.defaultDeadlineMs ?? 30000;
  const maxAwaitingUserMs = opts.maxAwaitingUserMs ?? 15 * 60 * 1000;
  const sessionOpenTimeoutMs = opts.sessionOpenTimeoutMs ?? 10000;

  let bridge: Bridge | null = null;
  const clients = new Set<ClientConn>();
  const pending = new Map<string, PendingCall>();
  const sessionWaiters = new Map<string, { resolve: () => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  let callSeq = 0;

  const http = createServer((_req, res) => {
    res.writeHead(426, { 'Content-Type': 'text/plain' });
    res.end('WebSocket only\n');
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path === '/bridge') {
      wss.handleUpgrade(req, socket, head, (ws) => onBridge(ws, req));
    } else if (path === '/client') {
      // Browsers always send Origin; refusing any Origin keeps web pages out.
      if (req.headers.origin !== undefined) {
        log.log('warn', 'client refused: Origin header present', { origin: String(req.headers.origin) });
        return rejectUpgrade(socket, 403, 'Forbidden');
      }
      const auth = req.headers.authorization ?? '';
      const m = /^Bearer (.+)$/.exec(auth);
      if (!m || !safeEqual(m[1]!.trim(), clientToken)) {
        log.log('warn', 'client refused: bad client token');
        return rejectUpgrade(socket, 401, 'Unauthorized');
      }
      wss.handleUpgrade(req, socket, head, (ws) => onClient(ws));
    } else {
      rejectUpgrade(socket, 404, 'Not Found');
    }
  });

  // ---------------------------------------------------------------- extension side (/bridge)

  function onBridge(ws: WebSocket, req: IncomingMessage): void {
    const origin = String(req.headers.origin ?? '');
    const m = ORIGIN_RE.exec(origin);
    const pinned = readPairing(paths)?.extensionId;
    if (!m || (pinned && pinned !== m[1])) {
      log.log('warn', 'bridge refused: origin', { origin });
      ws.close(CLOSE.ORIGIN, 'origin not allowed');
      return;
    }
    const extensionId = m[1]!;
    let hello = false;
    const helloTimer = setTimeout(() => {
      log.log('warn', 'bridge refused: no hello in time', { extensionId });
      ws.close(CLOSE.HELLO_TIMEOUT, 'hello timeout');
    }, helloTimeoutMs);

    ws.on('error', (err) => log.log('warn', 'bridge socket error', { error: err.message }));
    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (b) {
        if (b.pingTimer) clearInterval(b.pingTimer);
        detachBridge(b, 'closed');
      }
    });

    let b: Bridge | null = null;
    ws.on('message', (data) => {
      const frame = parseJson(data);
      if (!hello) {
        hello = true;
        clearTimeout(helloTimer);
        b = onHello(ws, extensionId, frame);
        return;
      }
      if (b) onBridgeFrame(b, frame);
    });
  }

  function onHello(ws: WebSocket, extensionId: string, frame: unknown): Bridge | null {
    const parsed = HelloSchema.safeParse(frame);
    if (!parsed.success) {
      log.log('warn', 'bridge refused: first frame is not a hello', { extensionId });
      ws.close(CLOSE.TOKEN, 'expected hello');
      return null;
    }
    const h = parsed.data;
    const pairing = readPairing(paths);
    if (!pairing) {
      log.log('warn', 'bridge refused: daemon is not paired (run local-browser-agent pair <token>)', { extensionId });
      ws.close(CLOSE.TOKEN, 'not paired');
      return null;
    }
    if (!safeEqual(h.token, pairing.token)) {
      log.log('warn', 'bridge refused: bad pairing token', { extensionId });
      ws.close(CLOSE.TOKEN, 'bad token');
      return null;
    }
    if (h.protocol !== PROTOCOL) {
      log.log('warn', 'bridge refused: protocol mismatch', { extensionId, protocol: h.protocol });
      ws.close(CLOSE.PROTOCOL, `protocol ${PROTOCOL} required`);
      return null;
    }
    if (pairing.extensionId && pairing.extensionId !== extensionId) {
      ws.close(CLOSE.ORIGIN, 'origin not allowed');
      return null;
    }
    if (!pairing.extensionId) {
      writePairing(paths, {
        ...pairing,
        extensionId,
        ...(h.browser ? { browser: h.browser } : {}),
        pairedAt: new Date().toISOString(),
      });
      log.log('info', 'pinned extension ID', { extensionId });
    }

    const tools: ToolSpec[] = [];
    for (const t of h.tools) {
      const r = ToolSpecSchema.safeParse(t);
      if (!r.success) {
        log.log('warn', 'ignored malformed tool from extension');
        continue;
      }
      if (FORBIDDEN_TOOLS.has(r.data.name)) {
        log.log('warn', 'ignored forbidden tool from extension', { tool: r.data.name });
        continue;
      }
      tools.push(r.data);
    }

    if (bridge) {
      const old = bridge;
      detachBridge(old, 'replaced');
      old.ws.close(CLOSE.REPLACED, 'replaced by a new connection');
    }
    const now = Date.now();
    const b: Bridge = {
      ws,
      extensionId,
      ...(h.browser ? { browser: h.browser } : {}),
      ...(h.extensionVersion ? { version: h.extensionVersion } : {}),
      tools,
      connectedAt: now,
      lastPongAt: now,
    };
    b.pingTimer = setInterval(() => {
      if (Date.now() - b.lastPongAt > pongTimeoutMs) {
        log.log('warn', 'bridge dropped: no pong', { extensionId });
        if (b.pingTimer) clearInterval(b.pingTimer);
        ws.terminate();
        return;
      }
      send(ws, { type: 'ping' });
    }, pingIntervalMs);
    bridge = b;
    send(ws, { type: 'welcome', protocol: PROTOCOL });
    log.log('info', 'extension connected', {
      extensionId,
      browser: h.browser,
      version: h.extensionVersion,
      tools: tools.map((t) => t.name),
    });
    broadcast({ type: 'tools-changed' });
    return b;
  }

  function onBridgeFrame(b: Bridge, raw: unknown): void {
    const parsed = ExtensionFrameSchema.safeParse(raw);
    if (!parsed.success) {
      log.log('warn', 'ignored malformed frame from extension');
      return;
    }
    const f = parsed.data;
    switch (f.type) {
      case 'ping':
        send(b.ws, { type: 'pong' });
        return;
      case 'pong':
        b.lastPongAt = Date.now();
        return;
      case 'session.opened': {
        const w = sessionWaiters.get(f.session);
        if (w) {
          clearTimeout(w.timer);
          sessionWaiters.delete(f.session);
          w.resolve();
        }
        return;
      }
      case 'progress': {
        const pc = pending.get(f.id);
        if (!pc || pc.bridge !== b) return;
        if (f.state === 'awaiting_user' && !pc.awaitingUser) {
          pc.awaitingUser = true;
          pc.deadlineMs = maxAwaitingUserMs;
          armDeadline(pc);
          log.log('info', 'call awaiting user', { id: pc.extId, tool: pc.tool, card: f.card });
        }
        return;
      }
      case 'result': {
        const pc = pending.get(f.id);
        if (!pc || pc.bridge !== b) return;
        const r: ClientResult = { type: 'result', id: pc.clientId, ok: f.ok };
        if (f.content) r.content = f.content;
        if (f.receipt) r.receipt = f.receipt;
        if (!f.ok) r.error = f.error ?? { code: 'UNKNOWN', message: 'The browser reported an error.' };
        finish(pc, r);
        return;
      }
    }
  }

  function detachBridge(b: Bridge, reason: string): void {
    if (b.pingTimer) clearInterval(b.pingTimer);
    if (bridge !== b) return;
    bridge = null;
    log.log('info', 'extension disconnected', { extensionId: b.extensionId, reason });
    for (const pc of [...pending.values()]) {
      if (pc.bridge === b) {
        finish(pc, {
          type: 'result',
          id: pc.clientId,
          ok: false,
          error: { code: 'NOT_CONNECTED', message: 'The browser disconnected during the call.' },
        });
      }
    }
    for (const c of clients) {
      if (c.sessionOpenOn === b) c.sessionOpenOn = null;
      if (c.opening?.bridge === b) c.opening = null;
    }
    for (const [id, w] of sessionWaiters) {
      clearTimeout(w.timer);
      sessionWaiters.delete(id);
      w.reject(new Error('browser disconnected'));
    }
    broadcast({ type: 'tools-changed' });
  }

  // ---------------------------------------------------------------- client side (/client)

  function broadcast(msg: unknown): void {
    for (const c of clients) send(c.ws, msg);
  }

  function onClient(ws: WebSocket): void {
    const c: ClientConn = {
      ws,
      sessionId: randomUUID(),
      clientName: 'mcp',
      sessionOpenOn: null,
      opening: null,
      calls: new Map(),
      closed: false,
    };
    clients.add(c);
    log.log('info', 'client connected', { session: c.sessionId });
    ws.on('error', (err) => log.log('warn', 'client socket error', { error: err.message }));
    ws.on('close', () => onClientClose(c));
    ws.on('message', (data) => {
      const parsed = ClientFrameSchema.safeParse(parseJson(data));
      if (!parsed.success) {
        send(ws, { type: 'error', message: 'malformed frame' });
        return;
      }
      const f = parsed.data;
      if (f.type === 'ping') return send(ws, { type: 'pong' });
      if (f.type === 'tools') {
        return send(ws, {
          type: 'tools',
          connected: bridge !== null,
          paired: readPairing(paths) !== null,
          tools: bridge ? bridge.tools : [],
        });
      }
      if (f.client && c.clientName === 'mcp') c.clientName = f.client;
      void handleCall(c, f.id, f.tool, f.args);
    });
  }

  function onClientClose(c: ClientConn): void {
    c.closed = true;
    clients.delete(c);
    for (const pc of [...c.calls.values()]) {
      if (pc.timer) clearTimeout(pc.timer);
      pending.delete(pc.extId);
      c.calls.delete(pc.clientId);
      send(pc.bridge.ws, { type: 'cancel', id: pc.extId });
      log.log('info', 'call cancelled: client went away', { id: pc.extId, tool: pc.tool });
    }
    if (bridge && (c.sessionOpenOn === bridge || c.opening?.bridge === bridge)) {
      send(bridge.ws, { type: 'session.close', session: c.sessionId });
    }
    log.log('info', 'client disconnected', { session: c.sessionId });
  }

  function reply(c: ClientConn, id: string, code: string, message: string): void {
    send(c.ws, { type: 'result', id, ok: false, error: { code, message } } satisfies ClientResult);
  }

  function ensureSession(c: ClientConn, b: Bridge): Promise<void> {
    if (c.sessionOpenOn === b) return Promise.resolve();
    if (c.opening?.bridge === b) return c.opening.promise;
    const promise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        sessionWaiters.delete(c.sessionId);
        reject(new Error('session.open timed out'));
      }, sessionOpenTimeoutMs);
      sessionWaiters.set(c.sessionId, { resolve, reject, timer });
      send(b.ws, { type: 'session.open', session: c.sessionId, client: c.clientName });
    }).then(
      () => {
        c.sessionOpenOn = b;
        c.opening = null;
      },
      (e: unknown) => {
        c.opening = null;
        throw e;
      },
    );
    c.opening = { bridge: b, promise };
    return promise;
  }

  async function handleCall(c: ClientConn, clientId: string, tool: string, args: Record<string, unknown>) {
    if (c.calls.has(clientId)) return reply(c, clientId, 'DUPLICATE_ID', 'A call with this id is still running.');
    if (FORBIDDEN_TOOLS.has(tool)) return reply(c, clientId, 'UNKNOWN_TOOL', `Unknown tool: ${tool}`);
    const b = bridge;
    if (!b) {
      const paired = readPairing(paths) !== null;
      return reply(
        c,
        clientId,
        paired ? 'NOT_CONNECTED' : 'NOT_PAIRED',
        paired ? 'No browser is connected.' : 'nanobrowser is not paired.',
      );
    }
    try {
      await ensureSession(c, b);
    } catch (e) {
      if (c.closed) return;
      if (bridge !== b) return reply(c, clientId, 'NOT_CONNECTED', 'The browser disconnected.');
      return reply(c, clientId, 'SESSION_FAILED', `The browser did not open a session: ${(e as Error).message}`);
    }
    if (c.closed) return;
    if (bridge !== b) return reply(c, clientId, 'NOT_CONNECTED', 'The browser disconnected.');
    if (c.calls.has(clientId)) return reply(c, clientId, 'DUPLICATE_ID', 'A call with this id is still running.');

    const deadlineMs = callDeadline(args, defaultDeadlineMs);
    const pc: PendingCall = {
      extId: String(++callSeq),
      clientId,
      client: c,
      bridge: b,
      tool,
      startedAt: Date.now(),
      deadlineMs,
      awaitingUser: false,
    };
    pending.set(pc.extId, pc);
    c.calls.set(clientId, pc);
    log.log('info', 'call', { id: pc.extId, session: c.sessionId, tool, args: maskArgs(tool, args) });
    send(b.ws, {
      type: 'call',
      id: pc.extId,
      session: c.sessionId,
      tool,
      args,
      deadlineMs,
    });
    armDeadline(pc);
  }

  function armDeadline(pc: PendingCall): void {
    if (pc.timer) clearTimeout(pc.timer);
    const remaining = Math.max(0, pc.startedAt + pc.deadlineMs - Date.now());
    pc.timer = setTimeout(() => {
      send(pc.bridge.ws, { type: 'cancel', id: pc.extId });
      finish(pc, {
        type: 'result',
        id: pc.clientId,
        ok: false,
        error: pc.awaitingUser
          ? {
              code: 'APPROVAL_TIMEOUT',
              message: `The user did not approve this action within ${Math.round(pc.deadlineMs / 60000)} min.`,
            }
          : {
              code: 'TIMEOUT',
              message: `The browser did not answer within ${Math.round(pc.deadlineMs / 1000)} s.`,
            },
      });
    }, remaining);
  }

  function finish(pc: PendingCall, r: ClientResult): void {
    if (pc.timer) clearTimeout(pc.timer);
    if (pending.get(pc.extId) !== pc) return;
    pending.delete(pc.extId);
    pc.client.calls.delete(pc.clientId);
    send(pc.client.ws, r);
    const user = r.receipt && typeof r.receipt.user === 'string' ? r.receipt.user : undefined;
    log.log('info', 'call done', {
      id: pc.extId,
      tool: pc.tool,
      ok: r.ok,
      ...(r.error ? { errorCode: r.error.code } : {}),
      ...(user ? { user } : {}),
      ms: Date.now() - pc.startedAt,
    });
  }

  // ---------------------------------------------------------------- listen

  await new Promise<void>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        reject(new Error(`Port ${opts.port ?? DEFAULT_PORT} on ${host} is already in use (is a daemon already running?)`));
      } else reject(err);
    };
    http.once('error', onError);
    http.listen(opts.port ?? DEFAULT_PORT, host, () => {
      http.off('error', onError);
      resolve();
    });
  });
  const addr = http.address();
  const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? DEFAULT_PORT);
  if (!isLoopback(host)) {
    log.log('warn', `listening on ${host}, not only on this machine; tokens are still required`, { host });
  }
  log.log('info', 'daemon listening', { host, port, pid: process.pid });
  if (opts.writePidFile) writeFileSync(paths.pid, `${process.pid}\n${port}\n`, { mode: 0o600 });

  return {
    port,
    host,
    paths,
    async close() {
      for (const pc of pending.values()) if (pc.timer) clearTimeout(pc.timer);
      pending.clear();
      for (const w of sessionWaiters.values()) clearTimeout(w.timer);
      sessionWaiters.clear();
      if (bridge?.pingTimer) clearInterval(bridge.pingTimer);
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => http.close(() => r()));
      if (opts.writePidFile) {
        try {
          if (readFileSync(paths.pid, 'utf8').split('\n')[0] === String(process.pid)) rmSync(paths.pid);
        } catch {
          /* already gone */
        }
      }
      log.log('info', 'daemon stopped');
    },
  };
}

/** The layer's longest own wait (`timeoutMs`, 1–120000) plus room for its error to arrive before ours. */
const LAYER_MAX_TIMEOUT_MS = 120_000;
const LAYER_ERROR_ROOM_MS = 5_000;

/** A call's deadline: the default, or the wait the tool's `timeoutMs` asks for plus room for the layer's own error. */
export function callDeadline(args: Record<string, unknown>, defaultMs: number): number {
  const t = args.timeoutMs;
  if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0) return defaultMs;
  return Math.max(defaultMs, Math.min(t, LAYER_MAX_TIMEOUT_MS) + LAYER_ERROR_ROOM_MS);
}
