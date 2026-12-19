// `doctor`: what is set up and what is missing, each with the fix. The checks on OpenCode's configuration are pure;
// the ones that ask a server take a fetch function, so tests give them a fake one.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type Level = 'ok' | 'warn' | 'fail' | 'info';

export interface Check {
  name: string;
  level: Level;
  detail: string;
  fix?: string;
}

export type Fetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);

/** OpenCode's global config file: OPENCODE_CONFIG, else ~/.config/opencode/opencode.json (or .jsonc). */
export function opencodeConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.OPENCODE_CONFIG) return env.OPENCODE_CONFIG;
  const dir = join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode');
  const json = join(dir, 'opencode.json');
  const jsonc = join(dir, 'opencode.jsonc');
  return existsSync(json) || !existsSync(jsonc) ? json : jsonc;
}

/** JSON with // and /* comments and trailing commas, as OpenCode accepts. Strings are left alone. */
export function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

export function readOpenCodeConfig(path: string): { config: Json | null; error?: string } {
  if (!existsSync(path)) return { config: null, error: 'not found' };
  try {
    return { config: obj(parseJsonc(readFileSync(path, 'utf8'))) };
  } catch (e) {
    return { config: null, error: (e as Error).message };
  }
}

/** The MCP servers: OpenCode 2.5 keeps them under mcp.servers, earlier versions under mcp. */
export function mcpServers(config: Json): Json {
  const mcp = obj(config.mcp) ?? {};
  return obj(mcp.servers) ?? mcp;
}

/** The checks on OpenCode's configuration: the nanobrowser server and the browser agent. */
export function openCodeChecks(config: Json | null, path: string, error?: string): Check[] {
  if (!config) {
    return [
      {
        name: 'OpenCode config',
        level: 'fail',
        detail: `${path}: ${error ?? 'unreadable'}`,
        fix: 'Run `local-browser-agent install`, or install OpenCode first.',
      },
    ];
  }
  const checks: Check[] = [];
  const servers = mcpServers(config);
  const server = obj(servers.nanobrowser);
  if (!server) {
    checks.push({
      name: 'OpenCode MCP server',
      level: 'fail',
      detail: `no "nanobrowser" server in ${path}`,
      fix: 'Run `local-browser-agent install`.',
    });
  } else {
    const command = Array.isArray(server.command) ? server.command.map(String) : [];
    checks.push({ name: 'OpenCode MCP server', level: 'ok', detail: `nanobrowser: ${command.join(' ')}` });
    if (server.enabled === false) {
      checks.push({ name: 'OpenCode MCP server', level: 'fail', detail: 'nanobrowser is disabled', fix: 'Set "enabled": true.' });
    }
    if (server.codemode !== false) {
      checks.push({
        name: 'Code Mode',
        level: 'warn',
        detail: 'on for nanobrowser: the model writes JavaScript to call the tools, and local models often get it wrong',
        fix: 'Set "codemode": false on the nanobrowser server (`local-browser-agent install` does).',
      });
    }
    // The package is not published on npm: a command that fetches it by name would run whatever has that name.
    if (command.includes('npx') && command.some((part) => /^local-browser-agent(@|$)/.test(part))) {
      checks.push({
        name: 'Server command',
        level: 'fail',
        detail: '`npx local-browser-agent` fetches a package from npm by name; this one is not published there',
        fix: 'Run `local-browser-agent install`: it registers the server by the path of this installed copy.',
      });
    }
  }
  if (obj(servers.browser)) {
    checks.push({
      name: 'Server name',
      level: 'warn',
      detail: 'a server named "browser": OpenCode reserves tool names in that namespace and hides some tools',
      fix: 'Register it as "nanobrowser" and remove "browser".',
    });
  }
  const agents = obj(config.agents) ?? obj(config.agent) ?? {};
  checks.push(
    obj(agents.browser)
      ? { name: 'Browser agent', level: 'ok', detail: 'the "browser" agent is set up' }
      : {
          name: 'Browser agent',
          level: 'warn',
          detail: 'no "browser" agent: the default agent may reach for webfetch or the shell instead of the browser',
          fix: 'Run `local-browser-agent install`, or add the agent from templates/opencode-browser-agent.json.',
        },
  );
  return checks;
}

export interface ModelTarget {
  providerId: string;
  modelId: string;
  baseUrl: string;
  apiKey?: string;
  declaredContext?: number;
}

