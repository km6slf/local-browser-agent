import { callDeadline } from '../src/daemon/server.js';
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readPairing } from '../src/state.js';
import { autoSessions, client, connectedExtension, extension, setup, sleep, TOOLS, type Ctx } from './helpers.js';

let ctx: Ctx | null = null;
afterEach(async () => {
  await ctx?.cleanup();
  ctx = null;
});

describe('/bridge auth', () => {
  it('closes 4403 for a non-extension origin', async () => {
    ctx = await setup();
    const ext = extension(ctx, 'https://evil.example');
    expect((await ext.closed).code).toBe(4403);
  });

  it('closes 4403 without an Origin header', async () => {
    ctx = await setup();
    const ext = extension(ctx, null);
    expect((await ext.closed).code).toBe(4403);
  });

  it('closes 4403 when the origin is not the pinned extension ID', async () => {
    ctx = await setup({ extensionId: 'pinnedpinnedpinnedpinnedpinnedpi' });
    const ext = extension(ctx);
    expect((await ext.closed).code).toBe(4403);
  });

  it('closes 4401 for a bad token', async () => {
    ctx = await setup();
    const ext = extension(ctx);
    await ext.opened;
    ext.send({ type: 'hello', protocol: 1, token: 'x'.repeat(43), tools: [] });
    expect((await ext.closed).code).toBe(4401);
  });

  it('closes 4401 when the daemon is not paired', async () => {
    ctx = await setup({ pair: false });
    const ext = extension(ctx);
    await ext.opened;
    ext.send({ type: 'hello', protocol: 1, token: ctx.token, tools: [] });
    expect((await ext.closed).code).toBe(4401);
  });

  it('closes 4426 for a protocol mismatch', async () => {
    ctx = await setup();
    const ext = extension(ctx);
    await ext.opened;
    ext.send({ type: 'hello', protocol: 2, token: ctx.token, tools: [] });
    expect((await ext.closed).code).toBe(4426);
  });

  it('closes 4408 when no hello arrives in time', async () => {
    ctx = await setup({ helloTimeoutMs: 150 });
    const ext = extension(ctx);
    expect((await ext.closed).code).toBe(4408);
  });

  it('pins the extension ID on the first successful hello', async () => {
    ctx = await setup();
    expect(readPairing(ctx.paths)?.extensionId).toBeUndefined();
    const ext = await connectedExtension(ctx);
    const p = readPairing(ctx.paths);
    expect(p?.extensionId).toBe('abc');
    expect(p?.browser).toBe('chrome');
    ext.close();
    await ext.closed;
    const other = extension(ctx, 'chrome-extension://abd');
    expect((await other.closed).code).toBe(4403);
    const again = await connectedExtension(ctx);
    again.close();
  });

  it('replaces the old extension connection with a new valid one', async () => {
    ctx = await setup();
    const a = await connectedExtension(ctx);
    const b = await connectedExtension(ctx);
    expect((await a.closed).code).toBe(4000);
    b.close();
  });

  it('drops an extension that sends a frame over 4 MiB', async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    ext.ws.send('x'.repeat(4 * 1024 * 1024 + 10));
    expect((await ext.closed).code).toBe(1009);
  });

  it('pings and drops an extension that never answers', async () => {
    ctx = await setup({ pingIntervalMs: 40, pongTimeoutMs: 150 });
    const ext = await connectedExtension(ctx);
    await ext.next('ping');
    const closed = await ext.closed;
    expect(closed.code).not.toBe(1000);
  });

  it('keeps an extension that answers pings', async () => {
    ctx = await setup({ pingIntervalMs: 40, pongTimeoutMs: 150 });
    const ext = await connectedExtension(ctx);
    ext.ws.on('message', (d) => {
      if (JSON.parse(d.toString()).type === 'ping') ext.send({ type: 'pong' });
    });
    await sleep(400);
    expect(ext.ws.readyState).toBe(ext.ws.OPEN);
    ext.close();
  });

  it('names its features in the welcome', async () => {
    ctx = await setup();
    const ext = extension(ctx);
    await ext.opened;
    ext.send({ type: 'hello', protocol: 1, token: ctx.token, tools: [] });
    expect((await ext.next('welcome')).features).toEqual(['transcript', 'prompt', 'activity', 'interrupt']);
    ext.close();
  });

  it('answers the extension ping with pong', async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    ext.send({ type: 'ping' });
    await ext.next('pong');
    ext.close();
  });
});

