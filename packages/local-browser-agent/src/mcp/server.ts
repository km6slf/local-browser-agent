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
export function createMcpServer(daemon: DaemonApi): Server {
  const server = new Server(
    { name: 'browser', version: VERSION },
    { capabilities: { tools: { listChanged: true } }, instructions: INSTRUCTIONS },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const r = await daemon.tools();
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
