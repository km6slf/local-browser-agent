import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OpenCodeLink,
  activityFromEvent,
  discoverServers,
  entriesFromMessages,
  entryFromEvent,
  isLocalUrl,
} from '../src/mcp/opencode-link.js';
import { threadOf } from '../src/mcp/server.js';
import { MAX_TRANSCRIPT_CHARS, type TranscriptEntry } from '../src/protocol.js';

const quiet = { log: () => {} };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('reading OpenCode', () => {
  it("takes the session from the call's _meta", () => {
    expect(threadOf({ 'ai.opencode/sessionID': 'ses_1', progressToken: 2 })).toBe('ses_1');
    expect(threadOf({ progressToken: 2 })).toBeUndefined();
    expect(threadOf(undefined)).toBeUndefined();
    expect(threadOf({ 'ai.opencode/sessionID': 'x'.repeat(129) })).toBeUndefined();
  });

  it("keeps the user's words and the reply texts, oldest first, and never tool output", () => {
    const messages = [
      { id: 'msg_4', type: 'idle', outcome: 'succeeded' },
      { id: 'msg_3', type: 'assistant', content: [{ type: 'text', text: 'The mug is $8.' }] },
      {
        id: 'msg_2',
        type: 'assistant',
        content: [
          { type: 'text', text: 'Opening the shop.' },
          { type: 'tool', name: 'nanobrowser_read', state: { content: [{ type: 'text', text: 'PAGE TEXT' }] } },
          { type: 'text', text: 'Found it.' },
        ],
      },
      { id: 'msg_1', type: 'user', text: 'Find the cheapest mug' },
      { id: 'msg_0', type: 'agent-switched', agent: 'browser' },
    ];
    expect(entriesFromMessages(messages)).toEqual([
      { id: 'msg_1', role: 'user', text: 'Find the cheapest mug' },
      { id: 'msg_2:0', role: 'assistant', text: 'Opening the shop.' },
      { id: 'msg_2:1', role: 'assistant', text: 'Found it.' },
      { id: 'msg_3:0', role: 'assistant', text: 'The mug is $8.' },
    ]);
  });

  it('reads user messages and finished texts from the event stream, with the same ids', () => {
    expect(
      entryFromEvent({
        type: 'session.inbox.enqueued',
        data: { sessionID: 's', inboxID: 'msg_1', item: { type: 'user', payload: { text: 'hi' } } },
      }),
    ).toEqual({ session: 's', entry: { id: 'msg_1', role: 'user', text: 'hi' } });
    expect(
      entryFromEvent({
        type: 'session.text.ended',
        data: { sessionID: 's', assistantMessageID: 'msg_2', ordinal: 1, text: 'done' },
      }),
    ).toEqual({ session: 's', entry: { id: 'msg_2:1', role: 'assistant', text: 'done' } });
    expect(
      entryFromEvent({
        type: 'session.inbox.enqueued',
        data: { sessionID: 's', inboxID: 'x', item: { type: 'synthetic', payload: { text: 'note' } } },
      }),
    ).toBeNull();
    expect(entryFromEvent({ type: 'session.reasoning.ended', data: { sessionID: 's', text: 'thinking' } })).toBeNull();
  });

  it('reads when a session starts and finishes a turn from the event stream', () => {
    const status = (type: string) => ({ type: 'session.status', data: { sessionID: 's', status: { type } } });
    expect(activityFromEvent(status('busy'))).toEqual({ session: 's', busy: true });
    expect(activityFromEvent(status('retry'))).toEqual({ session: 's', busy: true });
    expect(activityFromEvent(status('idle'))).toEqual({ session: 's', busy: false });
    expect(activityFromEvent({ type: 'session.idle', data: { sessionID: 's' } })).toEqual({ session: 's', busy: false });
    const execution = (kind: string) => ({ type: `session.execution.${kind}`, data: { sessionID: 's' } });
    expect(activityFromEvent(execution('started'))).toEqual({ session: 's', busy: true });
    for (const end of ['succeeded', 'failed', 'interrupted']) {
      expect(activityFromEvent(execution(end))).toEqual({ session: 's', busy: false });
    }
    expect(activityFromEvent(execution('paused'))).toBeNull();
    expect(activityFromEvent(status('unknown'))).toBeNull();
    expect(activityFromEvent({ type: 'session.text.ended', data: { sessionID: 's' } })).toBeNull();
    expect(activityFromEvent({ type: 'session.status', data: {} })).toBeNull();
  });

  it('cuts a very long reply', () => {
    const [e] = entriesFromMessages([
      { id: 'm', type: 'assistant', content: [{ type: 'text', text: 'x'.repeat(MAX_TRANSCRIPT_CHARS + 10) }] },
    ]);
    expect(e!.text.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS);
    expect(e!.text).toMatch(/cut; the full text is in the terminal/);
  });

  it('finds only servers on this machine', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lba-oc-'));
    try {
      mkdirSync(join(dir, 'opencode'));
      writeFileSync(join(dir, 'opencode', 'service.json'), JSON.stringify({ url: 'http://127.0.0.1:28894', password: 'p' }));
      expect(discoverServers({ XDG_STATE_HOME: dir })).toEqual([{ url: 'http://127.0.0.1:28894', password: 'p' }]);
      expect(
        discoverServers({ XDG_STATE_HOME: dir, LBA_OPENCODE_URL: 'http://localhost:4199', LBA_OPENCODE_PASSWORD: 'q' }),
      ).toEqual([
        { url: 'http://localhost:4199', password: 'q' },
        { url: 'http://127.0.0.1:28894', password: 'p' },
      ]);
      writeFileSync(join(dir, 'opencode', 'service.json'), JSON.stringify({ url: 'http://10.0.0.5:1', password: 'p' }));
      expect(discoverServers({ XDG_STATE_HOME: dir })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(isLocalUrl('https://127.0.0.1:1')).toBe(false);
    expect(isLocalUrl('http://[::1]:1')).toBe(true);
  });
});

/** A stand-in for OpenCode's server: one session, its messages, the event stream and the prompt route. */
function fakeOpenCode() {
  const password = 'secret';
  const prompts: string[] = [];
  const interrupts: string[] = [];
  const active: Record<string, unknown> = {};
  const streams: ServerResponse[] = [];
  const messages: unknown[] = [{ id: 'msg_1', type: 'user', text: 'Find the cheapest mug' }];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.authorization !== `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`) {
      res.writeHead(401).end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/api/event') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'server.connected', data: {} })}\n\n`);
      streams.push(res);
      return;
    }
    if (url.pathname === '/api/session/ses_1') return void res.end(JSON.stringify({ data: { id: 'ses_1' } }));
    if (url.pathname === '/api/session/ses_1/message') return void res.end(JSON.stringify({ data: messages }));
    if (url.pathname === '/api/session/active') return void res.end(JSON.stringify({ data: active }));
    if (url.pathname === '/api/session/ses_1/interrupt' && req.method === 'POST') {
      interrupts.push('ses_1');
      return void res.end(JSON.stringify({ data: { interrupted: true } }));
    }
    if (url.pathname === '/api/session/ses_1/prompt' && req.method === 'POST') {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        prompts.push((JSON.parse(body) as { text: string }).text);
        res.end(JSON.stringify({ data: {} }));
      });
      return;
    }
    res.writeHead(404).end();
  });
  return {
    password,
    prompts,
    interrupts,
    active,
    emit: (event: unknown) => streams.forEach((s) => s.write(`data: ${JSON.stringify(event)}\n\n`)),
    start: () =>
      new Promise<string>((resolve) =>
        server.listen(0, '127.0.0.1', () => {
          const a = server.address();
          resolve(`http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`);
        }),
      ),
    stop: () => {
      streams.forEach((s) => s.destroy());
      return new Promise<void>((r) => server.close(() => r()));
    },
  };
}

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
});

