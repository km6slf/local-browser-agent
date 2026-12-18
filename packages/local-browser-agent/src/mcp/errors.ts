import type { ClientResult } from '../protocol.js';

/** Messages from contracts/mcp-server.md ("Errors"). */
export const MSG = {
  STARTING_BROWSER: 'Opening the browser (this takes up to 30 s the first time)…',
  NO_BROWSER:
    'No browser is connected. Run `local-browser-agent launch`, or open nanobrowser and check that it is paired.',
  NOT_PAIRED:
    'nanobrowser is not paired. In nanobrowser Settings → Outside agents, copy the token and run `local-browser-agent pair <token>`.',
  DECLINED:
    'The user declined this action. Do not try to do it another way (other buttons, keyboard shortcuts, other pages).',
  USER_STEP: "This step is the user's (payment / password / access grant). Ask the user to do it in the browser.",
  STALE_SUFFIX: 'Take a new snapshot.',
  // The user pressed Stop in the side panel (code USER_STOPPED, or receipt.user "stopped").
  STOPPED: 'The user stopped this action in the browser. Do not try to do it another way unless the user asks.',
  // An approval card went unanswered until the daemon's deadline (code APPROVAL_TIMEOUT).
  NOT_APPROVED:
    'The user did not approve this action in the browser, so it was not done. Do not retry it or do it another way ' +
    '(other buttons, keyboard shortcuts, other pages). Tell the user it is waiting for their approval in the side panel.',
  timeout: (s: number) => `The browser did not answer within ${s} s.`,
} as const;

export type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface McpToolResult {
  [key: string]: unknown;
  content: McpContent[];
  isError?: boolean;
}

export function errorResult(text: string): McpToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

function passContent(items: unknown[] | undefined): McpContent[] {
  const out: McpContent[] = [];
  for (const it of items ?? []) {
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    if (o.type === 'text' && typeof o.text === 'string') out.push({ type: 'text', text: o.text });
    else if (o.type === 'image' && typeof o.data === 'string' && typeof o.mimeType === 'string')
      out.push({ type: 'image', data: o.data, mimeType: o.mimeType });
  }
  return out;
}

/** Map a daemon result (bridge `result` shape) to an MCP CallToolResult. */
export function mapResult(r: ClientResult): McpToolResult {
  if (r.ok) {
    const user = r.receipt?.user;
    if (user === 'declined') return errorResult(MSG.DECLINED);
    if (user === 'stopped') return errorResult(MSG.STOPPED);
    const content = passContent(r.content);
    return { content: content.length > 0 ? content : [{ type: 'text', text: 'Done.' }] };
  }
  const code = (r.error?.code ?? '').toUpperCase();
  const message = (r.error?.message ?? '').trim();
  if (code === 'NOT_CONNECTED') return errorResult(MSG.NO_BROWSER);
  if (code === 'NOT_PAIRED') return errorResult(MSG.NOT_PAIRED);
  if (code === 'USER_DECLINED' || code === 'DECLINED') return errorResult(MSG.DECLINED);
  if (code === 'USER_STEP') return errorResult(MSG.USER_STEP);
  if (code === 'USER_STOPPED') return errorResult(MSG.STOPPED);
  if (code === 'APPROVAL_TIMEOUT') return errorResult(MSG.NOT_APPROVED);
  if (code === 'TIMEOUT') {
    if (message.startsWith('The browser did not answer within')) return errorResult(message);
    return errorResult(MSG.timeout(30));
  }
  if (code.startsWith('STALE') || code.startsWith('REF')) {
    return errorResult(`${message || 'The element reference is no longer valid.'} ${MSG.STALE_SUFFIX}`);
  }
  return errorResult(message || `The browser reported an error (${code || 'UNKNOWN'}).`);
}
