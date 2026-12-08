import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_PORT = 47811;
export const DEFAULT_HOST = '127.0.0.1';

/**
 * Per-user state directory.
 * - `LBA_STATE_DIR` overrides everything (tests use this).
 * - Windows: `%LOCALAPPDATA%\local-browser-agent`.
 * - Elsewhere: `$XDG_STATE_HOME/local-browser-agent`, or `~/.local/state/local-browser-agent`.
 */
export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LBA_STATE_DIR) return env.LBA_STATE_DIR;
  if (process.platform === 'win32') {
    const base = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(base, 'local-browser-agent');
  }
  const xdg = env.XDG_STATE_HOME;
  return join(xdg && xdg.length > 0 ? xdg : join(homedir(), '.local', 'state'), 'local-browser-agent');
}

export interface StatePaths {
  dir: string;
  pairing: string;
  clientToken: string;
  log: string;
  pid: string;
}

export function statePaths(dir: string = stateDir()): StatePaths {
  return {
    dir,
    pairing: join(dir, 'pairing.json'),
    clientToken: join(dir, 'client-token'),
    log: join(dir, 'daemon.log'),
    pid: join(dir, 'daemon.pid'),
  };
}
