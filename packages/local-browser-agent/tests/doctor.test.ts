import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  defaultModel,
  modelChecks,
  ollamaOriginCheck,
  ollamaUrls,
  openCodeChecks,
  parseJsonc,
  type Fetch,
} from '../src/doctor/checks.js';

const good = {
  model: 'lmstudio/google/gemma-4-12b',
  providers: {
    lmstudio: {
      settings: { baseURL: 'http://127.0.0.1:1234/v1', apiKey: 'lm-studio' },
      models: { 'google/gemma-4-12b': { limit: { context: 32768 } } },
    },
    ollama: { settings: { baseURL: 'http://127.0.0.1:11434/v1' } },
  },
  mcp: { servers: { nanobrowser: { type: 'local', command: ['node', '/x/dist/cli.js', 'mcp'], codemode: false } } },
  agents: { browser: { mode: 'primary' } },
};

/** A fake server: each URL answers a status and a body; others reject as unreachable. */
function fakeFetch(routes: Record<string, { status: number; body?: unknown }>): Fetch & { seen: string[] } {
  const seen: string[] = [];
  const fn = (async (url: string, init?: { headers?: Record<string, string> }) => {
    seen.push(`${url}${init?.headers?.Origin ? ` origin=${init.headers.Origin}` : ''}`);
    const route = routes[url];
    if (!route) throw new Error('ECONNREFUSED');
    return { ok: route.status < 400, status: route.status, json: async () => route.body };
  }) as Fetch & { seen: string[] };
  fn.seen = seen;
  return fn;
}

describe('doctor: OpenCode config', () => {
  it('reads JSON with comments and trailing commas, leaving strings alone', () => {
    expect(parseJsonc('{ // note\n "a": "http://x//y", /* b */ "b": [1, 2,], }')).toEqual({ a: 'http://x//y', b: [1, 2] });
  });

  it('passes a complete setup', () => {
    expect(openCodeChecks(good, 'opencode.json').map((c) => c.level)).toEqual(['ok', 'ok']);
  });

  it('flags a missing server, Code Mode, an npx command by name, the "browser" name and a missing agent', () => {
    expect(openCodeChecks({ mcp: {} }, 'p')[0]).toMatchObject({ level: 'fail', name: 'OpenCode MCP server' });
    const risky = {
      mcp: {
        servers: {
          nanobrowser: { command: ['npx', '-y', 'local-browser-agent', 'mcp'] },
          browser: { command: ['x'] },
        },
      },
    };
    const names = openCodeChecks(risky, 'p').filter((c) => c.level !== 'ok').map((c) => `${c.level} ${c.name}`);
    expect(names).toEqual(['warn Code Mode', 'fail Server command', 'warn Server name', 'warn Browser agent']);
  });

  it('reads OpenCode 2.4 configs (mcp without servers, provider.options)', () => {
    const old = {
      model: 'strata/qwen',
      provider: { strata: { options: { baseURL: 'http://127.0.0.1:8080/v1/' } } },
      mcp: { nanobrowser: { command: ['node', 'cli.js', 'mcp'], codemode: false } },
      agent: { browser: {} },
    };
    expect(openCodeChecks(old, 'p').every((c) => c.level === 'ok')).toBe(true);
    expect(defaultModel(old)).toEqual({ providerId: 'strata', modelId: 'qwen', baseUrl: 'http://127.0.0.1:8080/v1' });
  });

  it('takes the default model whose id has a slash, with its key and declared context', () => {
    expect(defaultModel(good)).toEqual({
      providerId: 'lmstudio',
      modelId: 'google/gemma-4-12b',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKey: 'lm-studio',
      declaredContext: 32768,
    });
    expect(ollamaUrls(good)).toEqual(['http://127.0.0.1:11434/v1']);
  });
});

describe('doctor: model server', () => {
  const target = defaultModel(good)!;

  it('says the server is down, with how to start it', async () => {
    const [check] = await modelChecks(target, fakeFetch({}));
    expect(check).toMatchObject({ level: 'fail', detail: expect.stringMatching(/does not answer/) });
  });

  it('passes a listed model, and warns when the declared context differs from the served one', async () => {
    const models = { status: 200, body: { data: [{ id: 'google/gemma-4-12b', context_length: 131072 }] } };
    const checks = await modelChecks(target, fakeFetch({ 'http://127.0.0.1:1234/v1/models': models }));
    expect(checks.map((c) => `${c.level} ${c.name}`)).toEqual(['ok Model lmstudio/google/gemma-4-12b', 'warn Context window']);
    expect(checks[1]!.fix).toMatch(/Raise limit.context/);
  });

  it('fails a model the server neither lists nor answers to', async () => {
    const models = { status: 200, body: { data: [{ id: 'other' }] } };
    const [check] = await modelChecks(target, fakeFetch({ 'http://127.0.0.1:1234/v1/models': models }));
    expect(check).toMatchObject({ level: 'fail', detail: expect.stringMatching(/does not list .* \(other\)/) });
  });

  it('accepts a name the server answers to without listing it, and reads Strata’s health', async () => {
    const strata = { providerId: 'strata', modelId: 'strata', baseUrl: 'http://127.0.0.1:8080/v1', declaredContext: 131072 };
    const fetch = fakeFetch({
      'http://127.0.0.1:8080/v1/models': {
        status: 200,
        body: { data: [{ id: 'qwen4', owned_by: 'strata', max_model_len: 131072 }] },
      },
      'http://127.0.0.1:8080/v1/chat/completions': { status: 200, body: {} },
      'http://127.0.0.1:8080/health': { status: 200, body: { images: false } },
    });
    const checks = await modelChecks(strata, fetch);
    expect(checks.map((c) => `${c.level} ${c.name}`)).toEqual([
      'ok Model strata/strata',
      'ok Context window',
      'info Images',
    ]);
  });
});

