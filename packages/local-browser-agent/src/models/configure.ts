// The model step of `install` and `model use`: the question (or --model), the setup of the chosen model, and what it
// changes in OpenCode's config. nanobrowser's own agent gets the same model at the next `launch` (launch/model.ts).
import { MODELS, parseChoice, type Choice, type ManagedModel } from './catalog.js';
import { describeHardware, detectGpus } from './hardware.js';
import {
  baseUrlFor,
  prepare,
  readServerState,
  serverInfo,
  startServer,
  stopServer,
  type StartOptions,
} from './setup.js';
import type { Sys } from './sys.js';
import { applyModelConfig, type ModelProvider } from '../install/opencode.js';

type Json = Record<string, unknown>;

/** What the install record keeps about the model: what to start, and what to undo. */
export interface ModelRecord {
  choice: ManagedModel | 'url';
  providerId: string;
  providerName: string;
  modelId: string;
  baseUrl: string;
  apiKey?: string;
  /** Context per slot, as the server reported it (or as assumed when it was not started). */
  context: number;
  images: boolean;
  /** How `launch` and `model start` start it again (managed models). */
  start?: StartOptions;
  /** OpenCode's default model before this package first changed it (null: there was none). */
  previousModel?: string | null;
  /** Providers this package added to OpenCode's config, for `uninstall`. */
  addedProviders: string[];
}

export interface ModelFlags {
  model?: string;
  'model-id'?: string;
  'api-key'?: string;
  server?: string;
  gpu?: string;
  port?: string;
  'model-file'?: string;
  mmproj?: string;
  'model-dir'?: string;
  'tqwen4-dir'?: string;
  context?: string;
  'keep-default'?: boolean;
  'no-start'?: boolean;
}

/** The model options `install` and `model use` take, for parseArgs. */
export const MODEL_OPTIONS = {
  model: { type: 'string' },
  'model-id': { type: 'string' },
  'api-key': { type: 'string' },
  server: { type: 'string' },
  gpu: { type: 'string' },
  port: { type: 'string' },
  'model-file': { type: 'string' },
  mmproj: { type: 'string' },
  'model-dir': { type: 'string' },
  'tqwen4-dir': { type: 'string' },
  context: { type: 'string' },
  'keep-default': { type: 'boolean' },
  'no-start': { type: 'boolean' },
} as const;

export const MODEL_USAGE = `Model options (install, model use):
  --model t-inkling|t-qwen4|none|<url>  T-Inkling 2 Mini Prime (recommended), T-Qwen4 35B-A3B, none, or the address of
                                        an OpenAI-compatible server you run (with --model-id <id> if it has several)
  --server <path>                       an existing llama-server of the model's fork (skips its download or build)
  --model-file <gguf> --mmproj <gguf>   T-Inkling: model files you already have
  --model-dir <dir>                     T-Qwen4: a folder with both model files
  --tqwen4-dir <dir>                    T-Qwen4 on Windows: your t-qwen4-windows folder (scripts, models, runner)
  --gpu <n> --port <n> --context <n>    GPU (nvidia-smi index), port (8080 T-Inkling, 8070 T-Qwen4), context
  --keep-default                        don't make it OpenCode's default model
  --no-start                            download and configure, but don't start the server`;

/** Parses "64k", "65536". */
export function parseContext(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const m = /^(\d+)\s*(k?)$/i.exec(v.trim());
  if (!m) throw new Error(`--context: expected a number of tokens such as 65536 or 64k, not ${v}`);
  return Number(m[1]) * (m[2] ? 1024 : 1);
}

export type Ask = (question: string) => Promise<string>;

/** The install question: the options with their sizes and needs, and this machine's GPUs and RAM. */
export async function askChoice(ask: Ask, sys: Sys, out: (line: string) => void): Promise<Choice> {
  out('');
  out('Which model should OpenCode and nanobrowser\'s own agent use? This machine:');
  for (const line of describeHardware(detectGpus(sys), sys.memory())) out(`  ${line}`);
  out('');
  const managed: ManagedModel[] = ['t-inkling', 't-qwen4'];
  managed.forEach((id, i) => {
    out(`  ${i + 1}. ${MODELS[id].name}${id === 't-inkling' ? ' (recommended)' : ''}`);
    for (const line of MODELS[id].about) out(`     ${line}`);
  });
  out('  3. A server you already run (LM Studio, Ollama, Strata, llama-server…): you give its address');
  out("  4. None for now: OpenCode's model stays as it is (later: local-browser-agent model use <name>)");
  out('');
  for (;;) {
    const a = (await ask('Choose 1-4 [1]: ')).trim();
    if (a === '' || a === '1') return 't-inkling';
    if (a === '2') return 't-qwen4';
    if (a === '4') return 'none';
    if (a === '3') {
      const url = (await ask('Its address (for example http://127.0.0.1:1234/v1): ')).trim();
      const c = parseChoice(url);
      if (c && typeof c === 'object') return c;
      out('That is not an http(s) address.');
      continue;
    }
    const c = parseChoice(a);
    if (c) return c;
  }
}

export interface ConfigureResult {
  record: ModelRecord;
  config: Json;
  changes: string[];
}

