import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '../log.js';
import { MAX_TRANSCRIPT_CHARS, type TranscriptEntry } from '../protocol.js';

/**
 * The link between a terminal agent's sessions and their conversations in the side panel (OpenCode 2.5+). OpenCode
 * names the session of each tool call (`_meta["ai.opencode/sessionID"]`); for each such session this reads the
 * messages from OpenCode's server and sends the user's words and the agent's replies to the side panel, and it hands
 * what the user types in the side panel to the session as the user's message.
 *
 * Only the user's own messages and the agent's text go across. Tool calls already show in the side panel as steps,
 * and tool results (page content) are never sent.
 */

/** The `_meta` key OpenCode puts the calling session in. */
export const OPENCODE_SESSION_META = 'ai.opencode/sessionID';

export interface OpenCodeServer {
  url: string;
  password: string;
}

/** Only servers on this machine: the password must not leave it. */
export function isLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Where OpenCode's server is: `LBA_OPENCODE_URL` with `LBA_OPENCODE_PASSWORD` (or OpenCode's own
 * `OPENCODE_SERVER_PASSWORD`), else the background service recorded in OpenCode's state folder.
 */
export function discoverServers(env: NodeJS.ProcessEnv = process.env): OpenCodeServer[] {
  const out: OpenCodeServer[] = [];
  const password = env.LBA_OPENCODE_PASSWORD ?? env.OPENCODE_SERVER_PASSWORD;
  if (env.LBA_OPENCODE_URL && password) out.push({ url: env.LBA_OPENCODE_URL, password });
  const state = env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  try {
    const service = JSON.parse(readFileSync(join(state, 'opencode', 'service.json'), 'utf8')) as Partial<
      Record<string, unknown>
    >;
    if (typeof service.url === 'string' && typeof service.password === 'string') {
      out.push({ url: service.url, password: service.password });
    }
  } catch {
    /* no background service */
  }
  return out.filter((s) => isLocalUrl(s.url));
}

type Fetch = typeof fetch;

export interface OpenCodeLinkOptions {
  logger: Logger;
  /** Sends a session's new messages to its conversation (through the daemon). */
  send: (thread: string, entries: TranscriptEntry[]) => void;
  /** Says when a session's terminal starts (busy) and finishes a turn, so its conversation shows running or idle. */
  activity?: (thread: string, busy: boolean) => void;
  servers?: () => OpenCodeServer[];
  fetch?: Fetch;
  /** Wait before reconnecting the event stream. */
  retryMs?: number;
}

interface Watched {
  /** Ids already sent, so a backfill after a reconnect sends only what is new. */
  sent: Set<string>;
  ready: Promise<boolean>;
  /** Whether the session works on a turn, as last sent. */
  busy?: boolean;
}

/** A user message or reply text as one transcript entry; very long text is cut with a note. */
export function entry(id: string, role: TranscriptEntry['role'], text: string): TranscriptEntry {
  if (text.length <= MAX_TRANSCRIPT_CHARS) return { id, role, text };
  const note = '\n\n[… cut; the full text is in the terminal]';
  return { id, role, text: text.slice(0, MAX_TRANSCRIPT_CHARS - note.length) + note };
}

/** The user's words and the agent's reply texts in a session's message list (OpenCode lists newest first). */
export function entriesFromMessages(messages: unknown[]): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  for (const raw of [...messages].reverse()) {
    if (!raw || typeof raw !== 'object') continue;
    const m = raw as {
      id?: unknown;
      type?: unknown;
      text?: unknown;
      content?: unknown;
    };
    if (typeof m.id !== 'string') continue;
    if (m.type === 'user' && typeof m.text === 'string' && m.text.trim()) out.push(entry(m.id, 'user', m.text));
    if (m.type === 'assistant' && Array.isArray(m.content)) {
      let ordinal = 0;
      for (const part of m.content as Array<{
        type?: unknown;
        text?: unknown;
      }>) {
        if (part?.type !== 'text') continue;
        const id = `${m.id}:${ordinal++}`;
        if (typeof part.text === 'string' && part.text.trim()) out.push(entry(id, 'assistant', part.text));
      }
    }
  }
  return out;
}

/** The transcript entry an event from OpenCode's stream carries, if any. */
export function entryFromEvent(event: unknown): { session: string; entry: TranscriptEntry } | null {
  if (!event || typeof event !== 'object') return null;
  const e = event as { type?: unknown; data?: Record<string, unknown> };
  const d = e.data;
  if (!d || typeof d.sessionID !== 'string') return null;
  if (e.type === 'session.inbox.enqueued') {
    const item = d.item as { type?: unknown; payload?: { text?: unknown } } | undefined;
    const text = item?.payload?.text;
    if (item?.type !== 'user' || typeof d.inboxID !== 'string' || typeof text !== 'string' || !text.trim()) return null;
    return { session: d.sessionID, entry: entry(d.inboxID, 'user', text) };
  }
  if (e.type === 'session.text.ended') {
    if (typeof d.assistantMessageID !== 'string' || typeof d.text !== 'string' || !d.text.trim()) return null;
    const ordinal = typeof d.ordinal === 'number' ? d.ordinal : 0;
    return {
      session: d.sessionID,
      entry: entry(`${d.assistantMessageID}:${ordinal}`, 'assistant', d.text),
    };
  }
  return null;
}