describe('doctor: T-Inkling on llama.cpp', () => {
  const tinkling = {
    providerId: 'tinkling',
    modelId: 't-inkling-2-mini-prime',
    baseUrl: 'http://127.0.0.1:8080/v1',
    declaredContext: 65536,
  };
  const listed = {
    status: 200,
    body: { data: [{ id: 't-inkling-2-mini-prime', owned_by: 'llamacpp', meta: { n_ctx: 65536, n_ctx_train: 1048576 } }] },
  };
  const props = (n_ctx: number, slots: number, vision: boolean, temperature = 0.6) => ({
    status: 200,
    body: {
      total_slots: slots,
      model_path: '/models/T-Inkling-2-Mini-Prime.gguf',
      modalities: { vision },
      default_generation_settings: { n_ctx, params: { temperature, top_p: 1, top_k: 0, min_p: 0 } },
    },
  });

  it('reads the provider template: T-Inkling as the default model, with its 64K context', () => {
    const template = JSON.parse(readFileSync(new URL('../templates/opencode-providers.json', import.meta.url), 'utf8'));
    expect(defaultModel({ ...template, model: 'tinkling/t-inkling-2-mini-prime' })).toEqual({
      providerId: 'tinkling',
      modelId: 't-inkling-2-mini-prime',
      baseUrl: 'http://127.0.0.1:8080/v1',
      apiKey: 'none',
      declaredContext: 65536,
    });
  });

  it('passes the tested setup: 64K per slot, images, tool calls', async () => {
    const fetch = fakeFetch({
      'http://127.0.0.1:8080/v1/models': listed,
      'http://127.0.0.1:8080/props': props(65536, 1, true),
      'http://127.0.0.1:8080/v1/chat/completions': { status: 200, body: {} },
    });
    const checks = await modelChecks(tinkling, fetch);
    expect(checks.map((c) => `${c.level} ${c.name}`)).toEqual([
      'ok Model tinkling/t-inkling-2-mini-prime',
      'ok Context window',
      'ok Images',
      'ok Tool calls',
    ]);
  });

  it('compares the context per slot, and flags a small one, no --jinja, no images and other sampling', async () => {
    const fetch = fakeFetch({
      'http://127.0.0.1:8080/v1/models': listed,
      'http://127.0.0.1:8080/props': props(16384, 4, false, 1),
      'http://127.0.0.1:8080/v1/chat/completions': {
        status: 500,
        body: { error: { code: 500, message: 'tools param requires --jinja flag' } },
      },
    });
    const checks = await modelChecks(tinkling, fetch);
    expect(checks.map((c) => `${c.level} ${c.name}`)).toEqual([
      'ok Model tinkling/t-inkling-2-mini-prime',
      'warn Context window',
      'info Slots',
      'warn Context window',
      'info Images',
      'fail Tool calls',
      'info Sampling',
    ]);
    expect(checks[1]!.detail).toBe('declared 65536, the server runs 16384');
    expect(checks[5]!.fix).toMatch(/--jinja/);
    expect(checks[6]!.detail).toMatch(/temperature 1/);
  });
});

describe('doctor: Ollama and the extension', () => {
  it('warns when Ollama refuses the paired extension, asking with its origin', async () => {
    const fetch = fakeFetch({ 'http://127.0.0.1:11434/api/version': { status: 403 } });
    const check = await ollamaOriginCheck('http://127.0.0.1:11434/v1', 'abcdefghijklmnopabcdefghijklmnop', fetch);
    expect(check).toMatchObject({ level: 'warn', fix: expect.stringMatching(/OLLAMA_ORIGINS to chrome-extension:\/\/abcd/) });
    expect(fetch.seen).toEqual(['http://127.0.0.1:11434/api/version origin=chrome-extension://abcdefghijklmnopabcdefghijklmnop']);
  });

  it('passes when it accepts, and says nothing without a pinned extension or a running Ollama', async () => {
    const fetch = fakeFetch({ 'http://127.0.0.1:11434/api/version': { status: 200, body: {} } });
    expect(await ollamaOriginCheck('http://127.0.0.1:11434/v1', 'a'.repeat(32), fetch)).toMatchObject({ level: 'ok' });
    expect(await ollamaOriginCheck('http://127.0.0.1:11434/v1', undefined, fetch)).toBeNull();
    expect(await ollamaOriginCheck('http://127.0.0.1:11434/v1', 'a'.repeat(32), fakeFetch({}))).toBeNull();
  });
});