/** OpenCode's default model, "provider/model" (the model id may itself contain a slash), and its provider's address. */
export function defaultModel(config: Json): ModelTarget | null {
  const ref = typeof config.model === 'string' ? config.model : '';
  const at = ref.indexOf('/');
  if (at <= 0) return null;
  const providerId = ref.slice(0, at);
  const modelId = ref.slice(at + 1);
  const providers = obj(config.providers) ?? obj(config.provider) ?? {};
  const provider = obj(providers[providerId]);
  if (!provider) return null;
  const settings = obj(provider.settings) ?? obj(provider.options) ?? {};
  const baseUrl = typeof settings.baseURL === 'string' ? settings.baseURL : '';
  if (!baseUrl) return null;
  const model = obj(obj(provider.models)?.[modelId]);
  const limit = obj(model?.limit);
  const apiKey = typeof settings.apiKey === 'string' && !settings.apiKey.startsWith('{') ? settings.apiKey : undefined;
  return {
    providerId,
    modelId,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    ...(apiKey ? { apiKey } : {}),
    ...(typeof limit?.context === 'number' ? { declaredContext: limit.context } : {}),
  };
}

async function getJson(fetch: Fetch, url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(5_000) });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    /* not JSON */
  }
  return { status: response.status, body };
}

/** The model OpenCode uses: the server answers, lists the model, and its context matches the one declared. */
export async function modelChecks(target: ModelTarget | null, fetch: Fetch): Promise<Check[]> {
  if (!target) {
    return [
      {
        name: 'Model',
        level: 'warn',
        detail: 'OpenCode has no default model with a provider address in its config (a built-in provider, or none)',
      },
    ];
  }
  const name = `Model ${target.providerId}/${target.modelId}`;
  let listed: { status: number; body: unknown };
  try {
    listed = await getJson(fetch, `${target.baseUrl}/models`, target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {});
  } catch (e) {
    return [
      {
        name,
        level: 'fail',
        detail: `${target.baseUrl} does not answer (${(e as Error).message})`,
        fix:
          'Start the model server (Strata: `strata runtime start --profile <profile>`; LM Studio: `lms server start`; ' +
          "T-Inkling: the fork's llama-server, as in docs/models.md).",
      },
    ];
  }
  if (listed.status === 401 || listed.status === 403) {
    return [{ name, level: 'fail', detail: `${target.baseUrl} refused the key (${listed.status})`, fix: 'Check the provider apiKey.' }];
  }
  const data = Array.isArray(obj(listed.body)?.data) ? (obj(listed.body)!.data as unknown[]) : [];
  let entry = data.map(obj).find((m) => m?.id === target.modelId) ?? null;
  const checks: Check[] = [];
  // Some servers answer to a name they do not list (Strata's "strata"): one token says whether this one does.
  if (!entry && (await answersTo(fetch, target))) {
    checks.push({ name, level: 'ok', detail: `${target.baseUrl} answers to it (not listed by that name)` });
    if (data.length !== 1) return checks;
    entry = obj(data[0]);
  }
  if (!entry) {
    checks.push({
      name,
      level: 'fail',
      detail: `${target.baseUrl} answers but does not list ${target.modelId} (${data.map((m) => obj(m)?.id).filter(Boolean).join(', ') || 'no models'})`,
      fix: 'Load the model in the server, or set OpenCode\'s "model" to one it lists.',
    });
    return checks;
  }
  if (!checks.length) checks.push({ name, level: 'ok', detail: `${target.baseUrl} lists it` });
  // llama.cpp's server (T-Inkling's, for one) states its context per slot on /props, not in the model list.
  const llama = entry.owned_by === 'llamacpp' ? await llamaCppChecks(fetch, target) : null;
  const served =
    llama?.slotContext ??
    [entry.max_model_len, entry.context_length, entry.max_context_length].find(
      (n): n is number => typeof n === 'number' && n > 0,
    );
  if (served && target.declaredContext && served !== target.declaredContext) {
    checks.push({
      name: 'Context window',
      level: 'warn',
      detail: `declared ${target.declaredContext}, the server runs ${served}`,
      fix:
        target.declaredContext < served
          ? 'Raise limit.context to the server\'s: a smaller one makes OpenCode compact on almost every page read.'
          : 'Lower limit.context to the server\'s, or load the model with a larger context.',
    });
  } else if (served && target.declaredContext) {
    checks.push({ name: 'Context window', level: 'ok', detail: `${served} tokens, as declared` });
  }
  if (llama) checks.push(...llama.checks);
  // Strata reports what it serves on /health, images included.
  if (entry.owned_by === 'strata') {
    try {
      const health = obj((await getJson(fetch, `${target.baseUrl.replace(/\/v1$/, '')}/health`)).body);
      if (health && health.images === false) {
        checks.push({
          name: 'Images',
          level: 'info',
          detail: 'Strata serves no images: screenshots reach the model as text only',
          fix: 'Launch with `--vision on` to let the model see screenshots.',
        });
      } else if (health?.images === true) checks.push({ name: 'Images', level: 'ok', detail: 'Strata serves images' });
    } catch {
      /* /health is optional */
    }
  }
  return checks;
}

