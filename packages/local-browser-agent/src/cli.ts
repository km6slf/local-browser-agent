#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { openSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DEFAULT_HOST, DEFAULT_PORT, statePaths } from './paths.js';
import { EXTENSION_ID_RE, TOKEN_RE, readPairing, writePairing } from './state.js';
import { fileLogger, stderrLogger } from './log.js';
import { startDaemon, isLoopback } from './daemon/server.js';
import { DaemonClient } from './mcp/daemon-client.js';
import { createMcpServer, notifyToolsChanged, threadFromEnv } from './mcp/server.js';
import { OpenCodeLink, discoverServers } from './mcp/opencode-link.js';
import {
  defaultModel,
  formatChecks,
  localModelChecks,
  modelChecks,
  ollamaOriginCheck,
  ollamaUrls,
  openCodeChecks,
  opencodeConfigPath,
  readOpenCodeConfig,
  type Check,
} from './doctor/checks.js';
import { VERSION } from './version.js';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import {
  applyInstall,
  applyUninstall,
  backup,
  readRecord,
  recordPath,
  serverEntry,
  templateAgent,
  writeConfig,
  type InstallRecord,
} from './install/opencode.js';
import { parseJsonc } from './doctor/checks.js';
import { RELEASE, installRelease } from './install/release.js';
import { writeFileSync } from 'node:fs';
import { defaultBrowser, extensionIdForPath, launchBrowser } from './launch/browser.js';
import { ensureChromeForTesting } from './launch/chrome-for-testing.js';
import { nanobrowserModel } from './launch/model.js';
import { createInterface } from 'node:readline/promises';
import { MODELS, parseChoice, type Choice } from './models/catalog.js';
import {
  MODEL_OPTIONS,
  MODEL_USAGE,
  askChoice,
  configureModel,
  type Ask,
  type ModelFlags,
} from './models/configure.js';
import { tqwen4Home } from './models/tqwen4.js';
import { healthy, readServerState, serverInfo, startServer, stopServer } from './models/setup.js';
import { realSys } from './models/sys.js';
import { removeModelConfig } from './install/opencode.js';
import { HARNESSES, parseHarness, parseHarnessList, type HarnessId } from './harness/catalog.js';
import { askHarnesses, cmdConnect, connectAndRecord, ensureHarness, launchHarness, type Io } from './harness/run.js';
import { disconnectHarness } from './harness/connect.js';

const USAGE = `local-browser-agent ${VERSION}

Usage: local-browser-agent <command> [options]

Commands:
  daemon [--port <n>] [--host <addr>]   Run the bridge daemon (127.0.0.1:${DEFAULT_PORT} by default)
  mcp [--port <n>]                      Run the stdio MCP server (OpenCode starts this)
  pair <token> [--extension-id <id>]    Store the pairing token copied from nanobrowser's Settings
  status [--port <n>]                   Show whether the daemon runs, pairing, and the browser connection
  doctor [--port <n>]                   Check the daemon, pairing, browser, OpenCode setup and model server
  launch [--browser brave|edge|chrome-for-testing|<path>] [--extension <dir>] [--profile <dir>] [--no-panel]
         [--no-model] [--port <n>]      Open a browser with nanobrowser, paired, with its side panel and OpenCode's
                                        model; runs until the browser closes. Brave, else Edge; with neither,
                                        Chrome for Testing (downloaded once into the state directory)
  launch opencode|hermes|openclaw [--project <dir>] [--install] [--make-default|--keep-default] [--no-open]
         [--browser …]                  Start the model's server and the browser (in the background) if they do
                                        not run, set the app up for the model and the browser tools if it never
                                        was (or the model changed; installs a missing app after asking), then
                                        open it in this terminal
  connect [opencode|hermes|openclaw|all] [--install] [--make-default|--keep-default]
                                        Set an app up for the model and nanobrowser's MCP server (backup first);
                                        without an app: which are installed, tested and set up
  install [--download | --extension <dir> | --from-source <repo>] [--no-agent] [--config <path>] [--model …]
          [--agents hermes,openclaw|all|none] [--install-agents]
                                        Register the nanobrowser MCP server and the "browser" agent in OpenCode
                                        (backup first; running it again changes nothing) and set up the extension:
                                        the fork's release (${RELEASE.tag}, SHA-256 checked) unless one is given or
                                        already installed; --download updates to that release. Then the model:
                                        it asks which one (or --model), downloads it, starts its server and sets
                                        it up in OpenCode and for nanobrowser's own agent; then which other
                                        apps (Hermes Agent, OpenClaw) to set up too (or --agents; a missing one
                                        is installed after asking, or with --install-agents)
  model status|use <model>|start|stop   The model: what is set up and running; switch to another; start or stop
                                        its server
  uninstall [--config <path>]           Undo install: remove the server, the agent and the model settings it added,
                                        and stop the model's server (backup first; downloaded models are kept)

${MODEL_USAGE}

State directory: ${statePaths().dir} (override with LBA_STATE_DIR)
`;

