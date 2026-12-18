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
/** Longest message the user can send from the side panel to the terminal agent. */
export const MAX_PROMPT_CHARS = 20_000;
/** Longest single transcript entry; longer replies are cut with a note. */
export const MAX_TRANSCRIPT_CHARS = 64_000;
/** What this program offers beyond tool calls (sent in `welcome`). */
export const FEATURES = ['transcript', 'prompt', 'activity', 'interrupt'] as const;

export const TranscriptEntrySchema = z.object({
  /** The terminal's id for the message or text part: the extension shows each id once. */
  id: z.string().min(1).max(128),
  role: z.enum(['user', 'assistant']),
  text: z.string().max(MAX_TRANSCRIPT_CHARS),
});
export type TranscriptEntry = z.infer<typeof TranscriptEntrySchema>;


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
  /** Text the user typed in the session's conversation in the side panel, for the terminal agent. */
  z.object({
    type: z.literal('prompt'),
    id: z.string().min(1).max(64),
    session: z.string().min(1).max(64),
    text: z.string().min(1).max(MAX_PROMPT_CHARS),
  }),
  /** Stop in the side panel: the terminal agent's current turn in the session ends. */
  z.object({ type: z.literal('interrupt'), session: z.string().min(1).max(64) }),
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
    /**
     * Optional, additive: the client's own conversation (OpenCode's session ID). Each thread works in its own
     * conversation in the side panel; calls without one share the connection's default thread.
     */
    thread: z.string().min(1).max(128).optional(),
  }),
  z.object({ type: z.literal('ping') }),
  /** The thread's messages, for its conversation in the side panel. */
  z.object({
    type: z.literal('transcript'),
    thread: z.string().min(1).max(128),
    entries: z.array(TranscriptEntrySchema).max(200),
  }),
  /** The thread's terminal started (busy) or finished a turn, so its conversation shows running or idle. */
  z.object({ type: z.literal('activity'), thread: z.string().min(1).max(128), busy: z.boolean() }),
  /**
   * This connection carries the conversation of a thread whose calls come from another connection (a terminal agent's
   * extension, such as Pi's, beside its MCP server): the thread's prompts and Stop come here, and its transcript and
   * activity may come from here.
   */
  z.object({ type: z.literal('link'), thread: z.string().min(1).max(128) }),
  z.object({ type: z.literal('unlink'), thread: z.string().min(1).max(128) }),
  /** Whether a prompt from the side panel reached the terminal agent. */
  z.object({
    type: z.literal('prompt.result'),
    id: z.string().min(1).max(64),
    ok: z.boolean(),
    message: z.string().max(500).optional(),
  }),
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
