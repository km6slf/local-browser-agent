// A Pi extension (https://github.com/earendil-works/pi) that links a Pi session with its conversation in
// nanobrowser's side panel, as the OpenCode link does for OpenCode:
// - it registers the `nanobrowser` MCP server for the session, started with LBA_THREAD naming the session, so the
//   session's browser calls work in a conversation of their own;
// - it connects to the daemon beside that server and `link`s the thread: the user's words and the agent's replies go
//   to the side panel, a message typed there reaches the session as the user's (pi.sendUserMessage), and Stop there
//   ends the agent's turn.
// Only the user's messages and the agent's text go across. Tool results (page content) never do.
//
// Load it with `pi -e <repo>/packages/local-browser-agent/dist/pi/extension.js`, or list that path under
// "extensions" in ~/.pi/agent/settings.json. Pi's types are not a dependency here: the few calls used are typed below.
import { fileURLToPath } from 'node:url';
import { DaemonClient } from '../mcp/daemon-client.js';
import { entry } from '../mcp/opencode-link.js';
import { DEFAULT_HOST, DEFAULT_PORT, statePaths } from '../paths.js';
import type { Logger } from '../log.js';
import type { TranscriptEntry } from '../protocol.js';

/** The parts of Pi's extension context this uses. */
export interface PiContext {
  sessionManager: { getSessionId(): string; getBranch(): unknown[] };
  isIdle(): boolean;
  abort(): void;
}

/** The parts of Pi's ExtensionAPI this uses. */
export interface PiApi {
  on(event: string, handler: (event: unknown, ctx: PiContext) => unknown): void;
  registerMcpServer(name: string, config: Record<string, unknown>): void;
  sendUserMessage(content: string, options?: { deliverAs?: 'steer' | 'followUp' }): void;
}

/** What the link needs from the daemon connection (DaemonClient implements it). */
export interface LinkClient {
  link(thread: string): void;
  ensureConnected(): Promise<boolean>;
  transcript(thread: string, entries: TranscriptEntry[]): void;
  activity(thread: string, busy: boolean): void;
  close(): void;
}

export interface LinkHandlers {
  onThreadReopened: (thread: string) => void;
  onPrompt: (thread: string, text: string) => Promise<{ ok: boolean; message?: string }>;
  onInterrupt: (thread: string) => void;
}

export interface PiLinkOptions {
  /** The command that runs this package's CLI (`node …/dist/cli.js`). */
  command?: string[];
  connect?: (handlers: LinkHandlers) => LinkClient;
  /** Wait between tries while the daemon is not up yet. */
  retryMs?: number;
}

const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));
const quiet: Logger = { log: () => undefined };

/** The thread key of a Pi session. */
export function threadOfSession(sessionId: string): string {
  return `pi:${sessionId}`.slice(0, 128);
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((p): p is { type: 'text'; text: string } => p?.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n');
}

/** The user's words and the agent's reply texts on a Pi session's branch (session entries, oldest first). */
export function entriesFromBranch(branch: unknown[]): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  for (const raw of branch) {
    const e = raw as { type?: unknown; id?: unknown; message?: { role?: unknown; content?: unknown } } | null;
    if (e?.type !== 'message' || typeof e.id !== 'string' || !e.message) continue;
    const role = e.message.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = textOf(e.message.content).trim();
    if (text) out.push(entry(e.id, role, text));
  }
  return out;
}

export default function piLink(pi: PiApi, options: PiLinkOptions = {}): void {
  const command = options.command ?? [process.execPath, CLI];
  let current: { thread: string; client: LinkClient; ctx: PiContext; sent: Set<string> } | null = null;

  const sync = (all = false) => {
    const s = current;
    if (!s) return;
    if (all) s.sent.clear();
    const fresh = entriesFromBranch(s.ctx.sessionManager.getBranch()).filter((e) => !s.sent.has(e.id));
    if (fresh.length === 0) return;
    for (const e of fresh) s.sent.add(e.id);
    // The daemon takes up to 200 entries a frame.
    for (let i = 0; i < fresh.length; i += 200) s.client.transcript(s.thread, fresh.slice(i, i + 200));
  };

  pi.on('session_start', (_event, ctx) => {
    current?.client.close();
    const thread = threadOfSession(ctx.sessionManager.getSessionId());
    const [cmd, ...args] = command;
    pi.registerMcpServer('nanobrowser', {
      command: cmd,
      args: [...args, 'mcp'],
      env: { LBA_THREAD: thread },
      exposure: 'direct',
    });
    const handlers: LinkHandlers = {
      onThreadReopened: (t) => {
        if (t === current?.thread) sync(true);
      },
      onPrompt: async (t, text) => {
        const s = current;
        if (!s || t !== s.thread) return { ok: false, message: 'That Pi session has ended.' };
        try {
          if (s.ctx.isIdle()) pi.sendUserMessage(text);
          else pi.sendUserMessage(text, { deliverAs: 'followUp' });
          return { ok: true };
        } catch (e) {
          return { ok: false, message: `Pi did not take the message: ${(e as Error).message}`.slice(0, 400) };
        }
      },
      onInterrupt: (t) => {
        if (t === current?.thread) current.ctx.abort();
      },
    };
    const client =
      options.connect?.(handlers) ??
      new DaemonClient({
        host: DEFAULT_HOST,
        port: DEFAULT_PORT,
        paths: statePaths(),
        logger: quiet,
        autoSpawn: false,
        ...handlers,
      });
    current = { thread, client, ctx, sent: new Set() };
    client.link(thread);
    // The MCP server starts the daemon if needed: try until it is up. Once connected, the client reconnects by itself.
    const tryConnect = () =>
      void client.ensureConnected().then((ok) => {
        if (!ok && current?.client === client) setTimeout(tryConnect, options.retryMs ?? 3000).unref();
      });
    tryConnect();
  });

  // Entries are read from the session, so their ids are the same whether sent as they come or all again.
  pi.on('message_end', () => void setTimeout(() => sync(), 0));
  pi.on('agent_start', () => {
    if (current) current.client.activity(current.thread, true);
  });
  pi.on('agent_settled', () => {
    if (!current) return;
    sync();
    current.client.activity(current.thread, false);
  });
  pi.on('session_shutdown', () => {
    current?.client.close();
    current = null;
  });
}
