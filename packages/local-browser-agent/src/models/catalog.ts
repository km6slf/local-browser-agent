// The local models `install` can download and serve, as the install question explains them.

export type ManagedModel = 't-inkling' | 't-qwen4';

export interface ModelInfo {
  id: ManagedModel;
  name: string;
  /** OpenCode's provider id, and nanobrowser's. */
  providerId: string;
  providerName: string;
  /** The model's name on its server (llama-server --alias). */
  modelId: string;
  /** The port its server listens on unless --port says otherwise. */
  port: number;
  images: boolean;
  /** The lines the install question shows. */
  about: string[];
}

export const MODELS: Record<ManagedModel, ModelInfo> = {
  't-inkling': {
    id: 't-inkling',
    name: 'T-Inkling 2 Mini Prime v1.1',
    providerId: 'tinkling',
    providerName: 'T-Inkling (llama.cpp, local)',
    modelId: 't-inkling-2-mini-prime',
    port: 8080,
    images: true,
    about: [
      'Recommended. 8.4 GB download (model 8.0 GB + image adapter 0.35 GB). Reads images.',
      'Fits a 12 GB NVIDIA GPU with the 64K context agents need (about 11 GB used); a 16 GB GPU has room to spare.',
      'An 8 GB GPU also runs 64K: part of it goes to system RAM (about 10-15 tok/s, prompts still read on the GPU); without a GPU it runs on the CPU (slow).',
      'Set up by its own launcher (tinkling.py, needs Python 3.9+), with its prebuilt server for your system.',
    ],
  },
  't-qwen4': {
    id: 't-qwen4',
    name: 'T-Qwen4 35B-A3B',
    providerId: 'tqwen4',
    providerName: 'T-Qwen4 (llama.cpp, local)',
    modelId: 't-qwen4-35b-a3b',
    port: 8070,
    images: false,
    about: [
      'Larger: 32 GB download (two files). Text only.',
      'About 10-11 GB of GPU memory at 96K context, plus 32 GB of system RAM (its 21.8 GB table stays in RAM);',
      'GPUs with less memory keep some of its experts in RAM (slower). Passed the same safety runs as T-Inkling.',
      "Windows: uses the maintainer's t-qwen4-windows scripts and their prebuilt server (NVIDIA RTX 20-50).",
      "Linux: builds TernaryNet's llama.cpp fork (needs git, cmake and the CUDA toolkit), or give --server.",
    ],
  },
};

export const CHOICES = ['t-inkling', 't-qwen4', 'none'] as const;

/** What `--model` accepts: a managed model, none, or the address of a server already running. */
export type Choice = ManagedModel | 'none' | { url: string };

export function parseChoice(value: string): Choice | null {
  const v = value.trim().toLowerCase();
  if (v === 't-inkling' || v === 'tinkling' || v === 'inkling') return 't-inkling';
  if (v === 't-qwen4' || v === 'tqwen4' || v === 'qwen4') return 't-qwen4';
  if (v === 'none' || v === 'keep' || v === 'skip') return 'none';
  if (/^https?:\/\/[^\s]+$/i.test(value.trim())) return { url: value.trim() };
  return null;
}
