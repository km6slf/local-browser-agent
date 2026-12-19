// `install` / `uninstall` for OpenCode: the nanobrowser MCP server and the "browser" agent in OpenCode's global config.
// The config changes are pure functions; the CLI backs the file up before writing, and writes nothing when nothing
// changes, so a second `install` is a no-op.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StatePaths } from '../paths.js';
import type { HarnessId } from '../harness/catalog.js';
import type { HarnessRecord } from '../harness/run.js';
import type { ModelRecord } from '../models/configure.js';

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
  /** Agent apps set up for the model (`connect`, `launch <app>`, install's --agents). */
  harnesses?: Partial<Record<HarnessId, HarnessRecord>>;
  configPath: string;
  addedAgent: boolean;
  extensionDir?: string;
  backups: string[];
  installedAt: string;
  /** The model `install --model` or `model use` set up, for `launch`, `model`, `doctor` and `uninstall`. */
  model?: ModelRecord;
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

/** A model server for OpenCode's config: what `install --model` sets up. */
export interface ModelProvider {
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
  /** The OpenAI-compatible address, ending in /v1. */
  baseUrl: string;
  apiKey?: string;
  /** The context per slot the server runs. */
  context: number;
  images: boolean;
  /** The server returns its reasoning in `reasoning_content` (llama.cpp). */
  reasoning: boolean;
}

/** OpenCode's token limits for a context: an eighth for the answer (4K to 16K), the rest for the input. */
function modelLimits(context: number) {
  const output = Math.min(16_384, Math.max(4_096, Math.floor(context / 8)));
  return { context, input: Math.max(context - output, 1), output };
}

/** The provider entry, in OpenCode 2.5's layout ("providers") or the older one ("provider") the config uses. */
export function providerEntry(p: ModelProvider, older: boolean): Json {
  const limit = modelLimits(p.context);
  if (older) {
    return {
      npm: '@ai-sdk/openai-compatible',
      name: p.providerName,
      options: { baseURL: p.baseUrl, apiKey: p.apiKey ?? 'none' },
      models: {
        [p.modelId]: {
          name: p.modelName,
          tool_call: true,
          attachment: p.images,
          ...(p.reasoning ? { reasoning: true } : {}),
          modalities: { input: p.images ? ['text', 'image'] : ['text'], output: ['text'] },
          limit: { context: limit.context, output: limit.output },
        },
      },
    };
  }
  return {
    package: '@opencode/ai/providers/openai-compatible',
    name: p.providerName,
    settings: { baseURL: p.baseUrl, apiKey: p.apiKey ?? 'none' },
    models: {
      [p.modelId]: {
        name: p.modelName,
        type: 'chat',
        capabilities: {
          tools: true,
          input: p.images ? ['text', 'image'] : ['text'],
          output: ['text'],
          ...(p.reasoning ? { reasoning: { supported: true } } : {}),
        },
        ...(p.reasoning ? { compatibility: { reasoningField: 'reasoning_content' } } : {}),
        limit,
      },
    },
  };
}

export interface ModelConfigResult {
  config: Json;
  changes: string[];
  /** OpenCode's default model before, when this changed it. */
  previousModel?: string | null;
  /** The provider was not there before. */
  addedProvider: boolean;
}

/**
 * Sets the provider (replacing an earlier entry of that id, which this package wrote) and, with `makeDefault`, makes
 * its model OpenCode's default model.
 */
export function applyModelConfig(original: Json, p: ModelProvider, makeDefault: boolean): ModelConfigResult {
  const config = structuredClone(original);
  const older = !obj(config.providers) && !!obj(config.provider);
  const key = older ? 'provider' : 'providers';
  const providers = (obj(config[key]) ?? (config[key] = {})) as Json;
  const before = obj(providers[p.providerId]);
  const entry = providerEntry(p, older);
  const changes: string[] = [];
  if (!before) changes.push(`added the "${p.providerId}" provider (${p.baseUrl}, ${p.context} tokens)`);
  else if (!same(before, entry)) changes.push(`updated the "${p.providerId}" provider (${p.baseUrl}, ${p.context} tokens)`);
  providers[p.providerId] = entry;
  const ref = `${p.providerId}/${p.modelId}`;
  let previousModel: string | null | undefined;
  if (makeDefault && config.model !== ref) {
    previousModel = typeof config.model === 'string' ? config.model : null;
    config.model = ref;
    changes.push(`made ${ref} the default model`);
  }
  return {
    config: changes.length ? config : original,
    changes,
    ...(previousModel !== undefined ? { previousModel } : {}),
    addedProvider: !before,
  };
}

/** Undoes applyModelConfig: the provider if it added it, and the default model back to the one before. */
export function removeModelConfig(
  original: Json,
  m: { providerId: string; modelId: string; addedProvider: boolean; previousModel?: string | null },
): { config: Json; changes: string[] } {
  const config = structuredClone(original);
  const changes: string[] = [];
  const ref = `${m.providerId}/${m.modelId}`;
  if (config.model === ref && m.previousModel !== undefined) {
    if (m.previousModel) config.model = m.previousModel;
    else delete config.model;
    changes.push(m.previousModel ? `set the default model back to ${m.previousModel}` : 'removed the default model it set');
  }
  if (m.addedProvider) {
    for (const key of ['providers', 'provider']) {
      const providers = obj(config[key]);
      if (providers?.[m.providerId]) {
        delete providers[m.providerId];
        changes.push(`removed the "${m.providerId}" provider`);
      }
    }
  }
  return { config: changes.length ? config : original, changes };
}