// Only for user-facing commands. Never used by `mcp`: stdout is the MCP channel there.
const out = (s: string) => process.stdout.write(s + '\n');
const err = (s: string) => process.stderr.write(s + '\n');

function parsePort(v: string | undefined): number {
  if (v === undefined) return DEFAULT_PORT;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`invalid port: ${v}`);
  return n;
}

async function cmdDaemon(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { port: { type: 'string' }, host: { type: 'string' } } });
  const host = values.host ?? DEFAULT_HOST;
  const paths = statePaths();
  if (!isLoopback(host)) {
    err(`WARNING: listening on ${host} makes the daemon reachable from other machines. Tokens are still required.`);
  }
  const logger = fileLogger(paths.log, { stderr: process.stderr.isTTY === true });
  const daemon = await startDaemon({ port: parsePort(values.port), host, logger, writePidFile: true });
  err(`local-browser-agent daemon listening on ws://${host}:${daemon.port} (log: ${paths.log})`);
  const stop = () => {
    void daemon.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return new Promise<number>(() => {}); // runs until signalled
}

/**
 * For `mcp`: opens the browser with `launch` when a tool is called and none is connected, then waits for nanobrowser
 * to connect (30 s). One launch at a time, at most one a minute. LBA_AUTOLAUNCH=0 turns it off.
 */
function browserStarter(
  daemon: DaemonClient,
  paths: ReturnType<typeof statePaths>,
  port: number,
  logger: { log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void },
): (() => Promise<string | null>) | undefined {
  if (process.env.LBA_AUTOLAUNCH === '0') return undefined;
  let running: Promise<string | null> | null = null;
  let lastStart = 0;
  const connected = async () => {
    const r = await daemon.tools();
    return !!(r?.connected && r.tools.length > 0);
  };
  return () =>
    (running ??= (async () => {
      try {
        const extensionDir = readRecord(paths)?.extensionDir ?? join(paths.dir, 'extension');
        if (!existsSync(join(extensionDir, 'manifest.json'))) {
          return 'No nanobrowser build is installed for `launch` (run `local-browser-agent install`).';
        }
        const log = join(paths.dir, 'launch.log');
        if (Date.now() - lastStart > 60_000) {
          lastStart = Date.now();
          logger.log('info', 'no browser connected: starting launch', { extensionDir });
          const fd = openSync(log, 'a');
          // Runs on its own: it holds the browser's DevTools pipe until the browser closes.
          spawn(process.execPath, [CLI_PATH, 'launch', '--port', String(port)], { detached: true, stdio: ['ignore', fd, fd], windowsHide: true }).unref();
        }
        for (const until = Date.now() + 30_000; Date.now() < until; ) {
          if (await connected()) return null;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        return `Opening the browser was tried, but nanobrowser did not connect within 30 s; see ${log}.`;
      } finally {
        running = null;
      }
    })());
}

async function cmdMcp(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { port: { type: 'string' }, host: { type: 'string' } } });
  const logger = stderrLogger();
  let server: ReturnType<typeof createMcpServer> | null = null;
  let link: OpenCodeLink | null = null;
  const daemon = new DaemonClient({
    host: values.host ?? DEFAULT_HOST,
    port: parsePort(values.port),
    paths: statePaths(),
    logger,
    autoSpawn: true,
    onToolsChanged: () => {
      if (server) notifyToolsChanged(server);
    },
    onThreadReopened: (thread) => link?.resend(thread),
    onPrompt: (thread, text) =>
      link ? link.prompt(thread, text) : Promise.resolve({ ok: false, message: 'Not linked to a terminal.' }),
    onInterrupt: (thread) => void link?.interrupt(thread),
  });
  link = new OpenCodeLink({
    logger,
    send: (thread, entries) => daemon.transcript(thread, entries),
    activity: (thread, busy) => daemon.activity(thread, busy),
  });
  server = createMcpServer(daemon, {
    link,
    startBrowser: browserStarter(daemon, statePaths(), parsePort(values.port), logger),
    defaultThread: threadFromEnv(process.env.LBA_THREAD),
  });
  const transport = new StdioServerTransport();
  transport.onclose = () => {
    link?.close();
    daemon.close();
    process.exit(0);
  };
  await server.connect(transport);
  void daemon.ensureConnected().then((ok) => {
    if (!ok) logger.log('warn', 'daemon not reachable yet; tools will report that no browser is connected');
  });
  return new Promise<number>(() => {});
}

