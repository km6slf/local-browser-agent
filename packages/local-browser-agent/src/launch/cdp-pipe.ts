// DevTools over the browser's own pipe (--remote-debugging-pipe): the launcher talks to the browser it started through
// file descriptors 3 and 4, so no port is opened that other programs on the machine could use. Messages are JSON, each
// ended by a NUL byte.
import type { Readable, Writable } from 'node:stream';

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

export class CdpPipe {
  #id = 0;
  #pending = new Map<number, Pending>();
  #buffer = '';
  #listeners = new Set<(event: CdpEvent) => void>();
  #closed = false;

  constructor(
    private readonly toBrowser: Writable,
    fromBrowser: Readable,
  ) {
    fromBrowser.setEncoding('utf8');
    fromBrowser.on('data', (chunk: string) => {
      this.#buffer += chunk;
      let end: number;
      while ((end = this.#buffer.indexOf('\0')) >= 0) {
        const raw = this.#buffer.slice(0, end);
        this.#buffer = this.#buffer.slice(end + 1);
        this.#message(raw);
      }
    });
    fromBrowser.on('close', () => this.#close());
    toBrowser.on('error', () => this.#close());
  }

  get closed(): boolean {
    return this.#closed;
  }

  #message(raw: string): void {
    let message: { id?: number; result?: unknown; error?: { message?: string } } & Partial<CdpEvent>;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof message.id === 'number') {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message ?? 'CDP error'));
      else pending.resolve(message.result);
      return;
    }
    if (typeof message.method === 'string') {
      const event: CdpEvent = {
        method: message.method,
        params: (message.params ?? {}) as Record<string, unknown>,
        ...(message.sessionId ? { sessionId: message.sessionId } : {}),
      };
      for (const listener of this.#listeners) listener(event);
    }
  }

  #close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) pending.reject(new Error('The browser closed.'));
    this.#pending.clear();
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.#closed) return Promise.reject(new Error('The browser closed.'));
    const id = ++this.#id;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.toBrowser.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
    });
  }

  on(listener: (event: CdpEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
