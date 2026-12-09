// `install` / `uninstall` for OpenCode: the nanobrowser MCP server and the "browser" agent in OpenCode's global config.
// The config changes are pure functions; the CLI backs the file up before writing, and writes nothing when nothing
// changes, so a second `install` is a no-op.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StatePaths } from '../paths.js';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);

export const SERVER_NAME = 'nanobrowser';
export const AGENT_NAME = 'browser';

/** The MCP server: this installed copy by its path (the package is not on npm), outside Code Mode. */
export function serverEntry(cliPath: string): Json {
  return { type: 'local', command: ['node', cliPath.replace(/\\/g, '/'), 'mcp'], codemode: false };
}

/** Where servers go: OpenCode 2.5's mcp.servers, or the older flat mcp when the config already uses it. */
function serversOf(config: Json): Json {
  const mcp = (obj(config.mcp) ?? (config.mcp = {})) as Json;
  const flat = !obj(mcp.servers) && Object.values(mcp).some((v) => Array.isArray(obj(v)?.command));
  if (flat) return mcp;
  return (obj(mcp.servers) ?? (mcp.servers = {})) as Json;
}

function agentsOf(config: Json): Json {
  const key = obj(config.agents) || !obj(config.agent) ? 'agents' : 'agent';
  return (obj(config[key]) ?? (config[key] = {})) as Json;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export interface InstallResult {
  config: Json;
  /** What changed, for the user; empty when nothing did. */
  changes: string[];
  /** Whether this install added the agent (uninstall removes only what install added). */
  addedAgent: boolean;
}

/**
 * Sets the server (replacing an older entry of the same name, keeping its other settings such as "enabled") and adds
 * the agent unless one of that name exists: an agent the user changed is kept.
 */
export function applyInstall(original: Json, server: Json, agent: Json | null): InstallResult {
  const config = structuredClone(original);
  const changes: string[] = [];
  const servers = serversOf(config);
  const before = obj(servers[SERVER_NAME]);
  const next = { ...(before ?? {}), ...server };
  if (!before) changes.push(`added the "${SERVER_NAME}" MCP server`);
  else if (!same(before, next)) changes.push(`updated the "${SERVER_NAME}" MCP server`);
  servers[SERVER_NAME] = next;
  let addedAgent = false;
  if (agent) {
    const agents = agentsOf(config);
    if (!obj(agents[AGENT_NAME])) {
      agents[AGENT_NAME] = agent;
      addedAgent = true;
      changes.push(`added the "${AGENT_NAME}" agent`);
    }
  }
  return { config: changes.length ? config : original, changes, addedAgent };
}

export function applyUninstall(original: Json, removeAgent: boolean): { config: Json; changes: string[] } {
  const config = structuredClone(original);
  const changes: string[] = [];
  const servers = serversOf(config);
  if (servers[SERVER_NAME]) {
    delete servers[SERVER_NAME];
    changes.push(`removed the "${SERVER_NAME}" MCP server`);
  }
  if (removeAgent) {
    const agents = agentsOf(config);
    if (agents[AGENT_NAME]) {
      delete agents[AGENT_NAME];
      changes.push(`removed the "${AGENT_NAME}" agent`);
    }
  }
  return { config: changes.length ? config : original, changes };
}

/** What `install` did, so `uninstall` undoes only that and `launch` finds the extension. */
export interface InstallRecord {
  configPath: string;
  addedAgent: boolean;
  extensionDir?: string;
  backups: string[];
  installedAt: string;
}

export const recordPath = (paths: StatePaths) => join(paths.dir, 'install.json');

export function readRecord(paths: StatePaths): InstallRecord | null {
  try {
    return JSON.parse(readFileSync(recordPath(paths), 'utf8')) as InstallRecord;
  } catch {
    return null;
  }
}

/** Copies the config next to itself before a change: opencode.json.bak-lba-<time>. */
export function backup(configPath: string, now = new Date()): string | null {
  if (!existsSync(configPath)) return null;
  const copy = `${configPath}.bak-lba-${now.toISOString().replace(/[:.]/g, '-')}`;
  copyFileSync(configPath, copy);
  return copy;
}

export function writeConfig(configPath: string, config: Json): void {
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
}

/** The "browser" agent from the package's template. */
export function templateAgent(templatePath: string): Json | null {
  try {
    const template = JSON.parse(readFileSync(templatePath, 'utf8')) as Json;
    return obj(obj(template.agents)?.[AGENT_NAME]);
  } catch {
    return null;
  }
}
