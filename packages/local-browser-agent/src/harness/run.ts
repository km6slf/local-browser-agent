// The commands for the agent apps: `connect` (set one up, installing it if asked), `launch <app>` (everything it needs
// running, then the app), and install's question. The same steps as t-qwen4-windows' `launch` and `connect`.
import { spawn } from 'node:child_process';
import { existsSync, openSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DEFAULT_HOST, DEFAULT_PORT, statePaths } from '../paths.js';
import { DaemonClient } from '../mcp/daemon-client.js';
import { readRecord, recordPath, type InstallRecord } from '../install/opencode.js';
import { opencodeConfigPath } from '../doctor/checks.js';
import { MODELS, type ManagedModel } from '../models/catalog.js';
import type { Ask, ModelRecord } from '../models/configure.js';
import { healthy, serverInfo, startServer } from '../models/setup.js';
import type { Sys } from '../models/sys.js';
import { HARNESSES, HARNESS_IDS, findHarness, installHarness, npmPrefix, runApp, type HarnessId } from './catalog.js';
import { connectHarness, type Connected } from './connect.js';

/** What the install record keeps about an app it set up. */
export interface HarnessRecord {
  /** provider/model it was set up for, and the context: set up again when either changes. */
  model: string;
  context: number;
  run: string[];
  env?: Record<string, string>;
  profile?: string;
  backups: string[];
  at: string;
}

export interface Io {
  out(line: string): void;
  err(line: string): void;
  ask?: Ask;
  sys: Sys;
  cliPath: string;
}

const ref = (m: ModelRecord) => `${m.providerId}/${m.modelId}`;
const yes = async (io: Io, q: string, dflt: boolean) => {
  if (!io.ask) return dflt;
  const a = (await io.ask(`${q} ${dflt ? '[Y/n]' : '[y/N]'} `)).trim();
  return a ? /^y(es)?$/i.test(a) : dflt;
};

function saveRecord(record: InstallRecord): void {
  writeFileSync(recordPath(statePaths()), JSON.stringify(record, null, 2) + '\n');
}

/** Folders an install puts the app in, for this process when the terminal's PATH does not have them yet. */
function addInstallPaths(sys: Sys): void {
  const home = sys.env.HOME ?? homedir();
  const dirs = [join(home, '.local', 'bin'), npmPrefix(sys).bin];
  if (sys.platform === 'win32' && sys.env.LOCALAPPDATA) dirs.push(join(sys.env.LOCALAPPDATA, 'hermes', 'bin'));
  const key = sys.env.Path !== undefined && sys.env.PATH === undefined ? 'Path' : 'PATH';
  const path = (sys.env[key] ?? '').split(delimiter);
  const add = dirs.filter((d) => d && existsSync(d) && !path.includes(d));
  if (add.length) sys.env[key] = [...path, ...add].join(delimiter);
}

/**
 * The app there to set up: found, or installed after asking (`install` true: without asking). False when it is not
 * there (what to do was printed). `fresh` is set when it was installed now.
 */
export async function ensureHarness(id: HarnessId, io: Io, install: boolean | undefined): Promise<{ ok: boolean; fresh: boolean; version?: string | null }> {
  const app = HARNESSES[id];
  const found = findHarness(id, io.sys);
  if (found.installed) {
    const note = found.version === app.tested ? 'the tested version' : `tested with ${app.tested}`;
    io.out(`${app.title} ${found.version ?? ''} found (${note}).`);
    return { ok: true, fresh: false, version: found.version ?? null };
  }
  io.out(`${app.title} is not installed.`);
  const go = install ?? (await yes(io, `Install ${app.title} ${app.tested} now?`, false));
  if (!go) {
    io.out(`  Install it when you want it: local-browser-agent connect ${id} --install`);
    return { ok: false, fresh: false };
  }
  try {
    await installHarness(id, io.sys, { tmpDir: join(statePaths().dir, 'tmp') });
  } catch (e) {
    io.err(`${app.title}: ${(e as Error).message}`);
    return { ok: false, fresh: false };
  }
  addInstallPaths(io.sys);
  const now = findHarness(id, io.sys);
  if (!now.installed) {
    io.err(`${app.title} was installed, but \`${app.cmd}\` is not found yet: open a new terminal and run this again.`);
    return { ok: false, fresh: false };
  }
  io.out(`${app.title} ${now.version ?? ''} installed.`);
  return { ok: true, fresh: true, version: now.version ?? null };
}