describe('/client auth', () => {
  it('refuses a connection with an Origin header (403)', async () => {
    ctx = await setup();
    const c = client(ctx, { origin: 'https://example.com' });
    expect(await c.rejected).toBe(403);
  });

  it('refuses a connection with a chrome-extension Origin too', async () => {
    ctx = await setup();
    const c = client(ctx, { origin: 'chrome-extension://abc' });
    expect(await c.rejected).toBe(403);
  });

  it('refuses a missing client token (401)', async () => {
    ctx = await setup();
    const c = client(ctx, { token: null });
    expect(await c.rejected).toBe(401);
  });

  it('refuses a wrong client token (401)', async () => {
    ctx = await setup();
    const c = client(ctx, { token: 'wrong-token' });
    expect(await c.rejected).toBe(401);
  });

  it('creates a base64url client token of 32 bytes', async () => {
    ctx = await setup();
    const t = readFileSync(ctx.paths.clientToken, 'utf8').trim();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('relay', () => {
  it('relays the tool list and pushes tools-changed', async () => {
    ctx = await setup();
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'tools' });
    expect(await c.next('tools')).toEqual({ type: 'tools', connected: false, paired: true, tools: [] });
    const ext = await connectedExtension(ctx, {
      tools: [...TOOLS, { name: 'devtools', description: 'no', inputSchema: {}, readOnly: false }, { bogus: true }],
    });
    await c.next('tools-changed');
    c.send({ type: 'tools' });
    const t = await c.next('tools');
    expect(t.connected).toBe(true);
    expect(t.tools.map((x: any) => x.name)).toEqual(['navigate', 'snapshot']);
    ext.close();
    await c.next('tools-changed');
    c.send({ type: 'tools' });
    expect((await c.next('tools')).connected).toBe(false);
    c.close();
  });

  it('returns NOT_CONNECTED without an extension, NOT_PAIRED without pairing', async () => {
    ctx = await setup();
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: '1', tool: 'snapshot', args: {} });
    const r = await c.next('result');
    expect(r).toMatchObject({ id: '1', ok: false, error: { code: 'NOT_CONNECTED' } });
    c.close();
    await ctx.cleanup();
    ctx = await setup({ pair: false });
    const c2 = client(ctx);
    await c2.opened;
    c2.send({ type: 'call', id: '1', tool: 'snapshot', args: {} });
    expect((await c2.next('result')).error.code).toBe('NOT_PAIRED');
    c2.close();
  });

  it('opens a session, relays a call and its result, and closes the session on disconnect', async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: 'c1', tool: 'navigate', args: { url: 'http://127.0.0.1/' }, client: 'opencode' });
    const open = await ext.next('session.open');
    expect(open.client).toBe('opencode');
    expect(typeof open.session).toBe('string');
    ext.send({ type: 'session.opened', session: open.session });
    const call = await ext.next('call');
    expect(call).toMatchObject({ session: open.session, tool: 'navigate', args: { url: 'http://127.0.0.1/' }, deadlineMs: 30000 });
    ext.send({ type: 'result', id: call.id, ok: true, content: [{ type: 'text', text: 'done' }], receipt: { user: 'approved' } });
    expect(await c.next('result')).toEqual({
      type: 'result', id: 'c1', ok: true, content: [{ type: 'text', text: 'done' }], receipt: { user: 'approved' },
    });
    // Second call reuses the session.
    c.send({ type: 'call', id: 'c2', tool: 'snapshot', args: {} });
    const call2 = await ext.next('call');
    expect(call2.session).toBe(open.session);
    expect(ext.has('session.open')).toBe(false);
    ext.send({ type: 'result', id: call2.id, ok: false, error: { code: 'STALE_REF', message: 'Ref e5 is stale.' } });
    expect((await c.next('result')).error).toEqual({ code: 'STALE_REF', message: 'Ref e5 is stale.' });
    c.close();
    expect((await ext.next('session.close')).session).toBe(open.session);
    ext.close();
  });

  it('gives each client its own session', async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const a = client(ctx);
    const b = client(ctx);
    await Promise.all([a.opened, b.opened]);
    a.send({ type: 'call', id: '1', tool: 'snapshot', args: {} });
    const ca = await ext.next('call');
    b.send({ type: 'call', id: '1', tool: 'snapshot', args: {} });
    const cb = await ext.next('call');
    expect(ca.session).not.toBe(cb.session);
    expect(ca.id).not.toBe(cb.id);
    ext.send({ type: 'result', id: cb.id, ok: true, content: [{ type: 'text', text: 'B' }] });
    ext.send({ type: 'result', id: ca.id, ok: true, content: [{ type: 'text', text: 'A' }] });
    expect((await a.next('result')).content[0].text).toBe('A');
    expect((await b.next('result')).content[0].text).toBe('B');
    a.close();
    b.close();
    ext.close();
  });

  it('gives each thread of a client its own session', async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: '1', tool: 'snapshot', args: {}, thread: 'ses_a' });
    const a = await ext.next('call');
    c.send({ type: 'call', id: '2', tool: 'snapshot', args: {}, thread: 'ses_b' });
    const b = await ext.next('call');
    c.send({ type: 'call', id: '3', tool: 'snapshot', args: {}, thread: 'ses_a' });
    const a2 = await ext.next('call');
    expect(a.session).not.toBe(b.session);
    expect(a2.session).toBe(a.session);
    c.close();
    const closed = [(await ext.next('session.close')).session, (await ext.next('session.close')).session];
    expect(closed.sort()).toEqual([a.session, b.session].sort());
    ext.close();
  });

  it("relays a thread's transcript to its session, and only once that session is open", async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    const entries = [{ id: 'msg_1', role: 'user', text: 'Find a mug' }];
    c.send({ type: 'transcript', thread: 'ses_a', entries });
    await sleep(100);
    expect(ext.has('transcript')).toBe(false);
    c.send({ type: 'call', id: '1', tool: 'snapshot', args: {}, thread: 'ses_a' });
    const call = await ext.next('call');
    c.send({ type: 'transcript', thread: 'ses_a', entries });
    expect(await ext.next('transcript')).toEqual({ type: 'transcript', session: call.session, entries });
    c.close();
    ext.close();
  });

  it('opens a thread again after the browser reconnects and asks for its whole transcript', async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: '1', tool: 'snapshot', args: {}, thread: 'ses_a' });
    await ext.next('call');
    const again = await connectedExtension(ctx);
    autoSessions(again);
    c.send({ type: 'transcript', thread: 'ses_a', entries: [{ id: 'msg_2:0', role: 'assistant', text: 'Done.' }] });
    const open = await again.next('session.open');
    expect(await c.next('thread.reopened')).toEqual({ type: 'thread.reopened', thread: 'ses_a' });
    const entries = [{ id: 'msg_1', role: 'user', text: 'Find a mug' }];
    c.send({ type: 'transcript', thread: 'ses_a', entries });
    expect(await again.next('transcript')).toEqual({ type: 'transcript', session: open.session, entries });
    c.close();
    again.close();
  });

  it('routes a prompt from the side panel to the thread and its answer back', async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: '1', tool: 'snapshot', args: {}, thread: 'ses_a' });
    const call = await ext.next('call');
    ext.send({ type: 'prompt', id: 'p1', session: call.session, text: 'Use the blue one' });
    const prompt = await c.next('prompt');
    expect(prompt).toMatchObject({ thread: 'ses_a', text: 'Use the blue one' });
    c.send({ type: 'prompt.result', id: prompt.id, ok: true });
    expect(await ext.next('prompt.result')).toEqual({ type: 'prompt.result', id: 'p1', ok: true });
    // A session the daemon does not know, and the default thread, cannot take prompts.
    ext.send({ type: 'prompt', id: 'p2', session: 'nope', text: 'hi' });
    expect(await ext.next('prompt.result')).toMatchObject({ id: 'p2', ok: false });
    c.send({ type: 'call', id: '2', tool: 'snapshot', args: {} });
    const plain = await ext.next('call');
    ext.send({ type: 'prompt', id: 'p3', session: plain.session, text: 'hi' });
    expect(await ext.next('prompt.result')).toMatchObject({ id: 'p3', ok: false });
    // A prompt still waiting when the client leaves is answered as not delivered.
    ext.send({ type: 'prompt', id: 'p4', session: call.session, text: 'still there?' });
    await c.next('prompt');
    c.close();
    expect(await ext.next('prompt.result')).toMatchObject({ id: 'p4', ok: false });
    ext.close();
  });

  it("relays a thread's turns once its session is open, sending the last state when it opens", async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    // A turn starts before its first browser call: kept, and sent when the call opens the session.
    c.send({ type: 'activity', thread: 'ses_a', busy: true });
    await sleep(100);
    expect(ext.has('activity')).toBe(false);
    c.send({ type: 'call', id: '1', tool: 'snapshot', args: {}, thread: 'ses_a' });
    const call = await ext.next('call');
    expect(await ext.next('activity')).toEqual({ type: 'activity', session: call.session, busy: true });
    c.send({ type: 'activity', thread: 'ses_a', busy: false });
    expect(await ext.next('activity')).toEqual({ type: 'activity', session: call.session, busy: false });
    c.close();
    ext.close();
  });

  it('routes Stop from the side panel to the thread, and nowhere for unknown sessions', async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: '1', tool: 'snapshot', args: {}, thread: 'ses_a' });
    const call = await ext.next('call');
    ext.send({ type: 'interrupt', session: 'nope' });
    ext.send({ type: 'interrupt', session: call.session });
    expect(await c.next('thread.interrupt')).toEqual({ type: 'thread.interrupt', thread: 'ses_a' });
    await sleep(100);
    expect(c.has('thread.interrupt')).toBe(false);
    c.close();
    ext.close();
  });

  it("gives a linked connection a thread's conversation: transcript, activity, prompts and Stop", async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const mcp = client(ctx);
    const pi = client(ctx);
    await Promise.all([mcp.opened, pi.opened]);
    pi.send({ type: 'link', thread: 'pi:s1' });
    // A turn starts before the first browser call: kept until the call opens the session.
    pi.send({ type: 'activity', thread: 'pi:s1', busy: true });
    await sleep(100);
    mcp.send({ type: 'call', id: '1', tool: 'snapshot', args: {}, thread: 'pi:s1' });
    const call = await ext.next('call');
    expect(await ext.next('activity')).toEqual({ type: 'activity', session: call.session, busy: true });
    // The session opened: the linked connection is asked for the conversation so far, and it goes there.
    expect(await pi.next('thread.reopened')).toEqual({ type: 'thread.reopened', thread: 'pi:s1' });
    expect(mcp.has('thread.reopened')).toBe(false);
    const entries = [{ id: 'e1', role: 'user', text: 'Find a mug' }];
    pi.send({ type: 'transcript', thread: 'pi:s1', entries });
    expect(await ext.next('transcript')).toEqual({ type: 'transcript', session: call.session, entries });
    // Prompts and Stop go to the linked connection, which answers.
    ext.send({ type: 'prompt', id: 'p1', session: call.session, text: 'Use the blue one' });
    const prompt = await pi.next('prompt');
    expect(prompt).toMatchObject({ thread: 'pi:s1', text: 'Use the blue one' });
    pi.send({ type: 'prompt.result', id: prompt.id, ok: true });
    expect(await ext.next('prompt.result')).toEqual({ type: 'prompt.result', id: 'p1', ok: true });
    ext.send({ type: 'interrupt', session: call.session });
    expect(await pi.next('thread.interrupt')).toEqual({ type: 'thread.interrupt', thread: 'pi:s1' });
    expect(mcp.has('prompt') || mcp.has('thread.interrupt')).toBe(false);
    // Linking after the session opened asks for the conversation at once; after unlink, prompts go to the caller.
    pi.send({ type: 'unlink', thread: 'pi:s1' });
    ext.send({ type: 'prompt', id: 'p2', session: call.session, text: 'hi' });
    expect(await mcp.next('prompt')).toMatchObject({ thread: 'pi:s1' });
    pi.send({ type: 'link', thread: 'pi:s1' });
    expect(await pi.next('thread.reopened')).toEqual({ type: 'thread.reopened', thread: 'pi:s1' });
    // The linked connection leaving hands the thread back to the caller.
    pi.close();
    await sleep(100);
    ext.send({ type: 'interrupt', session: call.session });
    expect(await mcp.next('thread.interrupt')).toEqual({ type: 'thread.interrupt', thread: 'pi:s1' });
    mcp.close();
    ext.close();
  });

  it('cancels in-flight calls when the client disconnects', async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: '1', tool: 'snapshot', args: {} });
    const call = await ext.next('call');
    c.close();
    expect(await ext.next('cancel')).toEqual({ type: 'cancel', id: call.id });
    await ext.next('session.close');
    ext.close();
  });

  it('fails in-flight calls with NOT_CONNECTED when the extension goes away', async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: '1', tool: 'snapshot', args: {} });
    await ext.next('call');
    ext.close();
    expect((await c.next('result')).error.code).toBe('NOT_CONNECTED');
    c.close();
  });

  it('times out at the deadline and cancels the call', async () => {
    ctx = await setup({ defaultDeadlineMs: 200 });
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: '1', tool: 'snapshot', args: {} });
    const call = await ext.next('call');
    expect(call.deadlineMs).toBe(200);
    const r = await c.next('result');
    expect(r.error.code).toBe('TIMEOUT');
    expect(r.error.message).toMatch(/^The browser did not answer within \d+ s\.$/);
    expect(await ext.next('cancel')).toEqual({ type: 'cancel', id: call.id });
    // A late result is ignored.
    ext.send({ type: 'result', id: call.id, ok: true, content: [] });
    await sleep(50);
    expect(c.has('result')).toBe(false);
    c.close();
    ext.close();
  });

  it('extends the deadline while the user is being asked', async () => {
    ctx = await setup({ defaultDeadlineMs: 200, maxAwaitingUserMs: 2000 });
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: '1', tool: 'snapshot', args: {} });
    const call = await ext.next('call');
    ext.send({ type: 'progress', id: call.id, state: 'awaiting_user', card: 'approve' });
    await sleep(500);
    expect(c.has('result')).toBe(false);
    ext.send({ type: 'result', id: call.id, ok: true, content: [{ type: 'text', text: 'ok' }], receipt: { user: 'approved' } });
    expect((await c.next('result')).ok).toBe(true);
    c.close();
    ext.close();
  });

  it('reports an unanswered approval as not approved, not as a slow browser', async () => {
    ctx = await setup({ defaultDeadlineMs: 100, maxAwaitingUserMs: 300 });
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: '1', tool: 'click', args: { target: { ref: 'a1' } } });
    const call = await ext.next('call');
    ext.send({ type: 'progress', id: call.id, state: 'awaiting_user', card: 'approve' });
    const r = await c.next('result');
    expect(r.ok).toBe(false);
    expect(r.error.code).toBe('APPROVAL_TIMEOUT');
    expect(await ext.next('cancel')).toEqual({ type: 'cancel', id: call.id });
    c.close();
    ext.close();
  });

  it('masks typed text in the log', async () => {
    ctx = await setup();
    const ext = await connectedExtension(ctx);
    autoSessions(ext);
    const c = client(ctx);
    await c.opened;
    c.send({ type: 'call', id: '1', tool: 'type', args: { ref: 'e1', text: 'hunter2-secret' } });
    const call = await ext.next('call');
    expect(call.args.text).toBe('hunter2-secret');
    ext.send({ type: 'result', id: call.id, ok: true, content: [] });
    await c.next('result');
    const log = readFileSync(ctx.paths.log, 'utf8');
    expect(log).toContain('"tool":"type"');
    expect(log).not.toContain('hunter2-secret');
    expect(log).not.toContain(ctx.token);
    c.close();
    ext.close();
  });
});

describe('callDeadline', () => {
  it('gives a call the wait its timeoutMs asks for, plus room for the layer error', () => {
    expect(callDeadline({}, 30_000)).toBe(30_000);
    expect(callDeadline({ timeoutMs: 10_000 }, 30_000)).toBe(30_000);
    expect(callDeadline({ timeoutMs: 60_000 }, 30_000)).toBe(65_000);
    expect(callDeadline({ timeoutMs: 999_999 }, 30_000)).toBe(125_000);
    expect(callDeadline({ timeoutMs: 'x' }, 30_000)).toBe(30_000);
  });
});
