import { describe, expect, it } from 'vitest';
import { checkHealth, normalizeEndpoint } from '@/src/llm/health';

const ok = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('normalizeEndpoint', () => {
  it('strips trailing slashes and /v1', () => {
    expect(normalizeEndpoint('http://127.0.0.1:8080/v1/')).toBe('http://127.0.0.1:8080');
    expect(normalizeEndpoint(' http://h:1// ')).toBe('http://h:1');
  });
});

describe('checkHealth', () => {
  const strata = { status: 'ok', max_context: 131072, model: 'qwen4-35b-a3b-compact', family: 'qwen4',
    images: true, api_key: false, image_generation: false, loaded: true, service: 'strata' };

  it('parses a real Strata /health response', async () => {
    const s = await checkHealth('http://x', '', ok(strata));
    expect(s.reachable).toBe(true);
    if (s.reachable) expect(s.health).toMatchObject({ images: true, max_context: 131072 });
  });

  it('reports HTTP errors', async () => {
    const s = await checkHealth('http://x', 'k', ok({}, 401));
    expect(s).toMatchObject({ reachable: false, error: 'HTTP 401' });
  });

  it('rejects non-Strata JSON', async () => {
    const s = await checkHealth('http://x', '', ok({ hello: 1 }));
    expect(s.reachable).toBe(false);
  });

  it('reports network failures', async () => {
    const boom = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    expect(await checkHealth('http://x', '', boom)).toMatchObject({ reachable: false, error: 'Failed to fetch' });
  });
});