function cmdPair(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { 'extension-id': { type: 'string' } },
  });
  const token = positionals[0];
  if (!token || positionals.length > 1) {
    err('Usage: local-browser-agent pair <token> [--extension-id <id>]');
    return 2;
  }
  if (!TOKEN_RE.test(token)) {
    err('That does not look like a pairing token (expected at least 32 characters of A-Z a-z 0-9 - _).');
    return 2;
  }
  const id = values['extension-id'];
  if (id !== undefined && !EXTENSION_ID_RE.test(id)) {
    err('That does not look like an extension ID (expected 32 letters a-p, as shown on chrome://extensions).');
    return 2;
  }
  const paths = statePaths();
  const prev = readPairing(paths);
  // Same token and no ID given: keep the ID already pinned. Otherwise the next connection pins it again.
  const extensionId = id ?? (prev && prev.token === token ? prev.extensionId : undefined);
  writePairing(paths, {
    token,
    ...(extensionId ? { extensionId } : {}),
    pairedAt: new Date().toISOString(),
  });
  out(`Paired. Saved ${paths.pairing}`);
  out(
    extensionId
      ? `Only extension ${extensionId} will be accepted.`
      : 'The first nanobrowser connection that presents this token will be pinned.',
  );
  return 0;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function cmdStatus(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { port: { type: 'string' }, host: { type: 'string' } } });
  const paths = statePaths();
  let pidInfo = 'no pid file';
  try {
    const pid = Number(readFileSync(paths.pid, 'utf8').split('\n')[0]);
    pidInfo = pidAlive(pid) ? `pid ${pid}` : `stale pid file (${pid})`;
  } catch {
    /* none */
  }
  const client = new DaemonClient({
    host: values.host ?? DEFAULT_HOST,
    port: parsePort(values.port),
    paths,
    logger: { log() {} },
    autoSpawn: false,
    reconnectMs: 0,
  });
  const tools = await client.tools();
  client.close();
  const pairing = readPairing(paths);
  out(`State dir:           ${paths.dir}`);
  out(`Daemon running:      ${tools ? 'yes' : 'no'} (${pidInfo})`);
  out(
    `Paired:              ${pairing ? 'yes' : 'no'}${pairing ? ` (extension ${pairing.extensionId ?? 'not pinned yet'})` : ''}`,
  );
  out(
    `Extension connected: ${tools ? (tools.connected ? `yes (${tools.tools.length} tools: ${tools.tools.map((t) => t.name).join(', ')})` : 'no') : 'unknown (daemon not reachable)'}`,
  );
  return 0;
}

function harnessIo(ask?: Ask): Io {
  return { out, err, sys: realSys(err), cliPath: CLI_PATH, ...(ask ? { ask } : {}) };
}

function defaultFlag(v: { 'make-default'?: boolean; 'keep-default'?: boolean }): { makeDefault?: boolean } | Error {
  if (v['make-default'] && v['keep-default']) return new Error('--make-default and --keep-default contradict each other; pick one.');
  return v['make-default'] ? { makeDefault: true } : v['keep-default'] ? { makeDefault: false } : {};
}

async function cmdConnectCli(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { install: { type: 'boolean' }, 'make-default': { type: 'boolean' }, 'keep-default': { type: 'boolean' } },
  });
  const ids = positionals.length ? parseHarnessList(positionals.join(',')) : [];
  if (!ids) {
    err(`connect: expected opencode, hermes, openclaw or all, not ${positionals.join(' ')}`);
    return 2;
  }
  const d = defaultFlag(values);
  if (d instanceof Error) {
    err(d.message);
    return 2;
  }
  const ask = interactiveAsk();
  try {
    return await cmdConnect(ids, { ...(values.install ? { install: true } : {}), ...d }, harnessIo(ask?.ask));
  } finally {
    ask?.close();
  }
}

