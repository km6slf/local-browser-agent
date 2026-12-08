import { z } from 'zod';

/** Bridge protocol version (contracts/bridge-protocol.md). */
export const PROTOCOL = 1;

export const CLOSE = {
  REPLACED: 4000,
  BAD_FRAME: 4400,
  TOKEN: 4401,
  ORIGIN: 4403,
  HELLO_TIMEOUT: 4408,
  PROTOCOL: 4426,
  PONG_TIMEOUT: 4410,
} as const;

export const MAX_FRAME_BYTES = 4 * 1024 * 1024;

export const ToolSpecSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().default(''),
  inputSchema: z.record(z.string(), z.unknown()).default({ type: 'object' }),
  readOnly: z.boolean().default(true),
});
export type ToolSpec = z.infer<typeof ToolSpecSchema>;

export const HelloSchema = z.object({
  type: z.literal('hello'),
  protocol: z.number(),
  token: z.string(),
  extensionVersion: z.string().optional(),
  browser: z.enum(['chrome', 'edge']).optional(),
  tools: z.array(z.unknown()).default([]),
});

export const ContentItemSchema = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('image'), data: z.string(), mimeType: z.string() }),
]);
export type ContentItem = z.infer<typeof ContentItemSchema>;

export const ErrorSchema = z.object({ code: z.string(), message: z.string().default('') });

export const ResultFrameSchema = z.object({
  type: z.literal('result'),
  id: z.string(),
  ok: z.boolean(),
  content: z.array(z.unknown()).optional(),
  receipt: z.record(z.string(), z.unknown()).optional(),
  error: ErrorSchema.optional(),
});

export const ExtensionFrameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('pong') }),
  ResultFrameSchema,
  z.object({
    type: z.literal('progress'),
    id: z.string(),
    state: z.string(),
    card: z.string().optional(),
  }),
  z.object({ type: z.literal('session.opened'), session: z.string() }),
]);

export const ClientFrameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tools') }),
  z.object({
    type: z.literal('call'),
    id: z.union([z.string(), z.number()]).transform(String),
    tool: z.string().min(1),
    args: z.record(z.string(), z.unknown()).default({}),
    /** Optional, additive: the MCP client's name (from MCP initialize) for session.open. */
    client: z.string().max(64).optional(),
  }),
  z.object({ type: z.literal('ping') }),
]);

/** What a client gets back for a call (wire shape on /client). */
export interface ClientResult {
  type: 'result';
  id: string;
  ok: boolean;
  content?: unknown[];
  receipt?: Record<string, unknown>;
  error?: { code: string; message: string };
}

/** Tools never offered over the bridge, whatever the extension sends (constitution VI). */
export const FORBIDDEN_TOOLS = new Set(['devtools', 'eval', 'evaluate', 'cdp', 'ask_user']);

export function parseJson(data: unknown): unknown {
  try {
    const text = Buffer.isBuffer(data)
      ? data.toString('utf8')
      : Array.isArray(data)
        ? Buffer.concat(data as Buffer[]).toString('utf8')
        : Buffer.from(data as ArrayBuffer).toString('utf8');
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
