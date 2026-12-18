import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { VERSION } from '../version.js';
import { INSTRUCTIONS } from './instructions.js';
import { MSG, errorResult, mapResult } from './errors.js';
import { fallbackTools, toMcpTools } from './tools.js';
import { OPENCODE_SESSION_META } from './opencode-link.js';
import type { ToolsReply } from './daemon-client.js';
import type { ClientResult } from '../protocol.js';

/** What the MCP server needs from the daemon connection (DaemonClient implements it). */
export interface DaemonApi {
  tools(): Promise<ToolsReply | null>;
  call(tool: string, args: Record<string, unknown>, client?: string, thread?: string): Promise<ClientResult>;
}

/** What the MCP server needs from the terminal link (OpenCodeLink implements it). */
export interface LinkApi {
  watch(thread: string): Promise<boolean>;
}

/**
 * The stdio MCP server OpenCode starts. Uses the SDK's low-level `Server` because the tool list is dynamic and comes
 * with plain JSON Schemas from the extension (the high-level McpServer wants zod schemas per registered tool).
 */
export interface McpServerOptions {
  /**
   * How long the first tool list waits for a browser that is still connecting. Clients such as OpenCode may read the
   * list once per session, so a list sent too early would leave them without the browser's real tools.
   */
  waitForBrowserMs?: number;
  /** Links each calling session to its conversation in the side panel. */
  link?: LinkApi;
  /**
   * Opens the browser when a tool is called and none is connected (`launch`), and waits for it to connect. Not on
   * listing tools: every session lists them, and most never browse. Resolves to null once the browser is connected,
   * else to why not, which is added to the error.
   */
  startBrowser?: () => Promise<string | null>;
  /**
   * The thread of calls whose client names none (`LBA_THREAD`): a terminal agent's extension that carries the thread's
   * conversation (`link`) starts this server with it, as Pi's does.
   */
  defaultThread?: string;
}

/** The daemon's answers that mean no browser is there at all (not one lost during a call). */
function noBrowser(r: ClientResult): boolean {
  return !r.ok && (r.error?.code === 'NOT_PAIRED' || (r.error?.code === 'NOT_CONNECTED' && !/during the call/.test(r.error.message ?? '')));
}

const POLL_MS = 250;

export function createMcpServer(daemon: DaemonApi, options: McpServerOptions = {}): Server {
  const waitMs = options.waitForBrowserMs ?? 5000;
  let waited = false;
  const server = new Server(
    { name: 'nanobrowser', version: VERSION },
    { capabilities: { tools: { listChanged: true } }, instructions: INSTRUCTIONS },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    let r = await daemon.tools();
    // Once per server: a paired browser that is still connecting gets a few seconds.
    if (!waited && !(r?.connected && r.tools.length > 0) && r?.paired !== false) {
      waited = true;
      for (let spent = 0; spent < waitMs && !(r?.connected && r.tools.length > 0); spent += POLL_MS) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        r = await daemon.tools();
      }
    }
    if (r && r.connected && r.tools.length > 0) return { tools: toMcpTools(r.tools) };
    return { tools: fallbackTools() };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const { name, arguments: args } = req.params;
    const client = server.getClientVersion()?.name;
    const named = threadOf(req.params._meta);
    const thread = named ?? options.defaultThread;
    try {
      let r = await daemon.call(name, (args ?? {}) as Record<string, unknown>, client, thread);
      if (noBrowser(r) && options.startBrowser) {
        // Opening the browser takes a while: a client that asked for progress hears what is happening meanwhile.
        const token = req.params._meta?.progressToken;
        let beat = 0;
        const tell = () =>
          token === undefined
            ? undefined
            : void extra
                .sendNotification({
                  method: 'notifications/progress',
                  params: { progressToken: token, progress: beat++, message: MSG.STARTING_BROWSER },
                })
                .catch(() => undefined);
        tell();
        const ticker = token === undefined ? undefined : setInterval(tell, 5000);
        const failed = await options.startBrowser().finally(() => clearInterval(ticker));
        if (failed) return errorResult(`${MSG.NO_BROWSER} ${failed}`);
        r = await daemon.call(name, (args ?? {}) as Record<string, unknown>, client, thread);
      }
      // The thread's conversation is open in the side panel now: its messages can follow.
      if (named && options.link) void options.link.watch(named);
      return mapResult(r);
    } catch (e) {
      return errorResult(`${MSG.NO_BROWSER} (${(e as Error).message})`);
    }
  });

  return server;
}

/** The client's own conversation a call belongs to (OpenCode names its session), if it says. */
export function threadOf(meta: unknown): string | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  const v = (meta as Record<string, unknown>)[OPENCODE_SESSION_META];
  return typeof v === 'string' && v.length > 0 && v.length <= 128 ? v : undefined;
}

/** Tell the client the tool list changed; ignored before the client has connected. */
export function notifyToolsChanged(server: Server): void {
  server.sendToolListChanged().catch(() => {});
}

/** `LBA_THREAD`, if it is a usable thread key (what the daemon accepts). */
export function threadFromEnv(v: string | undefined): string | undefined {
  return v && v.length <= 128 && !/[\u0000-\u001f]/.test(v) ? v : undefined;
}