async function cmdLaunch(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      browser: { type: 'string' },
      extension: { type: 'string' },
      profile: { type: 'string' },
      port: { type: 'string' },
      'no-panel': { type: 'boolean' },
      'no-model': { type: 'boolean' },
      project: { type: 'string' },
      install: { type: 'boolean' },
      'make-default': { type: 'boolean' },
      'keep-default': { type: 'boolean' },
      'no-open': { type: 'boolean' },
    },
  });
  if (positionals.length) {
    const id = parseHarness(positionals[0]!);
    if (!id || positionals.length > 1) {
      err(`launch: expected opencode, hermes or openclaw (or nothing, for the browser alone), not ${positionals.join(' ')}`);
      return 2;
    }
    const d = defaultFlag(values);
    if (d instanceof Error) {
      err(d.message);
      return 2;
    }
    const browserArgs = [
      ...(values.browser ? ['--browser', values.browser] : []),
      ...(values.extension ? ['--extension', values.extension] : []),
      ...(values.profile ? ['--profile', values.profile] : []),
    ];
    const ask = interactiveAsk();
    try {
      return await launchHarness(
        id,
        {
          browserArgs,
          ...d,
          ...(values.install ? { install: true } : {}),
          ...(values.project ? { project: resolve(values.project) } : {}),
          ...(values['no-open'] ? { noOpen: true } : {}),
          ...(values.port ? { port: parsePort(values.port) } : {}),
        },
        harnessIo(ask?.ask),
      );
    } finally {
      ask?.close();
    }
  }
  const paths = statePaths();
  const extensionDir = values.extension ?? readRecord(paths)?.extensionDir ?? join(paths.dir, 'extension');
  // A profile for each browser: one browser's profile is not for another to open.
  const browserName = values.browser ?? defaultBrowser();
  const profileDir =
    values.profile ?? join(paths.dir, /^[a-z-]+$/.test(browserName) ? `profile-${browserName}` : 'profile-custom');
  const port = parsePort(values.port);
  const expected = extensionIdForPath(extensionDir);
  let pairing = readPairing(paths);
  if (pairing?.extensionId && pairing.extensionId !== expected) {
    err(
      `The daemon is paired with extension ${pairing.extensionId}; the build at ${extensionDir} loads as ${expected}.
` +
        'Launch that same build (--extension <dir>), or pair this one: `local-browser-agent pair <new token>` with a token you choose.',
    );
    return 2;
  }
  if (!pairing) {
    // A browser that launch opens is paired by launch: the token goes straight into the extension's storage.
    pairing = { token: randomBytes(32).toString('base64url'), extensionId: expected, pairedAt: new Date().toISOString() };
    writePairing(paths, pairing);
    err(`Paired with extension ${expected} (saved ${paths.pairing}).`);
  }
  const daemon = new DaemonClient({ host: DEFAULT_HOST, port, paths, logger: { log() {} }, autoSpawn: true });
  const up = await daemon.ensureConnected();
  daemon.close();
  if (!up) err('WARNING: the daemon did not start; the extension will connect once it runs.');
  // nanobrowser's own agent gets the model install set up (else OpenCode's default model), unless the user chose
  // another one in nanobrowser's Settings. Its server is started below if it does not run.
  let model;
  const chosen = readRecord(paths)?.model;
  if (values['no-model'] !== true) {
    if (chosen) {
      model = nanobrowserModel({
        providerId: chosen.providerId,
        providerName: chosen.providerName,
        modelId: chosen.modelId,
        baseUrl: chosen.baseUrl,
        ...(chosen.apiKey ? { apiKey: chosen.apiKey } : {}),
        declaredContext: chosen.context,
        images: chosen.images,
      });
    } else {
      const { config } = readOpenCodeConfig(opencodeConfigPath());
      const target = config ? defaultModel(config) : null;
      if (target) {
        // What the server says about images and its context: nanobrowser would not see them on its own.
        const info = await serverInfo(target.baseUrl, fetch, target.apiKey).catch(() => null);
        model = nanobrowserModel({
          ...target,
          ...(info?.images !== undefined ? { images: info.images } : {}),
          ...(!target.declaredContext && info?.context ? { declaredContext: info.context } : {}),
        });
      } else err("No default model with an address in OpenCode's config: choose one in nanobrowser's Settings.");
    }
  }
  // Neither Brave nor Edge (or asked for): Chrome for Testing, downloaded once.
  let program = browserName;
  if (browserName === 'chrome-for-testing') {
    if (!values.browser) err('Neither Brave nor Edge is installed: using Chrome for Testing.');
    try {
      program = await ensureChromeForTesting(paths.dir, (line) => err(line));
    } catch (e) {
      err(`${(e as Error).message}\nInstall Brave (brave.com) or Edge, or give a browser with --browser <path>.`);
      return 1;
    }
  }
  const launched = await launchBrowser({
    browser: program,
    ...(model ? { model } : {}),
    extensionDir,
    profileDir,
    token: pairing.token,
    port,
    panel: values['no-panel'] !== true,
    log: (line) => err(line),
  });
  err(`Browser open (profile ${profileDir}). This command keeps the side panel on new tabs; it ends when the browser closes.`);
  // The model's server, when install set one up and it does not answer: started now, while the browser opens (it
  // takes a minute or two to load; nanobrowser and OpenCode need it only for their next request).
  const managed = chosen?.choice === 't-inkling' || chosen?.choice === 't-qwen4' ? chosen.choice : null;
  if (values['no-model'] !== true && managed && chosen?.start && !(await healthy(chosen.baseUrl, fetch))) {
    const sys = realSys(err);
    void startServer(managed, chosen.start, paths.dir, sys)
      .then(() => err(`${MODELS[managed].name} is ready at ${chosen.baseUrl}.`))
      .catch((e: Error) => err(`The model's server did not start: ${e.message}`));
  }
  const stop = () => launched.child.kill();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  await launched.exited;
  return 0;
}

const CLI_PATH = fileURLToPath(import.meta.url);
const TEMPLATE = join(dirname(CLI_PATH), '..', 'templates', 'opencode-browser-agent.json');

