import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer, threadFromEnv } from '../src/mcp/server.js';
import { DaemonClient } from '../src/mcp/daemon-client.js';
import { statePaths } from '../src/paths.js';
import piLink, { entriesFromBranch, threadOfSession, type PiApi, type PiContext } from '../src/pi/extension.js';
import { connectedExtension, setup, type Ctx } from './helpers.js';

let ctx: Ctx | null = null;
let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  await ctx?.cleanup();
  ctx = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A stand-in for Pi: its handlers, the MCP servers registered, the messages sent, and a session branch. */
function fakePi(sessionId: string) {
  const handlers = new Map<string, Array<(e: unknown, c: PiContext) => unknown>>();
  const servers: Array<{ name: string; config: Record<string, any> }> = [];
  const sent: Array<{ text: string; options?: unknown }> = [];
  const branch: unknown[] = [];
  let idle = true;
  let aborted = 0;
  const context: PiContext = {
    sessionManager: { getSessionId: () => sessionId, getBranch: () => branch },
    isIdle: () => idle,
    abort: () => void aborted++,
  };
  const api: PiApi = {
    on: (event, h) => void handlers.set(event, [...(handlers.get(event) ?? []), h]),
    registerMcpServer: (name, config) => void servers.push({ name, config }),
    sendUserMessage: (text, options) => void sent.push({ text, ...(options ? { options } : {}) }),
  };
  const emit = async (event: string, e: unknown = {}) => {
    for (const h of handlers.get(event) ?? []) await h(e, context);
  };
  return {
    api,
    emit,
    servers,
    sent,
    branch,
    setIdle: (v: boolean) => void (idle = v),
    aborted: () => aborted,
  };
}

describe('Pi link', () => {
  it('reads the user’s words and the agent’s text from a session branch, nothing else', () => {
    expect(
      entriesFromBranch([
        { type: 'message', id: 's0', message: { role: 'system', content: 'You are …' } },
        { type: 'message', id: 'a1', message: { role: 'user', content: 'Find a mug' } },
        {
          type: 'message',
          id: 'b2',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'hmm' },
              { type: 'text', text: 'Opening the shop.' },
              { type: 'toolCall', name: 'mcp__nanobrowser__read' },
            ],
          },
        },
        { type: 'message', id: 'c3', message: { role: 'toolResult', content: [{ type: 'text', text: 'page text' }] } },
        { type: 'model_change', id: 'd4' },
        { type: 'message', id: 'e5', message: { role: 'user', content: [{ type: 'text', text: 'Thanks' }] } },
      ]),
    ).toEqual([
      { id: 'a1', role: 'user', text: 'Find a mug' },
      { id: 'b2', role: 'assistant', text: 'Opening the shop.' },
      { id: 'e5', role: 'user', text: 'Thanks' },
    ]);
    expect(threadFromEnv('pi:abc')).toBe('pi:abc');
    expect(threadFromEnv('x'.repeat(129))).toBeUndefined();
    expect(threadFromEnv('a\nb')).toBeUndefined();
    expect(threadFromEnv(undefined)).toBeUndefined();
  });

  it('links a Pi session with its conversation in the side panel, end to end through the daemon', async () => {
    ctx = await setup();
    const c = ctx;
    const ext = await connectedExtension(ctx);
    ext.ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'session.open') ext.send({ type: 'session.opened', session: m.session });
      if (m.type === 'call') ext.send({ type: 'result', id: m.id, ok: true, result: { content: [{ type: 'text', text: 'ok' }] } });
    });
    const pi = fakePi('0193-abc');
    piLink(pi.api, {
      command: ['node', '/x/cli.js'],
      retryMs: 50,
      connect: (handlers) =>
        new DaemonClient({
          host: '127.0.0.1',
          port: c.daemon.port,
          paths: statePaths(c.dir),
          logger: { log() {} },
          autoSpawn: false,
          reconnectMs: 0,
          ...handlers,
        }),
    });
    await pi.emit('session_start', { reason: 'startup' });
    cleanups.push(() => pi.emit('session_shutdown'));
    const thread = threadOfSession('0193-abc');
    expect(pi.servers).toEqual([
      {
        name: 'nanobrowser',
        config: { command: 'node', args: ['/x/cli.js', 'mcp'], env: { LBA_THREAD: thread }, exposure: 'direct' },
      },
    ]);

    // What Pi would start: the MCP server with LBA_THREAD, as a client that names no session.
    const daemon = new DaemonClient({
      host: '127.0.0.1',
      port: c.daemon.port,
      paths: statePaths(c.dir),
      logger: { log() {} },
      autoSpawn: false,
      reconnectMs: 0,
    });
    const server = createMcpServer(daemon, { waitForBrowserMs: 0, defaultThread: threadFromEnv(thread) });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const mcpClient = new Client({ name: 'pi', version: '1.9.0' });
    await mcpClient.connect(ct);
    cleanups.push(async () => {
      await mcpClient.close();
      daemon.close();
    });

    // A turn: the user's message, then the agent's first browser call opens the conversation.
    pi.branch.push({ type: 'message', id: 'u1', message: { role: 'user', content: 'Find a mug' } });
    await sleep(150);
    await pi.emit('agent_start');
    await mcpClient.callTool({ name: 'tabs', arguments: { action: 'list' } });
    const call = await ext.next('call');
    expect(await ext.next('activity')).toEqual({ type: 'activity', session: call.session, busy: true });
    expect(await ext.next('transcript')).toEqual({
      type: 'transcript',
      session: call.session,
      entries: [{ id: 'u1', role: 'user', text: 'Find a mug' }],
    });
    // The reply follows as it ends; tool results stay out.
    pi.branch.push({ type: 'message', id: 't1', message: { role: 'toolResult', content: [{ type: 'text', text: 'x' }] } });
    pi.branch.push({ type: 'message', id: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'Found one.' }] } });
    await pi.emit('message_end', { message: { role: 'assistant' } });
    expect(await ext.next('transcript')).toMatchObject({ entries: [{ id: 'a1', role: 'assistant', text: 'Found one.' }] });
    await pi.emit('agent_settled', { aborted: false });
    expect(await ext.next('activity')).toEqual({ type: 'activity', session: call.session, busy: false });

    // Typed in the side panel: it reaches Pi as the user's message (queued while Pi works), and Stop aborts.
    ext.send({ type: 'prompt', id: 'p1', session: call.session, text: 'Use the blue one' });
    expect(await ext.next('prompt.result')).toEqual({ type: 'prompt.result', id: 'p1', ok: true });
    pi.setIdle(false);
    ext.send({ type: 'prompt', id: 'p2', session: call.session, text: 'And a lid' });
    expect(await ext.next('prompt.result')).toMatchObject({ id: 'p2', ok: true });
    expect(pi.sent).toEqual([{ text: 'Use the blue one' }, { text: 'And a lid', options: { deliverAs: 'followUp' } }]);
    ext.send({ type: 'interrupt', session: call.session });
    await sleep(150);
    expect(pi.aborted()).toBe(1);
    ext.close();
  });
});
