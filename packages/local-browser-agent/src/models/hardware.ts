// NVIDIA GPUs (nvidia-smi) and system memory, to size the server and to explain the choice.
import type { Sys } from './sys.js';

export interface Gpu {
  /** nvidia-smi's index (PCI bus order). */
  index: number;
  name: string;
  totalMiB: number;
  usedMiB: number;
  freeMiB: number;
}

export function parseNvidiaSmi(text: string): Gpu[] {
  const gpus: Gpu[] = [];
  for (const line of text.split(/\r?\n/)) {
    const p = line.split(',').map((x) => x.trim());
    if (p.length < 5 || !/^\d+$/.test(p[0]!)) continue;
    gpus.push({ index: Number(p[0]), name: p[1]!, totalMiB: Number(p[2]), usedMiB: Number(p[3]), freeMiB: Number(p[4]) });
  }
  return gpus;
}

export function detectGpus(sys: Sys): Gpu[] {
  const exe = sys.platform === 'win32' ? 'nvidia-smi.exe' : 'nvidia-smi';
  const r = sys.run(exe, ['--query-gpu=index,name,memory.total,memory.used,memory.free', '--format=csv,noheader,nounits'], {
    timeoutMs: 30_000,
  });
  return r.status === 0 ? parseNvidiaSmi(r.stdout) : [];
}

/**
 * The GPU a server runs on: --gpu, else the first of CUDA_VISIBLE_DEVICES, else the one with the most free memory.
 */
export function pickGpu(gpus: Gpu[], flag: string | undefined, env: NodeJS.ProcessEnv): Gpu | null {
  const wanted = flag ?? env.CUDA_VISIBLE_DEVICES?.split(',')[0]?.trim();
  if (wanted !== undefined && wanted !== '') {
    if (!/^\d+$/.test(wanted)) return null;
    return gpus.find((g) => g.index === Number(wanted)) ?? null;
  }
  return [...gpus].sort((a, b) => b.freeMiB - a.freeMiB)[0] ?? null;
}

export const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(0)} GB`;

export function describeHardware(gpus: Gpu[], memory: { total: number; available: number }): string[] {
  const lines = gpus.length
    ? gpus.map((g) => `GPU ${g.index}: ${g.name}, ${(g.totalMiB / 1024).toFixed(1)} GB (${(g.freeMiB / 1024).toFixed(1)} GB free)`)
    : ['No NVIDIA GPU found (nvidia-smi): the models would run on the CPU, slowly.'];
  lines.push(`System RAM: ${gib(memory.total)} (${gib(memory.available)} available)`);
  return lines;
}
