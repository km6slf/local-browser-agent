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

/** Properties left out of the schemas the model sees. The extension still accepts and checks them. */
const LEAN_DROP_PROPERTIES = new Set(['expect']);
const LEAN_DROP_KEYS = new Set(['minLength', 'maxLength', 'additionalProperties']);

/**
 * A smaller copy of a tool schema for the model: about a third of the tokens, which matters for local models with
 * small contexts. It drops what an outside agent cannot use or rarely needs: integer bounds that only say "a safe
 * integer", length limits, `additionalProperties`, `expect` postconditions, and CSS-selector targets (outside agents
 * are not granted the selector capability). The extension validates every call against the full schema.
 */
export function leanSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema
      .filter((s) => !(isObject(s) && isObject(s.properties) && 'selector' in s.properties))
      .map(leanSchema);
  }
  if (!isObject(schema)) return typeof schema === 'string' ? schema.replace(/"e(\d+)"/g, '"a$1"') : schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (LEAN_DROP_KEYS.has(k)) continue;
    if ((k === 'minimum' || k === 'maximum') && typeof v === 'number' && Math.abs(v) >= Number.MAX_SAFE_INTEGER) {
      continue;
    }
    if (k === 'properties' && isObject(v)) {
      out[k] = Object.fromEntries(
        Object.entries(v)
          .filter(([p]) => !LEAN_DROP_PROPERTIES.has(p))
          .map(([p, ps]) => [p, leanSchema(ps)]),
      );
      continue;
    }
    out[k] = leanSchema(v);
  }
  return out;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function toMcpTools(specs: ToolSpec[]): McpTool[] {
  return specs.map((t) => ({
    name: t.name,
    description: (t.description ?? '').trimEnd() + UNTRUSTED_SUFFIX,
    inputSchema: objectSchema(leanSchema(t.inputSchema ?? {}) as Record<string, unknown>),
    annotations: { readOnlyHint: t.readOnly },
  }));
}

export function fallbackTools(): McpTool[] {
  return FALLBACK_TOOLS.map((name) => ({
    name,
    description: `Browser tool \`${name}\` (controls the user's browser; it opens by itself on the first call, after which the full tool list arrives).${UNTRUSTED_SUFFIX}`,
    inputSchema: { type: 'object', additionalProperties: true },
    annotations: { readOnlyHint: false },
  }));
}