/**
 * Whether a session works on a turn, from OpenCode's stream. OpenCode 2.5 names each turn with
 * `session.execution.started` and then `succeeded`, `failed` or `interrupted`; `session.status` (idle, busy, or
 * retry: busy, waiting to try the model again) and `session.idle` are read too, for servers that send those.
 */
export function activityFromEvent(event: unknown): { session: string; busy: boolean } | null {
  if (!event || typeof event !== 'object') return null;
  const e = event as { type?: unknown; data?: Record<string, unknown> };
  const d = e.data;
  if (!d || typeof d.sessionID !== 'string') return null;
  if (e.type === 'session.execution.started') return { session: d.sessionID, busy: true };
  if (/^session.execution.(succeeded|failed|interrupted)$/.test(String(e.type))) {
    return { session: d.sessionID, busy: false };
  }
  if (e.type === 'session.idle') return { session: d.sessionID, busy: false };
  if (e.type !== 'session.status') return null;
  const type = (d.status as { type?: unknown } | undefined)?.type;
  if (type === 'idle') return { session: d.sessionID, busy: false };
  if (type === 'busy' || type === 'retry') return { session: d.sessionID, busy: true };
  return null;
}

const EVENT_TYPES = [
  'session.inbox.enqueued',
  'session.text.ended',
  'session.execution.started',
  'session.execution.succeeded',
  'session.execution.failed',
  'session.execution.interrupted',
  'session.status',
  'session.idle',
];

export class OpenCodeLink {
  #watched = new Map<string, Watched>();
  #server: OpenCodeServer | null = null;
  #stream: AbortController | null = null;
  #closed = false;
  readonly #fetch: Fetch;

  constructor(private readonly opts: OpenCodeLinkOptions) {
    this.#fetch = opts.fetch ?? fetch;
  }