/** Sets the app up for the record's model, and keeps that in the record. */
export async function connectAndRecord(
  id: HarnessId,
  record: InstallRecord,
  io: Io,
  o: { makeDefault?: boolean; fresh?: boolean; version?: string | null },
): Promise<Connected | null> {
  const m = record.model!;
  let c: Connected;
  try {
    c = await connectHarness(id, m, {
      sys: io.sys,
      ...(o.makeDefault !== undefined ? { makeDefault: o.makeDefault } : {}),
      ...(io.ask ? { ask: io.ask } : {}),
      opencodeConfig: record.configPath ?? opencodeConfigPath(),
      opencodeVersion: id === 'opencode' ? (o.version ?? null) : null,
      cliPath: io.cliPath,
      ...(o.fresh ? { fresh: true } : {}),
    });
  } catch (e) {
    io.err(`${HARNESSES[id].title}: ${(e as Error).message}`);
    return null;
  }
  // OpenCode: what uninstall undoes, as install's own model step records it.
  if (c.opencode) {
    if (c.opencode.addedProvider && !m.addedProviders.includes(m.providerId)) m.addedProviders.push(m.providerId);
    if (c.opencode.previousModel !== undefined && m.previousModel === undefined) m.previousModel = c.opencode.previousModel;
  }
  const before = record.harnesses?.[id];
  record.harnesses = {
    ...record.harnesses,
    [id]: {
      model: ref(m),
      context: m.context,
      run: c.run,
      ...(c.env ? { env: c.env } : {}),
      ...(c.profile ? { profile: c.profile } : {}),
      backups: [...(before?.backups ?? []), ...(c.backup ? [c.backup] : [])],
      at: new Date().toISOString(),
    },
  };
  saveRecord(record);
  const title = HARNESSES[id].title;
  io.out(
    c.changes.length
      ? `${title}${c.config ? ` (${c.config})` : ''}: ${c.changes.join('; ')}.${c.backup ? ` Backup: ${c.backup}` : ''}`
      : `${title}: already set up for ${ref(m)}.`,
  );
  io.out(`  Run it: ${c.env ? Object.entries(c.env).map(([k, v]) => `${k}='${v}' `).join('') : ''}${c.run.join(' ')}`);
  return c;
}

/** `connect [app|all] [--install] [--make-default|--keep-default]`: no app lists them. */
export async function cmdConnect(ids: HarnessId[], flags: { install?: boolean; makeDefault?: boolean }, io: Io): Promise<number> {
  const record = readRecord(statePaths());
  if (!ids.length) {
    io.out(`${'App'.padEnd(10)} ${'Installed'.padEnd(12)} ${'Tested'.padEnd(12)} Set up for`);
    for (const id of HARNESS_IDS) {
      const f = findHarness(id, io.sys);
      const h = record?.harnesses?.[id];
      io.out(
        `${id.padEnd(10)} ${(f.installed ? (f.version ?? 'yes') : '-').padEnd(12)} ${HARNESSES[id].tested.padEnd(12)} ${h ? `${h.model}, ${h.context} tokens` : '-'}`,
      );
    }
    io.out('');
    io.out('Set one up:  local-browser-agent connect hermes   (or opencode, openclaw, all; --install installs a missing one)');
    io.out('Launch one:  local-browser-agent launch hermes    (starts the model and the browser, sets it up if needed, opens it)');
    return 0;
  }
  if (!record?.model) {
    io.err('No model is set up yet: run `local-browser-agent install --model t-inkling` (or t-qwen4, or a server address) first.');
    return 1;
  }
  let failed = false;
  for (const id of ids) {
    io.out(`== ${HARNESSES[id].title}`);
    const e = await ensureHarness(id, io, flags.install);
    if (!e.ok) {
      failed = true;
      continue;
    }
    const c = await connectAndRecord(id, record, io, { ...flags, fresh: e.fresh, version: e.version ?? null });
    if (!c) failed = true;
  }
  return failed ? 1 : 0;
}

async function browserConnected(port: number): Promise<boolean> {
  const client = new DaemonClient({ host: DEFAULT_HOST, port, paths: statePaths(), logger: { log() {} }, autoSpawn: false, reconnectMs: 0 });
  const tools = await client.tools().catch(() => null);
  client.close();
  return !!tools?.connected;
}

export interface LaunchFlags {
  install?: boolean;
  makeDefault?: boolean;
  project?: string;
  noOpen?: boolean;
  port?: number;
  /** Passed to `launch` (the browser): --browser, --extension, --profile. */
  browserArgs: string[];
}

/**
 * `launch <app>`: the model's server (started if it does not answer), the browser with nanobrowser (started in the
 * background if no browser is connected), the app (installed after asking, set up when it never was or the model or
 * its context changed), then the app itself in this terminal.
 */