describe('OpenCodeLink', () => {
  it('sends the earlier messages, then new ones once each, and hands prompts to the session', async () => {
    const oc = fakeOpenCode();
    const url = await oc.start();
    const sent: Array<{ thread: string; entries: TranscriptEntry[] }> = [];
    const link = new OpenCodeLink({
      logger: quiet,
      send: (thread, entries) => sent.push({ thread, entries }),
      servers: () => [{ url, password: oc.password }],
    });
    cleanup = async () => {
      link.close();
      await oc.stop();
    };
    expect(await link.watch('ses_1')).toBe(true);
    expect(sent).toEqual([{ thread: 'ses_1', entries: [{ id: 'msg_1', role: 'user', text: 'Find the cheapest mug' }] }]);
    await sleep(100);
    oc.emit({
      type: 'session.text.ended',
      data: { sessionID: 'ses_1', assistantMessageID: 'msg_2', ordinal: 0, text: 'Opening the shop.' },
    });
    oc.emit({
      type: 'session.text.ended',
      data: { sessionID: 'ses_other', assistantMessageID: 'msg_9', ordinal: 0, text: 'not ours' },
    });
    // The user message again (as an enqueued event) is not sent twice.
    oc.emit({
      type: 'session.inbox.enqueued',
      data: { sessionID: 'ses_1', inboxID: 'msg_1', item: { type: 'user', payload: { text: 'Find the cheapest mug' } } },
    });
    await sleep(150);
    expect(sent.slice(1)).toEqual([
      { thread: 'ses_1', entries: [{ id: 'msg_2:0', role: 'assistant', text: 'Opening the shop.' }] },
    ]);
    expect(await link.prompt('ses_1', 'Use the blue one')).toEqual({ ok: true });
    expect(oc.prompts).toEqual(['Use the blue one']);
    // After the browser restarted, the conversation starts empty: everything is sent again.
    sent.length = 0;
    link.resend('ses_1');
    await sleep(100);
    expect(sent).toEqual([{ thread: 'ses_1', entries: [{ id: 'msg_1', role: 'user', text: 'Find the cheapest mug' }] }]);
  });

  it('says when the session works on a turn, once per change, and stops it on request', async () => {
    const oc = fakeOpenCode();
    const url = await oc.start();
    const activity: string[] = [];
    oc.active.ses_1 = { type: 'busy' };
    const link = new OpenCodeLink({
      logger: quiet,
      send: () => {},
      activity: (thread, busy) => activity.push(`${thread} ${busy ? 'busy' : 'idle'}`),
      servers: () => [{ url, password: oc.password }],
    });
    cleanup = async () => {
      link.close();
      await oc.stop();
    };
    // Linked mid-turn: busy, from the list of active sessions.
    expect(await link.watch('ses_1')).toBe(true);
    expect(activity).toEqual(['ses_1 busy']);
    await sleep(100);
    const status = (sessionID: string, type: string) => ({ type: 'session.status', data: { sessionID, status: { type } } });
    oc.emit(status('ses_1', 'busy'));
    oc.emit(status('ses_other', 'idle'));
    oc.emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_1' } });
    oc.emit(status('ses_1', 'idle'));
    await sleep(150);
    expect(activity).toEqual(['ses_1 busy', 'ses_1 idle']);
    // After the browser restarted, the state is sent again with the transcript.
    link.resend('ses_1');
    await sleep(100);
    expect(activity.at(-1)).toBe('ses_1 idle');
    expect(activity).toHaveLength(3);
    expect(await link.interrupt('ses_1')).toBe(true);
    expect(oc.interrupts).toEqual(['ses_1']);
    expect(await link.interrupt('ses_unknown')).toBe(false);
  });

  it('leaves a session no server knows unlinked', async () => {
    const oc = fakeOpenCode();
    const url = await oc.start();
    const link = new OpenCodeLink({ logger: quiet, send: () => {}, servers: () => [{ url, password: oc.password }] });
    cleanup = async () => {
      link.close();
      await oc.stop();
    };
    expect(await link.watch('ses_unknown')).toBe(false);
    expect((await link.prompt('ses_unknown', 'hi')).ok).toBe(false);
    expect(oc.prompts).toEqual([]);
  });

  it('does not link with a wrong password', async () => {
    const oc = fakeOpenCode();
    const url = await oc.start();
    const link = new OpenCodeLink({ logger: quiet, send: () => {}, servers: () => [{ url, password: 'wrong' }] });
    cleanup = async () => {
      link.close();
      await oc.stop();
    };
    expect(await link.watch('ses_1')).toBe(false);
  });
});