  #headers(server: OpenCodeServer, json = false): Record<string, string> {
    return {
      Authorization: `Basic ${Buffer.from(`opencode:${server.password}`).toString('base64')}`,
      ...(json ? { 'Content-Type': 'application/json' } : {}),
    };
  }

  async #get(server: OpenCodeServer, path: string): Promise<Response> {
    return this.#fetch(new URL(path, server.url), {
      headers: this.#headers(server),
      signal: AbortSignal.timeout(10_000),
    });
  }

  /** The server that has this session, if any. */
  async #serverOf(session: string): Promise<OpenCodeServer | null> {
    const candidates = this.#server ? [this.#server] : (this.opts.servers ?? discoverServers)();
    for (const server of candidates) {
      try {
        const r = await this.#get(server, `/api/session/${encodeURIComponent(session)}`);
        if (r.ok) return server;
      } catch {
        /* not reachable */
      }
    }
    return null;
  }

  /** Whether the session's conversation is linked (it was found on an OpenCode server). */
  watch(session: string): Promise<boolean> {
    const known = this.#watched.get(session);
    if (known) return known.ready;
    const w: Watched = { sent: new Set(), ready: Promise.resolve(false) };
    w.ready = (async () => {
      const server = await this.#serverOf(session);
      if (!server) {
        this.opts.logger.log('info', 'no OpenCode server has this session; the side panel shows only its steps', {
          session,
        });
        return false;
      }
      this.#server ??= server;
      if (server !== this.#server) return false;
      this.#openStream();
      await this.#backfill(session, w);
      await this.#syncActivity(session, w);
      this.opts.logger.log('info', 'linked the OpenCode session to its conversation in the side panel', { session });
      return true;
    })().catch((e: unknown) => {
      this.opts.logger.log('warn', 'could not link the OpenCode session', {
        session,
        error: (e as Error).message,
      });
      return false;
    });
    this.#watched.set(session, w);
    return w.ready;
  }

  #emit(session: string, w: Watched, entries: TranscriptEntry[]): void {
    const fresh = entries.filter((e) => !w.sent.has(e.id));
    for (const e of fresh) w.sent.add(e.id);
    for (let i = 0; i < fresh.length; i += 200) this.opts.send(session, fresh.slice(i, i + 200));
  }

  /** Sends whether the session works on a turn, when it changed (or always, with `force`). */
  #setBusy(session: string, w: Watched, busy: boolean, force = false): void {
    if (w.busy === busy && !force) return;
    w.busy = busy;
    this.opts.activity?.(session, busy);
  }

  /** Whether the session works on a turn now, from OpenCode's list of active sessions. */
  async #syncActivity(session: string, w: Watched): Promise<void> {
    const server = this.#server;
    if (!server || !this.opts.activity) return;
    const r = await this.#get(server, '/api/session/active');
    if (!r.ok) return;
    const body = (await r.json()) as { data?: unknown };
    const active = body.data && typeof body.data === 'object' ? (body.data as Record<string, unknown>) : {};
    this.#setBusy(session, w, Boolean(active[session]));
  }

  async #backfill(session: string, w: Watched): Promise<void> {
    const server = this.#server;
    if (!server) return;
    const r = await this.#get(server, `/api/session/${encodeURIComponent(session)}/message`);
    if (!r.ok) return;
    const body = (await r.json()) as { data?: unknown };
    if (Array.isArray(body.data)) this.#emit(session, w, entriesFromMessages(body.data));
  }

  /** One event stream for every linked session; after a drop it reconnects and catches up from the message lists. */
  #openStream(): void {
    if (this.#stream || this.#closed || !this.#server) return;
    const server = this.#server;
    const abort = new AbortController();
    this.#stream = abort;
    const query = EVENT_TYPES.map((t) => `types=${encodeURIComponent(t)}`).join('&');
    void (async () => {
      let first = true;
      while (!abort.signal.aborted) {
        try {
          const r = await this.#fetch(new URL(`/api/event?${query}`, server.url), {
            headers: {
              ...this.#headers(server),
              Accept: 'text/event-stream',
            },
            signal: abort.signal,
          });
          if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
          if (!first) {
            for (const [session, w] of this.#watched) {
              void this.#backfill(session, w).catch(() => {});
              void this.#syncActivity(session, w).catch(() => {});
            }
          }
          first = false;
          await this.#read(r.body, abort.signal);
        } catch (e) {
          if (abort.signal.aborted) return;
          this.opts.logger.log('debug', 'OpenCode event stream dropped', {
            error: (e as Error).message,
          });
        }
        await new Promise((resolve) => setTimeout(resolve, this.opts.retryMs ?? 3000).unref());
      }
    })();
  }

  async #read(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      if (signal.aborted) return;
      buffer += decoder.decode(chunk, { stream: true });
      let i: number;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).replace(/\r$/, '');
        buffer = buffer.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        let event: unknown;
        try {
          event = JSON.parse(line.slice(5));
        } catch {
          continue;
        }
        const found = entryFromEvent(event);
        const w = found && this.#watched.get(found.session);
        if (found && w) this.#emit(found.session, w, [found.entry]);
        const activity = activityFromEvent(event);
        const aw = activity && this.#watched.get(activity.session);
        if (activity && aw) this.#setBusy(activity.session, aw, activity.busy);
      }
    }
  }

  /** The session's conversation in the side panel starts over (the browser restarted): send everything again. */
  resend(session: string): void {
    const w = this.#watched.get(session);
    if (!w) return;
    void w.ready.then((linked) => {
      if (!linked) return;
      w.sent.clear();
      if (w.busy !== undefined) this.#setBusy(session, w, w.busy, true);
      return this.#backfill(session, w);
    });
  }

  /** Hands what the user typed in the side panel to the session, as the user's message. */
  async prompt(session: string, text: string): Promise<{ ok: boolean; message?: string }> {
    if (!(await this.watch(session)) || !this.#server) {
      return {
        ok: false,
        message: 'This terminal session cannot take messages from the browser.',
      };
    }
    try {
      const r = await this.#fetch(new URL(`/api/session/${encodeURIComponent(session)}/prompt`, this.#server.url), {
        method: 'POST',
        headers: this.#headers(this.#server, true),
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(10_000),
      });
      if (r.ok) return { ok: true };
      return {
        ok: false,
        message: `The terminal refused the message (HTTP ${r.status}).`,
      };
    } catch (e) {
      return {
        ok: false,
        message: `The terminal did not take the message: ${(e as Error).message}`,
      };
    }
  }

  /** Stop in the side panel: OpenCode ends the session's current turn. */
  async interrupt(session: string): Promise<boolean> {
    if (!(await this.watch(session)) || !this.#server) return false;
    try {
      const r = await this.#fetch(
        new URL(`/api/session/${encodeURIComponent(session)}/interrupt`, this.#server.url),
        { method: 'POST', headers: this.#headers(this.#server, true), body: '{}', signal: AbortSignal.timeout(10_000) },
      );
      this.opts.logger.log('info', 'stopped the OpenCode session from the side panel', { session, status: r.status });
      return r.ok;
    } catch (e) {
      this.opts.logger.log('warn', 'could not stop the OpenCode session', { session, error: (e as Error).message });
      return false;
    }
  }

  close(): void {
    this.#closed = true;
    this.#stream?.abort();
    this.#stream = null;
  }
}