export async function launchHarness(id: HarnessId, f: LaunchFlags, io: Io): Promise<number> {
  const paths = statePaths();
  const record = readRecord(paths);
  const m = record?.model;
  if (!record || !m) {
    io.err('No model is set up yet: run `local-browser-agent install --model t-inkling` (or t-qwen4, or a server address) first.');
    return 1;
  }
  const title = HARNESSES[id].title;
  // 1. the model
  if (!(await healthy(m.baseUrl, io.sys.fetch))) {
    const managed = m.choice === 't-inkling' || m.choice === 't-qwen4' ? (m.choice as ManagedModel) : null;
    if (!managed || !m.start) {
      io.err(`${ref(m)} does not answer at ${m.baseUrl}: start its server, then run this again.`);
      return 1;
    }
    io.out(`Starting ${MODELS[managed].name} …`);
    try {
      await startServer(managed, m.start, paths.dir, io.sys);
    } catch (e) {
      io.err(`The model's server did not start: ${(e as Error).message}`);
      return 1;
    }
  }
  const info = await serverInfo(m.baseUrl, io.sys.fetch, m.apiKey).catch(() => null);
  if (info?.context && info.context !== m.context) {
    io.out(`The server runs ${info.context} tokens of context (was ${m.context}): the apps are set up for that.`);
    m.context = info.context;
    saveRecord(record);
  }
  io.out(`Model ready: ${ref(m)} at ${m.baseUrl}, ${m.context} tokens.`);
  // 2. the browser
  const port = f.port ?? DEFAULT_PORT;
  if (!(await browserConnected(port))) {
    const log = join(paths.dir, 'browser.log');
    io.out(`Opening the browser with nanobrowser in the background (log: ${log}) …`);
    const fd = openSync(log, 'a');
    const child = spawn(process.execPath, [io.cliPath, 'launch', ...f.browserArgs, ...(f.port ? ['--port', String(f.port)] : [])], {
      detached: true,
      stdio: ['ignore', fd, fd],
      windowsHide: true,
    });
    child.unref();
    let up = false;
    for (let i = 0; i < 90 && !up; i++) {
      await io.sys.sleep(1000);
      up = await browserConnected(port);
    }
    if (up) io.out(`Browser connected (pid ${child.pid}; closing the browser stops it).`);
    else io.err(`The browser did not connect within 90 s: ${title} starts anyway; its browser tools wait for it. See ${log}.`);
  } else io.out('Browser with nanobrowser: connected.');
  // 3. the app
  const e = await ensureHarness(id, io, f.install);
  if (!e.ok) return 1;
  const h = record.harnesses?.[id];
  let run = h?.run;
  let env = h?.env;
  if (!h || h.model !== ref(m) || h.context !== m.context || e.fresh) {
    io.out(`Setting up ${title} for ${ref(m)} …`);
    const c = await connectAndRecord(id, record, io, {
      ...(f.makeDefault !== undefined ? { makeDefault: f.makeDefault } : {}),
      fresh: e.fresh,
      version: e.version ?? null,
    });
    if (!c) return 1;
    run = c.run;
    env = c.env;
  }
  // 4. open it here
  const cwd = f.project ?? process.cwd();
  if (f.noOpen) {
    io.out(`Ready. Run in ${cwd}: ${env ? Object.entries(env).map(([k, v]) => `${k}='${v}' `).join('') : ''}${run!.join(' ')}`);
    return 0;
  }
  io.out(`Opening ${title} (${run!.join(' ')}) in ${cwd}. The model and the browser keep running after it closes:`);
  io.out('`local-browser-agent model stop` stops the model.');
  const r = runApp(io.sys, run![0]!, run!.slice(1), { inherit: true, stdin: true, cwd, env: { ...io.sys.env, ...env } });
  return r.status ?? 1;
}

/** install's question: which other apps to set up for the model. */
export async function askHarnesses(io: Io): Promise<HarnessId[]> {
  if (!io.ask) return [];
  const desc = (id: HarnessId) => {
    const f = findHarness(id, io.sys);
    return `${HARNESSES[id].title} (${f.installed ? `installed: ${f.version ?? 'yes'}` : `not installed; ${HARNESSES[id].tested} can be installed`})`;
  };
  io.out('');
  io.out('OpenCode is set up. Other agent apps can use this model and the browser tools too:');
  io.out(`  h  ${desc('hermes')}`);
  io.out(`  o  ${desc('openclaw')}`);
  const a = (await io.ask('Set up which? h, o, both, or Enter for none: ')).trim().toLowerCase();
  if (a === 'both' || a === 'ho' || a === 'oh' || a === 'h,o') return ['hermes', 'openclaw'];
  if (a.startsWith('h')) return ['hermes'];
  if (a.startsWith('o')) return ['openclaw'];
  return [];
}
