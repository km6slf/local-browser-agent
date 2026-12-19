// Sets an agent app up for the local model and nanobrowser's browser tools: the model provider with the context the
// server runs, and the nanobrowser MCP server. Each app through its own tool where it has one (`hermes config set`,
// `openclaw config patch`), as t-qwen4-windows' connect.ps1 does, so their own formats and comments are kept; a
// backup of the config first.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MODELS, type ManagedModel } from '../models/catalog.js';
import type { Ask, ModelRecord } from '../models/configure.js';
import type { Sys } from '../models/sys.js';
import { applyInstall, applyModelConfig, backup as backupOpenCode, serverEntry, writeConfig, type ModelProvider } from '../install/opencode.js';
import { parseJsonc } from '../doctor/checks.js';
import { HARNESSES, runApp, type HarnessId } from './catalog.js';

type Json = Record<string, unknown>;

export interface McpEntry {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** The nanobrowser MCP server for an app: this installed copy, as in OpenCode's config; the state folder if moved. */
export function mcpEntry(cliPath: string, env: NodeJS.ProcessEnv): McpEntry {
  return {
    command: 'node',
    args: [cliPath.replace(/\\/g, '/'), 'mcp'],
    ...(env.LBA_STATE_DIR ? { env: { LBA_STATE_DIR: env.LBA_STATE_DIR } } : {}),
  };
}

export function providerFor(m: ModelRecord): ModelProvider {
  const managed = m.choice === 'url' ? null : MODELS[m.choice as ManagedModel];
  return {
    providerId: m.providerId,
    providerName: m.providerName,
    modelId: m.modelId,
    modelName: managed?.name ?? m.modelId,
    baseUrl: m.baseUrl,
    ...(m.apiKey ? { apiKey: m.apiKey } : {}),
    context: m.context,
    images: m.images,
    reasoning: !!managed,
  };
}

/** As connect.ps1: the app compacts its conversation at 60% of the context; answers get an eighth (4K-16K). */
export function plan(context: number) {
  return {
    ctx: context,
    compactAt: Math.floor(context * 0.6),
    output: Math.min(16_384, Math.max(4_096, Math.floor(context / 8))),
  };
}

export interface ConnectOptions {
  sys: Sys;
  /** true/false answers "make it the app's default model?" up front; otherwise asked (no terminal: kept). */
  makeDefault?: boolean;
  ask?: Ask;
  /** OpenCode's config file. */
  opencodeConfig: string;
  /** OpenCode 1.x reads the older layout, which applyModelConfig keeps when the file has it. */
  opencodeVersion?: string | null;
  cliPath: string;
  /** Installed just now: its default model is a placeholder (Hermes ships a cloud one), so it is replaced. */
  fresh?: boolean;
  now?: Date;
}

export interface Connected {
  /** The command that runs the app with this model. */
  run: string[];
  /** Environment for that command (OpenCode: the model for this run only). */
  env?: Record<string, string>;
  changes: string[];
  backup?: string | null;
  /** The config file it wrote. */
  config?: string;
  /** Hermes: the profile made for the model when the default profile keeps its own. */
  profile?: string;
  /** OpenCode: what uninstall needs to undo (the provider added; the default model before). */
  opencode?: { addedProvider: boolean; previousModel?: string | null };
}

const lastLine = (s: string) => s.trim().split('\n').at(-1)?.trim().replace(/^"|"$/g, '') ?? '';
const stamp = (d: Date) => d.toISOString().replace(/[:.]/g, '-');

async function decideDefault(title: string, current: string, ours: string, o: ConnectOptions): Promise<boolean> {
  if (!current || current === ours || o.fresh) return true;
  if (o.makeDefault !== undefined) return o.makeDefault;
  if (!o.ask) return false; // no one to ask: keep the user's choice, list the model next to it
  const a = (await o.ask(`${title}'s default model is ${current}. Make ${ours} the default instead? [y/N] `)).trim();
  return /^y(es)?$/i.test(a);
}

function copyBackup(path: string, now: Date): string | null {
  if (!existsSync(path)) return null;
  const copy = `${path}.bak-lba-${stamp(now)}`;
  copyFileSync(path, copy);
  return copy;
}

/** A backup that came out the same as the file is not kept. */
function keepBackup(path: string, copy: string | null): string | null {
  if (!copy) return null;
  try {
    if (readFileSync(path).equals(readFileSync(copy))) {
      rmSync(copy);
      return null;
    }
  } catch {
    /* keep it */
  }
  return copy;
}

export async function connectHarness(id: HarnessId, m: ModelRecord, o: ConnectOptions): Promise<Connected> {
  const p = providerFor(m);
  const mcp = mcpEntry(o.cliPath, o.sys.env);
  const now = o.now ?? new Date();
  if (id === 'opencode') return connectOpenCode(p, o, now);
  if (id === 'hermes') return connectHermes(p, mcp, o, now);
  return connectOpenClaw(p, mcp, o, now);
}

async function connectOpenCode(p: ModelProvider, o: ConnectOptions, now: Date): Promise<Connected> {
  const path = o.opencodeConfig;
  let config: Json = {};
  if (existsSync(path)) {
    const text = readFileSync(path, 'utf8');
    if (/^\s*\/\/|\/\*/m.test(text)) throw new Error(`${path} has comments, which this does not rewrite: run \`local-browser-agent install\` for what to add by hand.`);
    config = parseJsonc(text) as Json;
  }
  const ref = `${p.providerId}/${p.modelId}`;
  const current = typeof config.model === 'string' ? config.model : '';
  const makeDefault = await decideDefault('OpenCode', current, ref, o);
  const withServer = applyInstall(config, serverEntry(o.cliPath), null);
  const withModel = applyModelConfig(withServer.config, p, makeDefault);
  const changes = [...withServer.changes, ...withModel.changes];
  let copy: string | null = null;
  if (changes.length) {
    mkdirSync(join(path, '..'), { recursive: true });
    copy = backupOpenCode(path, now);
    writeConfig(path, withModel.config);
  }
  const v1 = !!o.opencodeVersion && Number(o.opencodeVersion.split('.')[0]) < 2;
  // OpenCode 2.x keeps a background service, which reads the config when it starts: after a change, or for a model
  // that is not the default, this run gets a private server (--standalone) with the model as its default for this
  // run only (OPENCODE_CONFIG_CONTENT), as t-qwen4-windows' launcher does for the service. Other windows are not cut
  // off. OpenCode 1.x has no service and takes -m.
  const run = v1 ? ['opencode', ...(makeDefault ? [] : ['-m', ref])] : ['opencode', ...(changes.length || !makeDefault ? ['--standalone'] : [])];
  return {
    run,
    ...(!v1 && !makeDefault ? { env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: ref }) } } : {}),
    changes,
    backup: copy,
    config: path,
    opencode: { addedProvider: withModel.addedProvider, ...(withModel.previousModel !== undefined ? { previousModel: withModel.previousModel } : {}) },
  };
}