function startOptions(model: ManagedModel, f: ModelFlags): StartOptions {
  const port = f.port ? Number(f.port) : MODELS[model].port;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`--port: ${f.port} is not a port`);
  const context = parseContext(f.context);
  return {
    port,
    ...(f.gpu !== undefined ? { gpu: f.gpu } : {}),
    ...(f.server ? { server: f.server } : {}),
    ...(f['model-file'] ? { modelFile: f['model-file'] } : {}),
    ...(f.mmproj ? { mmproj: f.mmproj } : {}),
    ...(f['model-dir'] ? { modelDir: f['model-dir'] } : {}),
    ...(f['tqwen4-dir'] ? { root: f['tqwen4-dir'] } : {}),
    ...(context ? { context } : {}),
  };
}

/**
 * Sets the chosen model up (download, start, read back) and puts it into OpenCode's config. Returns null for none.
 * A different model's server that this package started is stopped first: two rarely fit on one GPU.
 */
export async function configureModel(
  choice: Choice,
  flags: ModelFlags,
  ctx: {
    stateDir: string;
    config: Json;
    previous: ModelRecord | undefined;
    sys: Sys;
    ask?: Ask;
  },
): Promise<ConfigureResult | null> {
  const { sys } = ctx;
  if (choice === 'none') return null;
  let provider: ModelProvider;
  let start: StartOptions | undefined;
  if (typeof choice === 'object') {
    const baseUrl = choice.url.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1';
    const info = await serverInfo(baseUrl, sys.fetch, flags['api-key']);
    if (!info) throw new Error(`No OpenAI-compatible server answers at ${baseUrl} (GET /v1/models). Start it, then run this again.`);
    let modelId = flags['model-id'];
    if (!modelId) {
      if (info.models.length === 1) modelId = info.models[0];
      else if (info.models.length > 1 && ctx.ask) {
        info.models.forEach((m, i) => sys.log(`  ${i + 1}. ${m}`));
        const a = (await ctx.ask(`Which model (1-${info.models.length}) [1]: `)).trim() || '1';
        modelId = info.models[Number(a) - 1] ?? info.models.find((m) => m === a);
      }
    }
    if (!modelId) {
      throw new Error(`${baseUrl} lists ${info.models.join(', ') || 'no models'}: choose one with --model-id <id>.`);
    }
    const context = parseContext(flags.context) ?? info.context;
    if (!context) sys.log(`${baseUrl} does not say its context: assuming 32768 tokens (give --context to set it).`);
    provider = {
      providerId: 'local-server',
      providerName: `Local server (${new URL(baseUrl).host})`,
      modelId,
      modelName: modelId,
      baseUrl,
      ...(flags['api-key'] ? { apiKey: flags['api-key'] } : {}),
      context: context ?? 32_768,
      images: info.images ?? false,
      reasoning: false,
    };
  } else {
    const info = MODELS[choice];
    start = startOptions(choice, flags);
    const running = readServerState(ctx.stateDir);
    if (running && running.model !== choice) {
      const stopped = stopServer(ctx.stateDir, sys);
      if (stopped) sys.log(`${stopped} One model's server at a time.`);
    }
    await prepare(choice, start, ctx.stateDir, sys);
    const baseUrl = baseUrlFor(start.port);
    let served: Awaited<ReturnType<typeof serverInfo>> = null;
    if (!flags['no-start']) {
      await startServer(choice, start, ctx.stateDir, sys);
      served = await serverInfo(baseUrl, sys.fetch);
    }
    const context = served?.context ?? start.context ?? (choice === 't-inkling' ? 65_536 : 98_304);
    provider = {
      providerId: info.providerId,
      providerName: info.providerName,
      modelId: info.modelId,
      modelName: info.name,
      baseUrl,
      context,
      images: served?.images ?? info.images,
      reasoning: true,
    };
  }
  const ref = `${provider.providerId}/${provider.modelId}`;
  const current = typeof ctx.config.model === 'string' ? ctx.config.model : null;
  const ours = ctx.previous ? `${ctx.previous.providerId}/${ctx.previous.modelId}` : null;
  let makeDefault = !flags['keep-default'];
  if (makeDefault && ctx.ask && current && current !== ref && current !== ours) {
    const a = (await ctx.ask(`OpenCode's default model is ${current}. Make ${ref} the default instead? [Y/n] `)).trim();
    makeDefault = !/^n/i.test(a);
  }
  const applied = applyModelConfig(ctx.config, provider, makeDefault);
  const added = new Set(ctx.previous?.addedProviders ?? []);
  if (applied.addedProvider) added.add(provider.providerId);
  const record: ModelRecord = {
    choice: typeof choice === 'object' ? 'url' : choice,
    providerId: provider.providerId,
    providerName: provider.providerName,
    modelId: provider.modelId,
    baseUrl: provider.baseUrl,
    ...(provider.apiKey ? { apiKey: provider.apiKey } : {}),
    context: provider.context,
    images: provider.images,
    ...(start ? { start } : {}),
    // The user's own default from before the first change, kept across switches.
    ...(ctx.previous && ctx.previous.previousModel !== undefined
      ? { previousModel: ctx.previous.previousModel }
      : applied.previousModel !== undefined
        ? { previousModel: applied.previousModel }
        : {}),
    addedProviders: [...added],
  };
  return { record, config: applied.config, changes: applied.changes };
}
