import { z } from 'zod';

// contracts/strata-api.md: GET {endpoint}/health
export const HealthSchema = z.object({
  status: z.string(),
  max_context: z.number().int().positive(),
  model: z.string(),
  images: z.boolean().default(false),
  api_key: z.boolean().default(false),
  loaded: z.boolean().default(true),
  service: z.string().optional(),
});
export type Health = z.infer<typeof HealthSchema>;

export type StrataStatus =
  | { reachable: true; endpoint: string; health: Health }
  | { reachable: false; endpoint: string; error: string };

export const DEFAULT_ENDPOINT = 'http://127.0.0.1:8080';

export function normalizeEndpoint(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

export async function checkHealth(
  endpoint: string,
  apiKey = '',
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 4000,
): Promise<StrataStatus> {
  const base = normalizeEndpoint(endpoint);
  try {
    const res = await fetchImpl(`${base}/health`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { reachable: false, endpoint: base, error: `HTTP ${res.status}` };
    const parsed = HealthSchema.safeParse(await res.json());
    if (!parsed.success) return { reachable: false, endpoint: base, error: 'not a Strata /health response' };
    return { reachable: true, endpoint: base, health: parsed.data };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { reachable: false, endpoint: base, error: msg };
  }
}
