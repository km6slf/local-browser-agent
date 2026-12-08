import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { VERSION } from '../version.js';
import { INSTRUCTIONS } from './instructions.js';
import { MSG, errorResult, mapResult } from './errors.js';
import { fallbackTools, toMcpTools } from './tools.js';
import type { ToolsReply } from './daemon-client.js';
import type { ClientResult } from '../protocol.js';

/** What the MCP server needs from the daemon connection (DaemonClient implements it). */
export interface DaemonApi {
  tools(): Promise<ToolsReply | null>;
  call(tool: string, args: Record<string, unknown>, client?: string): Promise<ClientResult>;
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

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    const client = server.getClientVersion()?.name;
    try {
      const r = await daemon.call(name, (args ?? {}) as Record<string, unknown>, client);
      return mapResult(r);
    } catch (e) {
      return errorResult(`${MSG.NO_BROWSER} (${(e as Error).message})`);
    }
  });

  return server;
}

/** Tell the client the tool list changed; ignored before the client has connected. */
export function notifyToolsChanged(server: Server): void {
  server.sendToolListChanged().catch(() => {});
}
