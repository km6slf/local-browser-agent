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
import { OpenCodeLink } from './mcp/opencode-link.js';
import { VERSION } from './version.js';

const USAGE = `local-browser-agent ${VERSION}

Usage: local-browser-agent <command> [options]

Commands:
  daemon [--port <n>] [--host <addr>]   Run the bridge daemon (127.0.0.1:${DEFAULT_PORT} by default)
  mcp [--port <n>]                      Run the stdio MCP server (OpenCode starts this)
  pair <token> [--extension-id <id>]    Store the pairing token copied from nanobrowser's Settings
  status [--port <n>]                   Show whether the daemon runs, pairing, and the browser connection
  install | uninstall | launch | doctor Not implemented yet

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
    case 'install':
    case 'uninstall':
    case 'launch':
    case 'doctor':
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
