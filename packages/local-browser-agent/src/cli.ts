#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DEFAULT_HOST, DEFAULT_PORT, statePaths } from './paths.js';
import { EXTENSION_ID_RE, TOKEN_RE, readPairing, writePairing } from './state.js';
import { fileLogger, stderrLogger } from './log.js';
import { startDaemon, isLoopback } from './daemon/server.js';
import { DaemonClient } from './mcp/daemon-client.js';
import { createMcpServer, notifyToolsChanged } from './mcp/server.js';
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
import { join } from 'node:path';
import { defaultBrowser, extensionIdForPath, launchBrowser } from './launch/browser.js';
import { nanobrowserModel } from './launch/model.js';

const USAGE = `local-browser-agent ${VERSION}

Usage: local-browser-agent <command> [options]

Commands:
  daemon [--port <n>] [--host <addr>]   Run the bridge daemon (127.0.0.1:${DEFAULT_PORT} by default)
  mcp [--port <n>]                      Run the stdio MCP server (OpenCode starts this)
  pair <token> [--extension-id <id>]    Store the pairing token copied from nanobrowser's Settings
  status [--port <n>]                   Show whether the daemon runs, pairing, and the browser connection
  doctor [--port <n>]                   Check the daemon, pairing, browser, OpenCode setup and model server
  launch [--browser brave|edge|chrome|<path>] [--extension <dir>] [--profile <dir>] [--no-panel] [--no-model] [--port <n>]
                                        Open a browser with nanobrowser, paired, with its side panel and OpenCode's
                                        model; runs until the browser closes
  install | uninstall                   Not implemented yet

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
  });
  link = new OpenCodeLink({ logger, send: (thread, entries) => daemon.transcript(thread, entries) });
  server = createMcpServer(daemon, { link });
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
  const extensionDir = values.extension ?? join(paths.dir, 'extension');
  // A profile for each browser: one browser's profile is not for another to open.
  const browserName = values.browser ?? defaultBrowser();
  const profileDir =
    values.profile ?? join(paths.dir, /^[a-z]+$/.test(browserName) ? `profile-${browserName}` : 'profile-custom');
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
  const launched = await launchBrowser({
    browser: browserName,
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
    case 'uninstall':
      err(`local-browser-agent ${cmd}: not implemented yet.`);
      return 3;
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