/** Single-quoted YAML for `hermes config set` values. */
const yq = (s: string) => `'${s.replace(/'/g, "''")}'`;

async function connectHermes(p: ModelProvider, mcp: McpEntry, o: ConnectOptions, now: Date): Promise<Connected> {
  const { sys } = o;
  const hermes = (args: string[]) => runApp(sys, 'hermes', args, { timeoutMs: 60_000 });
  let current = lastLine(hermes(['config', 'get', 'model.default']).stdout);
  if (/^(none|null|not set)$|not found|error/i.test(current)) current = '';
  let prefix: string[] = [];
  let profile: string | undefined;
  if (!o.fresh && !(await decideDefault('Hermes', current, p.modelId, o))) {
    profile = p.providerId;
    const list = hermes(['profile', 'list']).stdout;
    if (!new RegExp(`\\b${profile}\\b`).test(list)) {
      const r = hermes(['profile', 'create', profile, '--no-alias', '--description', `${p.modelName} on this PC, with nanobrowser`]);
      if (r.status !== 0) throw new Error(`Could not create the Hermes profile '${profile}': ${r.stderr || r.stdout}`);
    }
    prefix = ['-p', profile];
  }
  const cfg = lastLine(hermes([...prefix, 'config', 'path']).stdout);
  const copy = cfg ? copyBackup(cfg, now) : null;
  const pl = plan(p.context);
  // Provider lmstudio with an explicit context_length: Hermes refuses a window under 64K from its other local
  // providers (connect.ps1). base_url after provider: setting the provider clears it.
  const settings: [string, string][] = [
    ['model.default', p.modelId],
    ['model.provider', 'lmstudio'],
    ['model.base_url', p.baseUrl],
    ['model.context_length', String(pl.ctx)],
    ['compression.enabled', 'true'],
    ['compression.threshold_tokens', String(pl.compactAt)],
    ['auxiliary.compression.context_length', String(Math.min(pl.ctx, 65_536))],
    ['mcp_servers.nanobrowser.command', mcp.command],
    ['mcp_servers.nanobrowser.args', `[${mcp.args.map(yq).join(', ')}]`],
  ];
  if (mcp.env) settings.push(['mcp_servers.nanobrowser.env', `{${Object.entries(mcp.env).map(([k, v]) => `${yq(k)}: ${yq(v)}`).join(', ')}}`]);
  for (const [key, value] of settings) {
    const r = hermes([...prefix, 'config', 'set', key, value]);
    if (r.status !== 0) throw new Error(`hermes config set ${key} failed: ${(r.stderr || r.stdout).trim()}`);
  }
  const kept = cfg ? keepBackup(cfg, copy) : null;
  return {
    run: ['hermes', ...prefix],
    changes: kept || !copy ? [`set ${p.modelId} at ${p.baseUrl} (${pl.ctx} tokens) and the nanobrowser MCP server${profile ? ` in the profile '${profile}'` : ''}`] : [],
    backup: kept,
    ...(cfg ? { config: cfg } : {}),
    ...(profile ? { profile } : {}),
  };
}