/** T-Inkling's sampling settings (its model card): llama.cpp's server uses them for requests that set none. */
export const T_INKLING_SAMPLING = { temperature: 0.6, top_p: 1, top_k: 0, min_p: 0 } as const;

/** T-Qwen4's sampling settings, as benchmarked (its model card). */
export const T_QWEN4_SAMPLING = { temperature: 1, top_p: 0.95, top_k: 20, min_p: 0 } as const;

/**
 * A llama.cpp server (`llama-server`, as T-Inkling runs on TernaryNet's fork): its context per slot and its slots,
 * images (`--mmproj`), tool calls (`--jinja`) and, for T-Inkling, the context agents need and its sampling settings.
 */
async function llamaCppChecks(fetch: Fetch, target: ModelTarget): Promise<{ slotContext?: number; checks: Check[] }> {
  const root = target.baseUrl.replace(/\/v1$/, '');
  const checks: Check[] = [];
  let props: Json | null = null;
  try {
    props = obj((await getJson(fetch, `${root}/props`)).body);
  } catch {
    /* an older server, or a proxy in front of it */
  }
  const settings = obj(props?.default_generation_settings);
  const slotContext = typeof settings?.n_ctx === 'number' && settings.n_ctx > 0 ? settings.n_ctx : undefined;
  const slots = typeof props?.total_slots === 'number' ? props.total_slots : undefined;
  const inkling = /inkling/i.test(target.modelId) || /inkling/i.test(String(props?.model_path ?? ''));
  const qwen4 = /t-qwen4/i.test(target.modelId) || /t-qwen4/i.test(String(props?.model_path ?? ''));
  const known = inkling
    ? { name: 'T-Inkling', sampling: T_INKLING_SAMPLING, flags: '--temp 0.6 --top-p 1.0 --top-k 0 --min-p 0.0' }
    : qwen4
      ? { name: 'T-Qwen4', sampling: T_QWEN4_SAMPLING, flags: '--temp 1.0 --top-p 0.95 --top-k 20 --min-p 0' }
      : null;
  if (slots && slots > 1 && slotContext) {
    checks.push({
      name: 'Slots',
      level: 'info',
      detail: `${slots} slots of ${slotContext} tokens each (-c is shared by -np): each conversation gets one slot`,
    });
  }
  if (known && slotContext && slotContext < 32_768) {
    checks.push({
      name: 'Context window',
      level: 'warn',
      detail: `${slotContext} tokens per slot: OpenCode's prompt and the browser tools alone take about 15K`,
      fix: inkling
        ? 'Serve T-Inkling with at least 32K per slot: -c 65536 -np 1 (64K, as its card advises for agents) or -c 65536 -np 2.'
        : 'Serve T-Qwen4 with at least 32K per slot (start.ps1 and `model start` size it to the GPU: close other GPU programs).',
    });
  }
  const modalities = obj(props?.modalities);
  if (modalities?.vision === true) checks.push({ name: 'Images', level: 'ok', detail: 'the server reads images (--mmproj)' });
  else if (modalities?.vision === false && qwen4) {
    checks.push({ name: 'Images', level: 'info', detail: 'T-Qwen4 is text only: screenshots reach it as text (the page text works)' });
  } else if (modalities?.vision === false) {
    checks.push({
      name: 'Images',
      level: 'info',
      detail: 'no image adapter loaded: screenshots reach the model as text only',
      fix: inkling
        ? 'Add --mmproj mmproj-Inkling-2-Mini-Q8_0.gguf (about 0.35 GB more) to let the model see screenshots.'
        : 'Load the model\'s --mmproj file to let it see screenshots.',
    });
  }
  // Tool calls need --jinja: without it, a request with tools fails at once ("tools param requires --jinja flag"),
  // before any token is generated.
  try {
    const response = await fetch(`${target.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: target.modelId,
        messages: [{ role: 'user', content: 'ok' }],
        tools: [{ type: 'function', function: { name: 'noop', parameters: { type: 'object', properties: {} } } }],
        max_tokens: 1,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      let message = '';
      try {
        message = String(obj(obj(await response.json())?.error)?.message ?? '');
      } catch {
        /* not JSON */
      }
      if (/jinja/i.test(message)) {
        checks.push({
          name: 'Tool calls',
          level: 'fail',
          detail: 'the server refuses tools: it was started without --jinja',
          fix: 'Start llama-server with --jinja; the browser tools are tool calls.',
        });
      }
    } else checks.push({ name: 'Tool calls', level: 'ok', detail: 'the server takes tools (--jinja)' });
  } catch {
    /* answered above; a timeout here says nothing about tools */
  }
  const params = obj(settings?.params);
  if (known && params) {
    const sampling: Record<string, number> = known.sampling;
    const off = Object.keys(sampling).filter(
      (key) => typeof params[key] === 'number' && Math.abs((params[key] as number) - sampling[key]!) > 1e-3,
    );
    if (off.length) {
      checks.push({
        name: 'Sampling',
        level: 'info',
        detail: `the server's defaults differ from ${known.name}'s tested settings (${off.map((k) => `${k} ${String(params[k])}`).join(', ')})`,
        fix: `Start it with ${known.flags}, as its run scripts do.`,
      });
    }
  }
  return { ...(slotContext ? { slotContext } : {}), checks };
}

/** Whether the server generates for this model name: a one-token request. */
async function answersTo(fetch: Fetch, target: ModelTarget): Promise<boolean> {
  try {
    const response = await fetch(`${target.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: target.modelId, messages: [{ role: 'user', content: 'ok' }], max_tokens: 1 }),
      signal: AbortSignal.timeout(30_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Ollama answers a browser extension only when OLLAMA_ORIGINS allows its origin: nanobrowser's own agent fails with 403
 * otherwise. Asked with the paired extension's origin.
 */
export async function ollamaOriginCheck(baseUrl: string, extensionId: string | undefined, fetch: Fetch): Promise<Check | null> {
  if (!extensionId) return null;
  const root = baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
  let status: number;
  try {
    status = (await getJson(fetch, `${root}/api/version`, { Origin: `chrome-extension://${extensionId}` })).status;
  } catch {
    return null;
  }
  if (status === 403) {
    return {
      name: 'Ollama and nanobrowser',
      level: 'warn',
      detail: `Ollama at ${root} refuses the paired extension (403): nanobrowser's own agent cannot use it`,
      fix: `Set OLLAMA_ORIGINS to chrome-extension://${extensionId}, then quit Ollama and start it again.`,
    };
  }
  return status < 400 ? { name: 'Ollama and nanobrowser', level: 'ok', detail: `Ollama at ${root} accepts the paired extension` } : null;
}

/** Ollama addresses among OpenCode's providers. */
export function ollamaUrls(config: Json): string[] {
  const providers = obj(config.providers) ?? obj(config.provider) ?? {};
  const urls = new Set<string>();
  for (const [id, value] of Object.entries(providers)) {
    const settings = obj(obj(value)?.settings) ?? obj(obj(value)?.options) ?? {};
    const url = typeof settings.baseURL === 'string' ? settings.baseURL : '';
    if (url && (id === 'ollama' || /:11434(\/|$)/.test(url))) urls.add(url);
  }
  return [...urls];
}

export function formatChecks(checks: Check[]): string {
  const mark: Record<Level, string> = { ok: ' ok ', warn: 'warn', fail: 'FAIL', info: 'info' };
  return checks
    .map((c) => `[${mark[c.level]}] ${c.name}: ${c.detail}${c.fix && c.level !== 'ok' ? `\n       → ${c.fix}` : ''}`)
    .join('\n');
}

/** The model `install` set up: its server answers, and OpenCode's default model is it. */
export async function localModelChecks(
  model: { choice: string; providerId: string; modelId: string; baseUrl: string; start?: unknown },
  openCodeDefault: string | null,
  fetch: Fetch,
): Promise<Check[]> {
  const ref = `${model.providerId}/${model.modelId}`;
  const checks: Check[] = [];
  let answers = false;
  try {
    answers = (await fetch(`${model.baseUrl.replace(/\/v1$/, '')}/health`, { signal: AbortSignal.timeout(3_000) })).status === 200;
  } catch {
    /* not running */
  }
  checks.push(
    answers
      ? { name: 'Local model', level: 'ok', detail: `${ref} answers at ${model.baseUrl}` }
      : {
          name: 'Local model',
          level: 'warn',
          detail: `${ref} (set up by install) does not answer at ${model.baseUrl}`,
          fix: model.start
            ? '`local-browser-agent model start` starts it (`launch` does too); `model status` shows its log.'
            : 'Start that server; or set up another: `local-browser-agent model use <model>`.',
        },
  );
  if (openCodeDefault !== ref) {
    checks.push({
      name: 'Local model',
      level: 'info',
      detail: `OpenCode's default model is ${openCodeDefault ?? 'not set'}; nanobrowser's own agent gets ${ref} at launch`,
      fix: `To use it in OpenCode too: "model": "${ref}", or run opencode --model ${ref}.`,
    });
  }
  return checks;
}
