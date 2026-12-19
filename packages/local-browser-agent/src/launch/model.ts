// The model nanobrowser's own agent uses in a launched browser: the local model `install` set up (or OpenCode's
// default model), so the terminal and the side panel share one model. A default model the user chose in nanobrowser's
// Settings is kept; one this package set earlier is replaced when the choice changes (`model use`).
import type { ModelTarget } from '../doctor/checks.js';

export interface NanobrowserProvider {
  id: string;
  kind: 'openai-compatible' | 'ollama' | 'lmstudio';
  name: string;
  baseUrl: string;
  models: { name: string; overrides?: { contextWindow?: number; vision?: boolean } }[];
}

export interface NanobrowserModel {
  provider: NanobrowserProvider;
  apiKey?: string;
  defaultModel: { providerId: string; model: string };
  /** Provider ids this package sets up itself: a default model of theirs is this package's to replace. */
  managed: string[];
}

/** The providers `install --model` writes (T-Inkling, T-Qwen4, a server given by its address). */
export const MANAGED_PROVIDERS = ['tinkling', 'tqwen4', 'local-server'];

/**
 * nanobrowser's provider for a model server. The context and image support the server reports go in as the model's
 * overrides: nanobrowser does not read llama.cpp's /props, and without them it would assume a local model sees no
 * images (no screenshot tool) and guess the context.
 */
export function nanobrowserModel(target: ModelTarget & { providerName?: string; images?: boolean }): NanobrowserModel {
  const port = (() => {
    try {
      return new URL(target.baseUrl).port;
    } catch {
      return '';
    }
  })();
  const kind = target.providerId === 'ollama' || port === '11434'
    ? 'ollama'
    : target.providerId === 'lmstudio' || port === '1234'
      ? 'lmstudio'
      : 'openai-compatible';
  const names = { ollama: 'Ollama', lmstudio: 'LM Studio', 'openai-compatible': target.providerName ?? target.providerId } as const;
  return {
    provider: {
      id: target.providerId,
      kind,
      name: names[kind],
      baseUrl: target.baseUrl,
      models: [
        {
          name: target.modelId,
          ...(target.declaredContext || target.images !== undefined
            ? {
                overrides: {
                  ...(target.declaredContext ? { contextWindow: target.declaredContext } : {}),
                  ...(target.images !== undefined ? { vision: target.images } : {}),
                },
              }
            : {}),
        },
      ],
    },
    ...(target.apiKey ? { apiKey: target.apiKey } : {}),
    defaultModel: { providerId: target.providerId, model: target.modelId },
    managed: MANAGED_PROVIDERS,
  };
}

/**
 * Runs in the extension's service worker: adds the provider (or updates the model in a provider of that id, with its
 * address and context) and sets the default model, unless the user chose another default in nanobrowser. A default
 * counts as this package's when it set it (`lba.model`) or it is one of the managed providers' models. Returns what it
 * did.
 */
export function applyModelScript(model: NanobrowserModel): string {
  return `(async (m) => {
    const s = await chrome.storage.local.get(['nb.providers', 'nb.keys', 'nb.settings', 'lba.model']);
    const settings = s['nb.settings'] ?? {};
    const current = settings.defaultModel;
    const ours = s['lba.model'];
    const mine = !!current && (
      (!!ours && ours.providerId === current.providerId && ours.model === current.model) ||
      m.managed.includes(current.providerId)
    );
    if (current && !mine) return 'kept ' + current.providerId + '/' + current.model;
    const providers = s['nb.providers'] ?? [];
    const same = providers.find((p) => p.id === m.provider.id);
    if (!same) providers.push(m.provider);
    else {
      if (m.managed.includes(same.id)) same.baseUrl = m.provider.baseUrl;
      const others = same.models.filter((x) => x.name !== m.defaultModel.model);
      const before = same.models.find((x) => x.name === m.defaultModel.model);
      same.models = [...others, before && !m.managed.includes(same.id) ? before : m.provider.models[0]];
    }
    const keys = { ...(s['nb.keys'] ?? {}) };
    if (m.apiKey && !keys[m.provider.id]) keys[m.provider.id] = m.apiKey;
    await chrome.storage.local.set({
      'nb.providers': providers,
      'nb.keys': keys,
      'nb.settings': { ...settings, defaultModel: m.defaultModel },
      'lba.model': m.defaultModel,
    });
    return 'set ' + m.defaultModel.providerId + '/' + m.defaultModel.model;
  })(${JSON.stringify(model)})`;
}