/** OpenCode's config as an object, or why it can't be read. A missing file is an empty config. */
function loadConfig(path: string): { config: Record<string, unknown>; comments: boolean } | { error: string } {
  if (!existsSync(path)) return { config: {}, comments: false };
  const text = readFileSync(path, 'utf8');
  try {
    const config = parseJsonc(text) as Record<string, unknown>;
    let comments = false;
    try {
      JSON.parse(text);
    } catch {
      comments = true;
    }
    return { config, comments };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/**
 * The extension build: a folder given, one built from the fork's source, the one an earlier install recorded, or else
 * the fork's release, downloaded and checked (also with --download, to update to the release this version pins).
 */
async function extensionFor(
  values: { extension?: string; 'from-source'?: string; download?: boolean },
  stateDir: string,
  previous?: string,
): Promise<string | Error> {
  if (values['from-source']) {
    const repo = resolve(values['from-source']);
    if (!existsSync(join(repo, 'package.json'))) return new Error(`${repo} is not the nanobrowser fork's folder.`);
    err(`Building nanobrowser in ${repo} (pnpm install, pnpm build; a few minutes the first time)…`);
    for (const step of [['install'], ['build']]) {
      const r = spawnSync('npx', ['-y', 'pnpm@10.34.7', ...step], { cwd: repo, stdio: 'inherit', shell: process.platform === 'win32' });
      if (r.status !== 0) return new Error(`pnpm ${step[0]} failed in ${repo}.`);
    }
    return join(repo, 'dist');
  }
  if (values.extension) return resolve(values.extension);
  if (previous && !values.download) return previous;
  err(`Downloading nanobrowser ${RELEASE.tag} from ${RELEASE.url} …`);
  try {
    const dir = await installRelease(join(stateDir, 'extension'));
    err(`Checked SHA-256 ${RELEASE.sha256}; unpacked in ${dir}.`);
    return dir;
  } catch (e) {
    return new Error(`${(e as Error).message}
Or build it yourself: --from-source <fork folder> (km6slf/nanobrowser, branch mcp-bridge).`);
  }
}

async function cmdInstall(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      extension: { type: 'string' },
      'from-source': { type: 'string' },
      download: { type: 'boolean' },
      config: { type: 'string' },
      'no-agent': { type: 'boolean' },
      agents: { type: 'string' },
      'install-agents': { type: 'boolean' },
      ...MODEL_OPTIONS,
    },
  });
  const paths = statePaths();
  const previous = readRecord(paths);
  let agents: HarnessId[] | null = null;
  if (values.agents !== undefined) {
    agents = parseHarnessList(values.agents);
    if (!agents) {
      err(`--agents: expected hermes, openclaw, opencode, all or none (comma-separated), not ${values.agents}`);
      return 2;
    }
  }
  let choice: Choice | null = null;
  if (values.model !== undefined) {
    choice = parseChoice(values.model);
    if (!choice) {
      err(`--model: expected t-inkling, t-qwen4, none or the address of a server (http://…), not ${values.model}`);
      return 2;
    }
  }
  const configPath = values.config ?? previous?.configPath ?? opencodeConfigPath();
  const loaded = loadConfig(configPath);
  if ('error' in loaded) {
    err(`Can't read ${configPath}: ${loaded.error}. Nothing was changed.`);
    return 1;
  }
  const extensionDir = await extensionFor(values, paths.dir, previous?.extensionDir);
  if (extensionDir instanceof Error) {
    err(extensionDir.message);
    return 1;
  }
  if (!existsSync(join(extensionDir, 'manifest.json'))) {
    err(`No nanobrowser build at ${extensionDir} (no manifest.json). Build the fork, or use --from-source <repo>.`);
    return 1;
  }
  const agent = values['no-agent'] ? null : templateAgent(TEMPLATE);
  const result = applyInstall(loaded.config, serverEntry(CLI_PATH), agent);
  const backups = [...(previous?.backups ?? [])];
  let copy: string | null = null;
  if (result.changes.length) {
    copy = backup(configPath);
    if (copy) backups.push(copy);
    writeConfig(configPath, result.config);
  }
  const record: InstallRecord = {
    configPath,
    addedAgent: (previous?.addedAgent ?? false) || result.addedAgent,
    extensionDir,
    backups,
    installedAt: previous?.installedAt ?? new Date().toISOString(),
    ...(previous?.model ? { model: previous.model } : {}),
    ...(previous?.harnesses ? { harnesses: previous.harnesses } : {}),
  };
  // Another OpenCode config than before: what was added to the old one says nothing about this one.
  if (record.model && previous?.configPath && previous.configPath !== configPath) {
    record.model = { ...record.model, addedProviders: [] };
    delete record.model.previousModel;
    if (record.harnesses?.opencode) delete record.harnesses.opencode;
    out(`OpenCode's config is now ${configPath}: set the model up there with \`local-browser-agent connect opencode\`.`);
  }
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(recordPath(paths), JSON.stringify(record, null, 2) + '\n');

  out(result.changes.length ? `OpenCode (${configPath}): ${result.changes.join('; ')}.` : `OpenCode (${configPath}): already set up.`);
  if (copy) out(`Backup: ${copy}`);
  if (result.changes.length && loaded.comments) out('Note: the comments in that file were not kept (the backup has them).');
  if (result.changes.length) out('Restart OpenCode (and its background service) so it loads the server.');
  out(`nanobrowser: ${extensionDir}`);

  // The model: asked the first time (in a terminal), or --model; kept as it is otherwise.
  let modelFailed = false;
  const ask = interactiveAsk();
  if (!choice && !previous?.model) {
    if (ask) choice = await askChoice(ask.ask, realSys(err), out);
    else out('Model: none set up (in a terminal `install` asks; or give --model t-inkling|t-qwen4|<url>).');
  }
  if (choice) {
    modelFailed = !(await useModel(choice, values, record, ask?.ask));
  } else if (previous?.model) {
    out(`Model: ${previous.model.providerId}/${previous.model.modelId} at ${previous.model.baseUrl} (change it: local-browser-agent model use <model>).`);
  }
  // The other agent apps: asked the first time (in a terminal), or --agents. OpenCode is set up above.
  if (record.model && !modelFailed) {
    const io = harnessIo(ask?.ask);
    const ids = (agents ?? (previous?.harnesses ? [] : await askHarnesses(io))).filter((id) => id !== 'opencode');
    for (const id of ids) {
      out(`== ${HARNESSES[id].title}`);
      const e = await ensureHarness(id, io, values['install-agents'] ? true : undefined);
      if (e.ok) await connectAndRecord(id, record, io, { fresh: e.fresh, version: e.version ?? null });
    }
  } else if (agents?.some((id) => id !== 'opencode')) out('Agent apps: not set up, as no model is (set one up, then: local-browser-agent connect <app>).');
  ask?.close();
  out('');
  out('Next:');
  out('  local-browser-agent launch      opens Brave (or Edge) with nanobrowser, paired, with your OpenCode model');
  if (defaultBrowser() === 'chrome-for-testing') {
    out('  (Neither Brave nor Edge is installed: the first launch downloads Chrome for Testing, about 150-200 MB.');
    out('  Run `local-browser-agent launch` once now, so the first OpenCode session does not wait for it.)');
  }
  out('  In OpenCode, pick the "browser" agent and ask for something on the web.');
  out('  Or: local-browser-agent launch opencode|hermes|openclaw   (the model, the browser and the app, set up)');
  out('  Or use your everyday browser: load the build there (Developer mode → Load unpacked), turn on Settings →');
  out('  Outside agents in nanobrowser, and run `local-browser-agent pair <token>`.');
  out('  local-browser-agent doctor      checks the whole setup');
  out('Undo: local-browser-agent uninstall');
  return modelFailed ? 1 : 0;
}

