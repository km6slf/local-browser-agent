#!/usr/bin/env node
import { existsSync, readFileSync, rmSync } from 'node:fs';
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
  install [--download | --extension <dir> | --from-source <repo>] [--no-agent] [--config <path>]
                                        Register the nanobrowser MCP server and the "browser" agent in OpenCode
                                        (backup first; running it again changes nothing) and set up the extension:
                                        the fork's release (${RELEASE.tag}, SHA-256 checked) unless one is given or
                                        already installed; --download updates to that release
  uninstall [--config <path>]           Undo install: remove the server and the agent it added (backup first)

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

async function cmdLaunch(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      browser: { type: 'string' },
      extension: { type: 'string' },
      profile: { type: 'string' },
      port: { type: 'string' },
      'no-panel': { type: 'boolean' },
      'no-model': { type: 'boolean' },
    },
  });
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
  // nanobrowser's own agent gets OpenCode's default model, unless it has a model already.
  let model;
  if (values['no-model'] !== true) {
    const { config } = readOpenCodeConfig(opencodeConfigPath());
    const target = config ? defaultModel(config) : null;
    if (target) model = nanobrowserModel(target);
    else err("No default model with an address in OpenCode's config: choose one in nanobrowser's Settings.");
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
    },
  });
  const paths = statePaths();
  const previous = readRecord(paths);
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
  if (result.changes.length) {
    const copy = backup(configPath);
    if (copy) backups.push(copy);
    writeConfig(configPath, result.config);
  }
  const record: InstallRecord = {
    configPath,
    addedAgent: (previous?.addedAgent ?? false) || result.addedAgent,
    extensionDir,
    backups,
    installedAt: previous?.installedAt ?? new Date().toISOString(),
  };
  writeFileSync(recordPath(paths), JSON.stringify(record, null, 2) + '\n');

  out(result.changes.length ? `OpenCode (${configPath}): ${result.changes.join('; ')}.` : `OpenCode (${configPath}): already set up.`);
  if (result.changes.length && backups.length) out(`Backup: ${backups[backups.length - 1]}`);
  if (result.changes.length && loaded.comments) out('Note: the comments in that file were not kept (the backup has them).');
  if (result.changes.length) out('Restart OpenCode (and its background service) so it loads the server.');
  out(`nanobrowser: ${extensionDir}`);
  out('');
  out('Next:');
  out('  local-browser-agent launch      opens Brave (or Edge) with nanobrowser, paired, with your OpenCode model');
  if (defaultBrowser() === 'chrome-for-testing') {
    out('  (Neither Brave nor Edge is installed: the first launch downloads Chrome for Testing, about 150-200 MB.');
    out('  Run `local-browser-agent launch` once now, so the first OpenCode session does not wait for it.)');
  }
  out('  In OpenCode, pick the "browser" agent and ask for something on the web.');
  out('  Or use your everyday browser: load the build there (Developer mode → Load unpacked), turn on Settings →');
  out('  Outside agents in nanobrowser, and run `local-browser-agent pair <token>`.');
  out('  local-browser-agent doctor      checks the whole setup');
  out('Undo: local-browser-agent uninstall');
  return 0;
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
  // The agent goes only if install added it: one the user made stays.
  const result = applyUninstall(loaded.config, record?.addedAgent ?? false);
  if (result.changes.length) {
    const copy = backup(configPath);
    writeConfig(configPath, result.config);
    out(`OpenCode (${configPath}): ${result.changes.join('; ')}.${copy ? ` Backup: ${copy}` : ''}`);
    out('Restart OpenCode (and its background service) so it drops the server.');
  } else {
    out(`OpenCode (${configPath}): nothing of local-browser-agent's to remove.`);
  }
  rmSync(recordPath(paths), { force: true });
  out(`Kept: ${paths.dir} (pairing, browser profiles, logs). Delete that folder to remove them too.`);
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
