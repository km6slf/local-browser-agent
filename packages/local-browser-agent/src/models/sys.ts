// What setting up a model needs from the system: programs to run, servers to start in the background, the network.
// One object, so the tests give a fake one and nothing is downloaded or started.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export interface Sys {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  /**
   * Runs a program to its end. `inherit` shows its output to the user (downloads with progress, builds); otherwise it
   * is captured.
   */
  run(
    cmd: string,
    args: string[],
    opts?: { cwd?: string; env?: NodeJS.ProcessEnv; inherit?: boolean; timeoutMs?: number; shell?: boolean; stdin?: boolean },
  ): RunResult;
  /** Starts a program in the background, in a process group of its own, its output to `log`. Returns its pid. */
  start(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; log: string; cwd?: string }): number;
  alive(pid: number): boolean;
  /** Stops a program this package started, with the programs it started (its process group; on Windows its tree). */
  stop(pid: number): void;
  log(line: string): void;
  sleep(ms: number): Promise<void>;
  /** Total and available system memory in bytes. */
  memory(): { total: number; available: number };
}

export function realSys(log: (line: string) => void): Sys {
  return {
    platform: process.platform,
    env: process.env,
    fetch,
    run(cmd, args, opts = {}) {
      const r = spawnSync(cmd, args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        stdio: opts.inherit ? [opts.stdin ? 'inherit' : 'ignore', 'inherit', 'inherit'] : ['ignore', 'pipe', 'pipe'],
        shell: opts.shell ?? false,
        encoding: 'utf8',
        timeout: opts.timeoutMs,
        windowsHide: true,
      });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(r.error ? { error: r.error } : {}) };
    },
    start(cmd, args, opts) {
      const fd = openSync(opts.log, 'a');
      try {
        const child = spawn(cmd, args, {
          cwd: opts.cwd,
          env: opts.env ?? process.env,
          detached: true,
          stdio: ['ignore', fd, fd],
          windowsHide: true,
        });
        child.unref();
        if (!child.pid) throw new Error(`could not start ${cmd}`);
        return child.pid;
      } finally {
        closeSync(fd);
      }
    },
    alive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'EPERM';
      }
    },
    stop(pid) {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        return;
      }
      try {
        process.kill(-pid, 'SIGTERM'); // its process group: the launcher and the llama-server it started
      } catch {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          /* already gone */
        }
      }
    },
    log,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    memory() {
      // freemem() counts the page cache as used on Linux; MemAvailable is what a program can get.
      let available = freemem();
      if (process.platform === 'linux') {
        try {
          const m = /MemAvailable:\s+(\d+) kB/.exec(readFileSync('/proc/meminfo', 'utf8'));
          if (m) available = Number(m[1]) * 1024;
        } catch {
          /* keep freemem */
        }
      }
      return { total: totalmem(), available };
    },
  };
}