/** A question on the terminal, when there is one. */
function interactiveAsk(): { ask: Ask; close(): void } | null {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return { ask: (q) => rl.question(q), close: () => rl.close() };
}

/**
 * Sets up the chosen model and writes OpenCode's config and the install record. Prints what it did; false when it
 * failed (the rest of the setup stands).
 */
async function useModel(choice: Choice, flags: ModelFlags, record: InstallRecord, ask?: Ask): Promise<boolean> {
  const paths = statePaths();
  const loaded = loadConfig(record.configPath);
  if ('error' in loaded) {
    err(`Can't read ${record.configPath}: ${loaded.error}. The model was not set up.`);
    return false;
  }
  if (choice === 'none') {
    out("Model: none set up; OpenCode's model is as it was.");
    return true;
  }
  const sys = realSys(err);
  let result;
  try {
    result = await configureModel(choice, flags, {
      stateDir: paths.dir,
      config: loaded.config,
      previous: record.model,
      sys,
      ...(ask ? { ask } : {}),
    });
  } catch (e) {
    err(`Model: ${(e as Error).message}`);
    return false;
  }
  if (!result) return true;
  if (result.changes.length) {
    const copy = backup(record.configPath);
    if (copy) record.backups.push(copy);
    writeConfig(record.configPath, result.config);
    out(`OpenCode (${record.configPath}): ${result.changes.join('; ')}.${copy ? ` Backup: ${copy}` : ''}`);
    out('Restart OpenCode (and its background service) so it loads the model.');
  }
  record.model = result.record;
  writeFileSync(recordPath(paths), JSON.stringify(record, null, 2) + '\n');
  const m = result.record;
  out(`Model: ${m.providerId}/${m.modelId} at ${m.baseUrl}, ${m.context} tokens of context, images ${m.images ? 'on' : 'off'}.`);
  out("nanobrowser's own agent (the side panel) gets it at the next `local-browser-agent launch`, unless you chose");
  out("another model in nanobrowser's Settings. In your everyday browser: Settings → Providers → OpenAI-compatible,");
  out(`base URL ${m.baseUrl}, model ${m.modelId}.`);
  return true;
}

