import { appendFileSync, chmodSync, existsSync } from 'node:fs';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  log(level: LogLevel, msg: string, data?: Record<string, unknown>): void;
}

/** Argument keys masked in logs for tools that write user data into pages. */
const MASKED_TOOLS = new Set(['type', 'set', 'fill_form']);
const MASKED_KEYS = new Set(['text', 'value', 'fields']);

export function maskArgs(tool: string, args: unknown): unknown {
  if (!MASKED_TOOLS.has(tool) || !args || typeof args !== 'object' || Array.isArray(args)) return args;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    out[k] = MASKED_KEYS.has(k) ? '***' : v;
  }
  return out;
}

/** JSON-lines file logger (daemon). Never throws. Optionally mirrors to stderr. */
export function fileLogger(path: string, opts: { stderr?: boolean } = {}): Logger {
  let first = !existsSync(path);
  return {
    log(level, msg, data) {
      const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...data }) + '\n';
      try {
        appendFileSync(path, line, { mode: 0o600 });
        if (first && process.platform !== 'win32') chmodSync(path, 0o600);
        first = false;
      } catch {
        /* logging must never break the daemon */
      }
      if (opts.stderr) process.stderr.write(line);
    },
  };
}

/** Logger that writes to stderr only (the MCP server: stdout is the MCP channel). */
export function stderrLogger(prefix = 'local-browser-agent'): Logger {
  return {
    log(level, msg, data) {
      if (level === 'debug' && !process.env.LBA_DEBUG) return;
      process.stderr.write(`[${prefix}] ${level}: ${msg}${data ? ' ' + JSON.stringify(data) : ''}\n`);
    },
  };
}
