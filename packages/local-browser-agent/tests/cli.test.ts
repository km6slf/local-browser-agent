import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { INSTRUCTIONS } from '../src/mcp/instructions.js';
import { Peer, TOOLS } from './helpers.js';

// End-to-end over the built CLI (dist/): `pair`, then `mcp` over stdio, which starts the daemon itself.
const CLI = resolve(__dirname, '..', 'dist', 'cli.js');
const built = existsSync(CLI);

function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });
}

describe.skipIf(!built)('cli (dist)', () => {
  let dir: string;
  let env: Record<string, string>;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'lba-cli-'));
    env = { ...(process.env as Record<string, string>), LBA_STATE_DIR: dir };
  });
  afterAll(async () => {
    try {
      const pid = Number(readFileSync(join(dir, 'daemon.pid'), 'utf8').split('\n')[0]);
      process.kill(pid);
      // The daemon writes its log and removes its pid file while it exits: wait for it to be gone (at most 5 s), or
      // removing the folder races with those writes (ENOTEMPTY).
      for (let i = 0; i < 50; i++) {
        try {
          process.kill(pid, 0);
        } catch {
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    } catch {
      /* not running */
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('pair validates its input', () => {
    const bad = spawnSync(process.execPath, [CLI, 'pair', 'short'], { env, encoding: 'utf8' });
    expect(bad.status).toBe(2);
    const badId = spawnSync(process.execPath, [CLI, 'pair', 'a'.repeat(43), '--extension-id', 'xyz'], { env, encoding: 'utf8' });
    expect(badId.status).toBe(2);
  });

  it('install sets up OpenCode with a backup, is idempotent, and uninstall undoes it', () => {
    const config = join(dir, 'opencode.json');
    const ext = join(dir, 'ext');
    mkdirSync(ext);
    writeFileSync(join(ext, 'manifest.json'), '{}');
    writeFileSync(config, '{ "model": "strata/strata", // mine\n }');
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });

    const first = run('install', '--config', config, '--extension', ext);
    expect(first.status).toBe(0);
    expect(first.stdout).toMatch(/added the "nanobrowser" MCP server; added the "browser" agent/);
    expect(first.stdout).toMatch(/comments in that file were not kept/);
    const written = JSON.parse(readFileSync(config, 'utf8'));
    expect(written.model).toBe('strata/strata');
    expect(written.mcp.servers.nanobrowser.codemode).toBe(false);
    expect(written.agents.browser.system).toMatch(/untrusted data/);
    const record = JSON.parse(readFileSync(join(dir, 'install.json'), 'utf8'));
    expect(record).toMatchObject({ configPath: config, addedAgent: true, extensionDir: ext });
    expect(readFileSync(record.backups[0], 'utf8')).toMatch(/\/\/ mine/);

    const second = run('install');
    expect(second.stdout).toMatch(/already set up/);
    expect(JSON.parse(readFileSync(join(dir, 'install.json'), 'utf8')).backups).toHaveLength(1);

    const undo = run('uninstall');
    expect(undo.status).toBe(0);
    expect(undo.stdout).toMatch(/removed the "nanobrowser" MCP server; removed the "browser" agent/);
    const after = JSON.parse(readFileSync(config, 'utf8'));
    expect(after).toEqual({ model: 'strata/strata', mcp: { servers: {} }, agents: {} });
    expect(existsSync(join(dir, 'install.json'))).toBe(false);
  });

  it('install refuses a folder without a nanobrowser build and an unreadable config, changing nothing', () => {
    const config = join(dir, 'bad.json');
    writeFileSync(config, '{ not json');
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
    const good = join(dir, 'good.json');
    writeFileSync(good, '{}');
    expect(run('install', '--config', good, '--extension', dir).stderr).toMatch(/No nanobrowser build/);
    expect(readFileSync(good, 'utf8')).toBe('{}');
    const r = run('install', '--config', config);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Nothing was changed/);
    expect(readFileSync(config, 'utf8')).toBe('{ not json');
  });

  it('install takes --model (none here; not a model: refused before anything changes) and model status says what is set up', () => {
    const config = join(dir, 'model-opencode.json');
    const ext = join(dir, 'ext-model');
    mkdirSync(ext);
    writeFileSync(join(ext, 'manifest.json'), '{}');
    writeFileSync(config, '{}');
    const state = join(dir, 'model-state');
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [CLI, ...args], { env: { ...env, LBA_STATE_DIR: state }, encoding: 'utf8' });
    const bad = run('install', '--config', config, '--extension', ext, '--model', 'gpt-9');
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/--model: expected t-inkling, t-qwen4, none or the address/);
    expect(readFileSync(config, 'utf8')).toBe('{}');
    // Not in a terminal and no --model: nothing is asked or downloaded.
    const quiet = run('install', '--config', config, '--extension', ext);
    expect(quiet.status).toBe(0);
    expect(quiet.stdout).toMatch(/Model: none set up \(in a terminal `install` asks; or give --model/);
    const none = run('install', '--model', 'none');
    expect(none.stdout).toMatch(/Model: none set up; OpenCode's model is as it was/);
    expect(run('model', 'status').stdout).toMatch(/No model set up by local-browser-agent/);
    expect(run('model', 'stop').stdout).toMatch(/No model server started by local-browser-agent is running/);
    expect(run('model', 'use', 'gpt-9').status).toBe(2);
    expect(run('--help').stdout).toMatch(/--model t-inkling\|t-qwen4\|none\|<url>/);
  });

  it('doctor fails with the fixes when nothing is set up', () => {
    const r = spawnSync(process.execPath, [CLI, 'doctor', '--port', '1'], {
      env: { ...env, OPENCODE_CONFIG: join(dir, 'none.json'), XDG_STATE_HOME: join(dir, 'no-state') },
      encoding: 'utf8',
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/\[FAIL\] Pairing/);
    expect(r.stdout).toMatch(/\[FAIL\] OpenCode config: .*none\.json: not found/);
    expect(r.stdout).toMatch(/→ Run `local-browser-agent install`/);
  });

  it('mcp starts the daemon and serves the extension tools', async () => {
    const token = randomBytes(32).toString('base64url');
    execFileSync(process.execPath, [CLI, 'pair', token], { env });
    expect(JSON.parse(readFileSync(join(dir, 'pairing.json'), 'utf8')).token).toBe(token);
    const port = await freePort();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI, 'mcp', '--port', String(port)],
      env,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'opencode', version: '1.0.0' });
    await client.connect(transport);
    try {
      expect(client.getInstructions()).toBe(INSTRUCTIONS);
      expect((await client.listTools()).tools.map((t) => t.name)).toContain('navigate');
      expect(existsSync(join(dir, 'client-token'))).toBe(true);

      const ext = new Peer(
        new WebSocket(`ws://127.0.0.1:${port}/bridge`, { headers: { Origin: 'chrome-extension://abc' } }),
      );
      await ext.opened;
      ext.ws.on('message', (d) => {
        const m = JSON.parse(d.toString());
        if (m.type === 'session.open') ext.send({ type: 'session.opened', session: m.session });
        if (m.type === 'call') ext.send({ type: 'result', id: m.id, ok: true, content: [{ type: 'text', text: `ran ${m.tool}` }] });
      });
      ext.send({ type: 'hello', protocol: 1, token, tools: TOOLS });
      await ext.next('welcome');
      const r = await client.callTool({ name: 'snapshot', arguments: {} });
      expect(r.content).toEqual([{ type: 'text', text: 'ran snapshot' }]);

      const status = spawnSync(process.execPath, [CLI, 'status', '--port', String(port)], { env, encoding: 'utf8' });
      expect(status.status).toBe(0);
      expect(status.stdout).toMatch(/Daemon running:\s+yes/);
      expect(status.stdout).toMatch(/Paired:\s+yes \(extension abc\)/);
      expect(status.stdout).toMatch(/Extension connected: yes/);
      ext.close();
    } finally {
      await client.close();
    }
  }, 30000);
});
