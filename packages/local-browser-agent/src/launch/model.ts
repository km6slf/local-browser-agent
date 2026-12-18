// The model nanobrowser's own agent uses in a launched browser: OpenCode's default model, so the terminal and the side
// panel share one local model. Written into the extension's storage only when nanobrowser has no default model yet, so
// a choice made in its Settings is kept.
import type { ModelTarget } from '../doctor/checks.js';

export interface NanobrowserProvider {
  id: string;
  kind: 'openai-compatible' | 'ollama' | 'lmstudio';
  name: string;
  baseUrl: string;
  models: { name: string; overrides?: { contextWindow: number } }[];
}

export interface NanobrowserModel {
  provider: NanobrowserProvider;
  apiKey?: string;
  defaultModel: { providerId: string; model: string };
}

export function nanobrowserModel(target: ModelTarget): NanobrowserModel {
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
  const names = { ollama: 'Ollama', lmstudio: 'LM Studio', 'openai-compatible': target.providerId } as const;
  return {
    provider: {
      id: target.providerId,
      kind,
      name: names[kind],
      baseUrl: target.baseUrl,
      models: [
        {
          name: target.modelId,
          ...(target.declaredContext ? { overrides: { contextWindow: target.declaredContext } } : {}),
        },
      ],
    },
    ...(target.apiKey ? { apiKey: target.apiKey } : {}),
    defaultModel: { providerId: target.providerId, model: target.modelId },
  };
}

/**
 * Runs in the extension's service worker: adds the provider (or the model to a provider of that id) and sets the
 * default model, unless one is set. Returns what it did.
 */
export function applyModelScript(model: NanobrowserModel): string {
  return `(async (m) => {
    const s = await chrome.storage.local.get(['nb.providers', 'nb.keys', 'nb.settings']);
    const settings = s['nb.settings'] ?? {};
    if (settings.defaultModel) return 'kept ' + settings.defaultModel.providerId + '/' + settings.defaultModel.model;
    const providers = s['nb.providers'] ?? [];
    const same = providers.find((p) => p.id === m.provider.id);
    if (!same) providers.push(m.provider);
    else if (!same.models.some((x) => x.name === m.defaultModel.model)) same.models.push(...m.provider.models);
    const keys = { ...(s['nb.keys'] ?? {}) };
    if (m.apiKey && !keys[m.provider.id]) keys[m.provider.id] = m.apiKey;
    await chrome.storage.local.set({
      'nb.providers': providers,
      'nb.keys': keys,
      'nb.settings': { ...settings, defaultModel: m.defaultModel },
    });
    return 'set ' + m.defaultModel.providerId + '/' + m.defaultModel.model;
  })(${JSON.stringify(model)})`;
}
