const API = 'https://api.cloudflare.com/client/v4';
const QUEUES_PER_PAGE = 100;
const ANSWER_WITHIN_MS = 30_000;

export interface Access {
  accountId: string;
  /** A Cloudflare API token that may read and write Queues. */
  token: string;
}

/** A queue as Cloudflare lists it. */
export interface Queue {
  queue_id: string;
  queue_name: string;
}

/** Cloudflare's own figures, which can lag behind. */
interface Metrics {
  backlog_count: number;
  /** 0 when Cloudflare doesn't know. */
  oldest_message_timestamp_ms: number;
}

export interface RawMessage {
  id: string;
  body: string;
  timestamp_ms: number;
  attempts: number;
  metadata?: { 'CF-Content-Type'?: string };
}

export interface PulledMessage extends RawMessage {
  lease_id: string;
}

export interface NewMessage {
  body: unknown;
  content_type: 'json' | 'text';
}

interface Answer {
  success?: boolean;
  result?: unknown;
  errors?: { code?: unknown }[];
}

interface Call {
  /** What the call does, for the error. */
  action: string;
  path: string;
  /** Sent as JSON, by POST. Without one the call is a GET. */
  body?: unknown;
}

/**
 * One call to Cloudflare. Its error names the action, the HTTP status and Cloudflare's error codes and nothing else,
 * since the original error can quote the token or a message.
 */
async function call(access: Access, { action, path, body }: Call): Promise<unknown> {
  let cause = 'no answer';
  try {
    const response = await fetch(`${API}/accounts/${access.accountId}/queues${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${access.token}`, 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
    });
    cause = `HTTP ${response.status}`;
    const { success, result, errors = [] } = (await response.json()) as Answer;
    if (response.ok && success === true) return result;
    for (const { code } of errors) if (typeof code === 'number') cause += `, code ${code}`;
  } catch {
    // `cause` says how far the call came.
  }
  throw new Error(`Cloudflare failed to ${action}: ${cause}`);
}

export async function listQueues(access: Access): Promise<Queue[]> {
  const queues: Queue[] = [];
  for (let page = 1; ; page++) {
    const path = `?page=${page}&per_page=${QUEUES_PER_PAGE}`;
    const found = (await call(access, { action: 'list the queues', path })) as Queue[];
    queues.push(...found);
    if (found.length < QUEUES_PER_PAGE) return queues;
  }
}

export async function readMetrics(access: Access, queue: Queue): Promise<Metrics> {
  const path = `/${queue.queue_id}/metrics`;
  return (await call(access, { action: `count ${queue.queue_name}`, path })) as Metrics;
}

/** Up to `count` messages, which stay where they are. */
export async function peek(access: Access, queue: Queue, count: number): Promise<RawMessage[]> {
  const { messages } = (await call(access, {
    action: `look at ${queue.queue_name}`,
    path: `/${queue.queue_id}/messages/peek`,
    body: { batch_size: count },
  })) as { messages: RawMessage[] };
  return messages;
}

/** Up to `batch_size` messages, which nobody else gets until `visibility_timeout_ms` is over. */
export async function pull(
  access: Access,
  queue: Queue,
  body: { batch_size: number; visibility_timeout_ms: number },
): Promise<PulledMessage[]> {
  const { messages } = (await call(access, {
    action: `pull from ${queue.queue_name}`,
    path: `/${queue.queue_id}/messages/pull`,
    body,
  })) as { messages: PulledMessage[] };
  return messages;
}

/** Marks pulled messages as done, which deletes them. */
export async function acknowledge(access: Access, queue: Queue, leaseIds: string[]): Promise<void> {
  await call(access, {
    action: `delete from ${queue.queue_name}`,
    path: `/${queue.queue_id}/messages/ack`,
    body: { acks: leaseIds.map((lease_id) => ({ lease_id })), retries: [] },
  });
}

export async function push(access: Access, queue: Queue, messages: NewMessage[]): Promise<void> {
  await call(access, {
    action: `write to ${queue.queue_name}`,
    path: `/${queue.queue_id}/messages/batch`,
    body: { messages },
  });
}
