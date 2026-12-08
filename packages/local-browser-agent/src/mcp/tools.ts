import type { ToolSpec } from '../protocol.js';
import { UNTRUSTED_SUFFIX } from './instructions.js';

/** The bridge's tool names, listed when no browser is connected so the client still sees them. */
export const FALLBACK_TOOLS = [
  'tabs',
  'navigate',
  'snapshot',
  'find',
  'read',
  'screenshot',
  'wait',
  'click',
  'set',
  'fill_form',
  'type',
  'press',
  'hover',
  'scroll',
  'handle_dialog',
] as const;

export interface McpTool {
  name: string;
  description: string;
  inputSchema: { type: 'object'; [k: string]: unknown };
  annotations?: { readOnlyHint?: boolean };
}

function objectSchema(schema: Record<string, unknown>): McpTool['inputSchema'] {
  // MCP requires an object schema at the top level.
  if (schema.type === 'object') return schema as McpTool['inputSchema'];
  return { ...schema, type: 'object' };
}

export function toMcpTools(specs: ToolSpec[]): McpTool[] {
  return specs.map((t) => ({
    name: t.name,
    description: (t.description ?? '').trimEnd() + UNTRUSTED_SUFFIX,
    inputSchema: objectSchema(t.inputSchema ?? {}),
    annotations: { readOnlyHint: t.readOnly },
  }));
}

export function fallbackTools(): McpTool[] {
  return FALLBACK_TOOLS.map((name) => ({
    name,
    description: `Browser tool \`${name}\` (no browser is connected yet; calling it explains how to connect one).${UNTRUSTED_SUFFIX}`,
    inputSchema: { type: 'object', additionalProperties: true },
    annotations: { readOnlyHint: false },
  }));
}
