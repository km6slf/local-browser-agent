// How much of each prompt a llama.cpp server reads again when two conversations take turns on it, as OpenCode and
// nanobrowser's own agent do when they share one local model (T028, the llama.cpp counterpart of Strata's
// conversation cache). Each turn sends the conversation so far plus a new page read, asks for a few tokens, and
// records the server's own timings: how many prompt tokens came from its cache (`cache_n`) and how many it had to
// read (`prompt_n`), and how long that took.
//
//   node scripts/cache-bench.mjs --url http://127.0.0.1:8080 [--rounds 4] [--label np1]
//
// The texts are invented filler of realistic sizes: conversation A as OpenCode with the browser tools (a ~14K-token
// prefix, ~1.5K per page read), conversation B as nanobrowser's side panel agent (~6K prefix, ~1K per step).
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:8080' },
    rounds: { type: 'string', default: '4' },
    label: { type: 'string', default: '' },
    model: { type: 'string', default: 't-inkling-2-mini-prime' },
  },
});
const rounds = Number(values.rounds);

// Deterministic filler: words from a small list, so each conversation's text is the same in every run.
const WORDS = 'the page shows a list of items with prices and buttons for each one in the cart table row heading link form field label value'.split(' ');
function filler(seed, approxTokens) {
  let x = seed;
  const out = [];
  for (let i = 0; i < approxTokens; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out.push(WORDS[x % WORDS.length]);
  }
  return out.join(' ');
}

function conversation(name, seed, prefixTokens, stepTokens) {
  const messages = [{ role: 'system', content: `You are ${name}. ${filler(seed, prefixTokens)}` }];
  let step = 0;
  return {
    name,
    next() {
      step++;
      messages.push({ role: 'user', content: `Step ${step}. Page content: ${filler(seed + step, stepTokens)} What next?` });
      return messages;
    },
    answer(text) {
      messages.push({ role: 'assistant', content: text || 'ok' });
    },
  };
}

async function turn(conv) {
  const started = Date.now();
  const res = await fetch(`${values.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: values.model, messages: conv.next(), max_tokens: 8, temperature: 0, cache_prompt: true }),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const body = await res.json();
  conv.answer(body.choices?.[0]?.message?.content ?? '');
  const t = body.timings ?? {};
  return {
    conversation: conv.name,
    promptTokens: body.usage?.prompt_tokens,
    cached: t.cache_n,
    read: t.prompt_n,
    promptMs: Math.round(t.prompt_ms ?? 0),
    wallMs: Date.now() - started,
  };
}

const a = conversation('OpenCode', 7, 14_000, 1_500);
const b = conversation('nanobrowser', 11, 6_000, 1_000);
const rows = [];
for (let r = 0; r < rounds; r++) {
  for (const conv of [a, b]) {
    const row = { round: r + 1, ...(await turn(conv)) };
    rows.push(row);
    console.log(JSON.stringify({ label: values.label, ...row }));
  }
}
const sum = (k, from = 2) => rows.slice(from).reduce((s, x) => s + (x[k] ?? 0), 0);
console.log(
  JSON.stringify({
    label: values.label,
    summary: 'after the first round',
    readTokens: sum('read'),
    cachedTokens: sum('cached'),
    promptSeconds: +(sum('promptMs') / 1000).toFixed(1),
  }),
);