async function cmdModel(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { ...MODEL_OPTIONS } });
  const paths = statePaths();
  const record = readRecord(paths);
  const sys = realSys(err);
  switch (sub) {
    case 'use': {
      const choice = parseChoice(positionals[0] ?? values.model ?? '');
      if (!choice) {
        err('Usage: local-browser-agent model use t-inkling|t-qwen4|none|<url> [model options]');
        return 2;
      }
      const base: InstallRecord = record ?? {
        configPath: opencodeConfigPath(),
        addedAgent: false,
        backups: [],
        installedAt: new Date().toISOString(),
      };
      const ask = interactiveAsk();
      const ok = await useModel(choice, values, base, ask?.ask);
      ask?.close();
      return ok ? 0 : 1;
    }
    case 'start': {
      const m = record?.model;
      if (!m?.start || m.choice === 'url') {
        err(m ? `${m.baseUrl} is a server you run yourself: start it there.` : 'No model is set up: `local-browser-agent model use <model>`.');
        return 1;
      }
      try {
        await startServer(m.choice, m.start, paths.dir, sys);
        out(`${MODELS[m.choice].name} answers at ${m.baseUrl}.`);
        return 0;
      } catch (e) {
        err((e as Error).message);
        return 1;
      }
    }
    case 'stop': {
      const stopped = stopServer(paths.dir, sys);
      out(stopped ?? 'No model server started by local-browser-agent is running.');
      return 0;
    }
    case 'status':
    case undefined: {
      const m = record?.model;
      if (!m) {
        out('No model set up by local-browser-agent (`local-browser-agent model use t-inkling|t-qwen4|<url>`).');
        return 0;
      }
      out(`Model:      ${m.choice === 'url' ? m.modelId : MODELS[m.choice].name} (${m.providerId}/${m.modelId})`);
      out(`Address:    ${m.baseUrl}`);
      const state = readServerState(paths.dir);
      const info = await serverInfo(m.baseUrl, fetch, m.apiKey);
      out(
        `Server:     ${info ? 'answers' : 'not answering'}` +
          (state?.pid ? ` (pid ${state.pid}${sys.alive(state.pid) ? '' : ', not running'})` : state?.root ? ` (started by ${state.root}\\scripts\\start.ps1)` : ''),
      );
      if (info) out(`Serves:     ${info.models.join(', ')}; context ${info.context ?? 'not stated'}; images ${info.images === undefined ? 'not stated' : info.images ? 'yes' : 'no'}`);
      if (state?.log) out(`Log:        ${state.log}`);
      const { config } = readOpenCodeConfig(record.configPath);
      out(`OpenCode:   default model ${typeof config?.model === 'string' ? config.model : 'not set'}`);
      if (!info && m.start) out('Start it:   local-browser-agent model start (launch starts it too)');
      return 0;
    }
    default:
      err('Usage: local-browser-agent model status|use <model>|start|stop');
      return 2;
  }
}

function cmdUninstall(argv: string[]): number {
  const { values } = parseArgs({ args: argv, options: { config: { type: 'string' } } });
  const paths = statePaths();
  const record = readRecord(paths);
  const configPath = values.config ?? record?.configPath ?? opencodeConfigPath();
  const loaded = loadConfig(configPath);
  if ('error' in loaded) {
    err(`Can't read ${configPath}: ${loaded.error}. Nothing was changed.`);
    return 1;
  }
  const stopped = stopServer(paths.dir, realSys(err));
  if (stopped) out(stopped);
  // The agent goes only if install added it: one the user made stays. The model's providers likewise, and the
  // default model goes back to the user's own.
  const result = applyUninstall(loaded.config, record?.addedAgent ?? false);
  if (record?.model) {
    const m = record.model;
    for (const providerId of new Set([...m.addedProviders, m.providerId])) {
      const undone = removeModelConfig(result.config, {
        providerId,
        modelId: providerId === m.providerId ? m.modelId : '',
        addedProvider: m.addedProviders.includes(providerId),
        ...(m.previousModel !== undefined && providerId === m.providerId ? { previousModel: m.previousModel } : {}),
      });
      result.config = undone.config;
      result.changes.push(...undone.changes);
    }
  }
  if (result.changes.length) {
    const copy = backup(configPath);
    writeConfig(configPath, result.config);
    out(`OpenCode (${configPath}): ${result.changes.join('; ')}.${copy ? ` Backup: ${copy}` : ''}`);
    out('Restart OpenCode (and its background service) so it drops the server.');
  } else {
    out(`OpenCode (${configPath}): nothing of local-browser-agent's to remove.`);
  }
  // Hermes and OpenClaw: the nanobrowser server goes; their model settings stay (backups listed).
  for (const [id, h] of Object.entries(record?.harnesses ?? {}) as [HarnessId, NonNullable<InstallRecord['harnesses']>[HarnessId]][]) {
    if (id === 'opencode' || !h) continue;
    const done = disconnectHarness(id, realSys(err), h.profile);
    out(done ?? `${HARNESSES[id].title}: could not remove the nanobrowser MCP server (is it still installed?).`);
    out(`  Its model settings for ${h.model} stay${h.backups.length ? `; backups: ${h.backups.join(', ')}` : ''}.`);
  }
  rmSync(recordPath(paths), { force: true });
  out(`Kept: ${paths.dir} (pairing, browser profiles, logs). Delete that folder to remove them too.`);
  if (record?.model?.choice === 't-inkling') {
    out("Kept: T-Inkling's files, in the launcher's folder (TINKLING_HOME, else ~/.local/share/t-inkling or %LOCALAPPDATA%\\T-Inkling).");
  } else if (record?.model?.choice === 't-qwen4') {
    out(`Kept: T-Qwen4's files (${record.model.start?.modelDir ?? tqwen4Home(realSys(err))}).`);
  }
  return 0;
}