async function connectOpenClaw(p: ModelProvider, mcp: McpEntry, o: ConnectOptions, now: Date): Promise<Connected> {
  const { sys } = o;
  const claw = (args: string[]) => runApp(sys, 'openclaw', args, { timeoutMs: 120_000 });
  const cfg = lastLine(claw(['config', 'file']).stdout);
  let current = lastLine(claw(['config', 'get', 'agents.defaults.model.primary']).stdout);
  if (/not found|undefined|no value|unset|error|^null$/i.test(current)) current = '';
  const ref = `${p.providerId}/${p.modelId}`;
  const pl = plan(p.context);
  const defaults: Json = { compaction: { enabled: true, notifyUser: true, keepRecentTokens: 4000 } };
  const makeDefault = await decideDefault('OpenClaw', current, ref, o);
  if (makeDefault) defaults.model = { primary: ref };
  const patch = {
    models: {
      mode: 'merge',
      providers: {
        [p.providerId]: {
          baseUrl: p.baseUrl,
          apiKey: p.apiKey ?? 'none',
          api: 'openai-completions',
          timeoutSeconds: 600,
          models: [
            {
              id: p.modelId,
              name: `${p.modelName} (local)`,
              contextWindow: pl.ctx,
              // OpenClaw's own token count runs 10-30% above the server's: this keeps it under the window.
              contextTokens: Math.floor(pl.ctx * 0.71),
              maxTokens: pl.output,
              reasoning: p.reasoning,
              input: p.images ? ['text', 'image'] : ['text'],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ],
        },
      },
    },
    agents: { defaults },
    update: { checkOnStart: false },
    // For this provider only (the user's other models keep their tools): OpenClaw's `coding` tool profile, which
    // includes MCP servers and leaves out most of its catalogue (a 41K-token prompt otherwise, on a 64K model), and
    // without OpenClaw's own browser tool, which the model took instead of nanobrowser's (and which OpenClaw's
    // policy blocks for local pages; the model even turned browser.enabled back on).
    tools: { byProvider: { [p.providerId]: { profile: 'coding', deny: ['browser'] } } },
    mcp: { servers: { nanobrowser: { command: mcp.command, args: mcp.args, ...(mcp.env ? { env: mcp.env } : {}) } } },
  };
  const tmpDir = mkdtempSync(join(tmpdir(), 'lba-openclaw-'));
  const tmp = join(tmpDir, 'patch.json');
  writeFileSync(tmp, JSON.stringify(patch, null, 2), { mode: 0o600 });
  const copy = cfg ? copyBackup(cfg, now) : null;
  const r = claw(['config', 'patch', '--file', tmp]);
  rmSync(tmpDir, { recursive: true, force: true });
  if (r.status !== 0) throw new Error(`openclaw config patch failed: ${(r.stderr || r.stdout).trim()}`);
  const kept = cfg ? keepBackup(cfg, copy) : null;
  return {
    run: ['openclaw', 'tui', '--local'],
    changes:
      kept || !copy
        ? [
            `set ${ref} (${pl.ctx} tokens)${makeDefault ? ' as the default model' : ''} and the nanobrowser MCP server`,
            `for ${p.providerId} only: the coding tool profile without OpenClaw's own browser (tools.byProvider.${p.providerId})`,
          ]
        : [],
    backup: kept,
    ...(cfg ? { config: cfg } : {}),
  };
}

/** What `uninstall` removes from each app it set up: the nanobrowser server (the model's settings are left). */
export function disconnectHarness(id: HarnessId, sys: Sys, profile?: string): string | null {
  if (id === 'hermes') {
    const r = runApp(sys, 'hermes', [...(profile ? ['-p', profile] : []), 'config', 'unset', 'mcp_servers.nanobrowser']);
    return r.status === 0 ? `Hermes: removed the nanobrowser MCP server${profile ? ` (profile '${profile}': \`hermes profile delete ${profile}\` removes it)` : ''}` : null;
  }
  if (id === 'openclaw') {
    const r = runApp(sys, 'openclaw', ['config', 'unset', 'mcp.servers.nanobrowser']);
    return r.status === 0 ? 'OpenClaw: removed the nanobrowser MCP server' : null;
  }
  return null; // OpenCode: uninstall's own step
}

export const HARNESS_TITLES = Object.fromEntries(Object.values(HARNESSES).map((h) => [h.id, h.title])) as Record<HarnessId, string>;
