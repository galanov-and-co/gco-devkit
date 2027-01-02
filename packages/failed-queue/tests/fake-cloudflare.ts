/** A stand-in for the part of Cloudflare's Queues API the package uses, with its limits. */

export const ACCOUNT_ID = 'account-1';
export const TOKEN = 'token-that-stays-secret';

const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/queues`;

interface Message {
  id: string;
  /** The type it was written with, and what was written. */
  type: string;
  body: unknown;
  writtenAt: number;
  tries: number;
  leasedUntil: number;
}

interface Request {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Cloudflare hands out a `json` body as base64, and a `text` one as it is. */
const handedOut = ({ type, body }: Message) =>
  type === 'text' ? body : Buffer.from(JSON.stringify(body)).toString('base64');

export class FakeCloudflare {
  readonly queues = new Map<string, Message[]>();
  readonly requests: Request[] = [];
  now = 1_000_000;
  /** Runs before each request, for whatever happens meanwhile. */
  meanwhile: (request: Request) => void = () => undefined;
  /** Makes one request fail: `lost` before Cloudflare did anything, `unanswered` after it did it. */
  fault: { at: number; kind: 'lost' | 'unanswered' } | undefined;
  /** What the metrics say instead of the true count. */
  count: number | undefined;
  private lastId = 0;

  add(queue: string, ...bodies: unknown[]): void {
    for (const body of bodies) this.write(queue, typeof body === 'string' ? 'text' : 'json', body);
  }

  write(queue: string, type: string, body: unknown): void {
    const messages = this.queues.get(queue) ?? [];
    this.queues.set(queue, messages);
    this.now += 1;
    const id = `m${++this.lastId}`;
    messages.push({ id, type, body, writtenAt: this.now, tries: 0, leasedUntil: 0 });
  }

  bodies(queue: string): unknown[] {
    return (this.queues.get(queue) ?? []).map((message) => message.body);
  }

  readonly fetch = (url: string, init: RequestInit = {}): Promise<Response> => {
    const body = typeof init.body === 'string' ? init.body : '{}';
    const request: Request = {
      method: init.method ?? 'GET',
      path: url.replace(API, ''),
      body: JSON.parse(body) as Record<string, unknown>,
    };
    this.requests.push(request);
    if (this.requests.length > 1000) throw new Error('This run has no end');
    this.meanwhile(request);

    const kind = this.fault?.at === this.requests.length ? this.fault.kind : undefined;
    const authorized = new Headers(init.headers).get('authorization') === `Bearer ${TOKEN}`;
    const result = kind === 'lost' || !authorized ? undefined : this.answer(request);
    // The worst an error can quote: the token, what was sent and what came back.
    if (kind === 'unanswered') {
      return Promise.reject(new Error(`${TOKEN} ${body} ${JSON.stringify(result)}`));
    }
    if (result !== undefined) return Promise.resolve(Response.json({ success: true, result }));
    const errors = [{ code: 10_013, message: `${TOKEN} ${body}` }];
    return Promise.resolve(Response.json({ success: false, errors }, { status: 500 }));
  };

  private answer({ method, path, body }: Request): unknown {
    const url = new URL(path, 'https://queues');
    if (method === 'GET' && url.pathname === '/') {
      const size = Number(url.searchParams.get('per_page'));
      const start = (Number(url.searchParams.get('page')) - 1) * size;
      const all = [...this.queues.keys()].map((name) => ({
        queue_id: `id-of-${name}`,
        queue_name: name,
      }));
      return all.slice(start, start + size);
    }

    const [, name = '', action] = /^\/id-of-([^/]+)\/(.+)$/.exec(url.pathname) ?? [];
    const messages = this.queues.get(name);
    if (!messages) return undefined;
    if (method === 'GET' && action === 'metrics') {
      return {
        backlog_count: this.count ?? messages.length,
        oldest_message_timestamp_ms: messages[0]?.writtenAt ?? 0,
      };
    }
    if (method !== 'POST') return undefined;
    if (action === 'messages/peek') return { messages: this.take(messages, body).map(shown) };
    if (action === 'messages/pull') return { messages: this.pull(messages, body) };
    if (action === 'messages/ack') return this.ack(name, body);
    if (action === 'messages/batch') return this.push(name, body);
    return undefined;
  }

  private take(messages: Message[], { batch_size: size }: Request['body']): Message[] {
    if (typeof size !== 'number' || size < 1 || size > 100) throw new Error('bad batch size');
    return messages.filter(({ leasedUntil }) => leasedUntil <= this.now).slice(0, size);
  }

  private pull(messages: Message[], body: Request['body']): unknown[] {
    return this.take(messages, body).map((message) => {
      message.tries += 1;
      message.leasedUntil = this.now + Number(body['visibility_timeout_ms']);
      return { ...shown(message), lease_id: `lease-${message.id}` };
    });
  }

  private ack(name: string, body: Request['body']): unknown {
    const leases = (body['acks'] as { lease_id: string }[]).map(({ lease_id }) => lease_id);
    const messages = this.queues.get(name) ?? [];
    this.queues.set(
      name,
      messages.filter(({ id }) => !leases.includes(`lease-${id}`)),
    );
    return { ackCount: leases.length };
  }

  /** At most 100 messages and 256 KB, each with up to 100 bytes of Cloudflare's own notes. */
  private push(name: string, body: Request['body']): unknown {
    const messages = body['messages'] as { body: unknown; content_type: string }[];
    const bytes = messages.reduce((sum, message) => sum + bytesOf(message.body) + 100, 0);
    if (messages.length > 100 || bytes > 256_000) return undefined;
    for (const message of messages) this.write(name, message.content_type, message.body);
    return {};
  }
}

const shown = (message: Message) => ({
  id: message.id,
  body: handedOut(message),
  timestamp_ms: message.writtenAt,
  attempts: message.tries,
  metadata: { 'CF-Content-Type': message.type },
});