async function cmdDoctor(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { port: { type: 'string' }, host: { type: 'string' } } });
  const paths = statePaths();
  const checks: Check[] = [];
  const major = Number(process.versions.node.split('.')[0]);
  checks.push(
    major >= 20
      ? { name: 'Node', level: 'ok', detail: process.versions.node }
      : { name: 'Node', level: 'fail', detail: process.versions.node, fix: 'Install Node 20 or later.' },
  );
  const pairing = readPairing(paths);
  checks.push(
    pairing
      ? { name: 'Pairing', level: 'ok', detail: `extension ${pairing.extensionId ?? 'not pinned yet (pinned at its first connection)'}` }
      : {
          name: 'Pairing',
          level: 'fail',
          detail: `no pairing in ${paths.dir}`,
          fix: 'In nanobrowser: Settings → Outside agents → Allow outside agents; then `local-browser-agent pair <token>`.',
        },
  );
  const client = new DaemonClient({
    host: values.host ?? DEFAULT_HOST,
    port: parsePort(values.port),
    paths,
    logger: { log() {} },
    autoSpawn: false,
    reconnectMs: 0,
  });
  const tools = await client.tools();
  client.close();
  if (!tools) {
    checks.push({
      name: 'Daemon',
      level: 'warn',
      detail: 'not running',
      fix: 'It starts with the first OpenCode session that uses the browser; `local-browser-agent daemon` starts it by hand.',
    });
  } else {
    checks.push({ name: 'Daemon', level: 'ok', detail: 'running' });
    checks.push(
      tools.connected
        ? { name: 'Browser', level: 'ok', detail: `nanobrowser connected, ${tools.tools.length} tools` }
        : {
            name: 'Browser',
            level: 'warn',
            detail: 'no nanobrowser connected',
            fix: 'Open the browser with the paired nanobrowser (Settings → Outside agents shows the connection).',
          },
    );
  }
  const configPath = opencodeConfigPath();
  const { config, error } = readOpenCodeConfig(configPath);
  checks.push(...openCodeChecks(config, configPath, error));
  const chosenModel = readRecord(paths)?.model;
  if (chosenModel) checks.push(...(await localModelChecks(chosenModel, typeof config?.model === 'string' ? config.model : null, fetch)));
  if (config) {
    checks.push(...(await modelChecks(defaultModel(config), fetch)));
    for (const url of ollamaUrls(config)) {
      const check = await ollamaOriginCheck(url, pairing?.extensionId, fetch);
      if (check) checks.push(check);
    }
  }
  const servers = discoverServers();
  checks.push(
    servers.length
      ? { name: 'Terminal ⇄ side panel', level: 'ok', detail: `OpenCode's server found at ${servers.map((s) => s.url).join(', ')}` }
      : {
          name: 'Terminal ⇄ side panel',
          level: 'info',
          detail: 'no OpenCode background service running: sessions are linked to the side panel once OpenCode runs',
        },
  );
  out(formatChecks(checks));
  return checks.some((c) => c.level === 'fail') ? 1 : 0;
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'daemon':
      return cmdDaemon(rest);
    case 'mcp':
      return cmdMcp(rest);
    case 'pair':
      return cmdPair(rest);
    case 'status':
      return cmdStatus(rest);
    case 'doctor':
      return cmdDoctor(rest);
    case 'launch':
      return cmdLaunch(rest);
    case 'install':
      return cmdInstall(rest);
    case 'uninstall':
      return cmdUninstall(rest);
    case 'model':
      return cmdModel(rest);
    case 'connect':
      return cmdConnectCli(rest);
    case '--version':
    case '-v':
      out(VERSION);
      return 0;
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      out(USAGE);
      return cmd === undefined ? 2 : 0;
    default:
      err(`Unknown command: ${cmd}\n\n${USAGE}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    err(`local-browser-agent: ${(e as Error).message ?? String(e)}`);
    process.exit(1);
  },
);
