import { asWritten } from './body.js';
import {
  acknowledge,
  listQueues,
  peek,
  pull,
  push,
  readMetrics,
  type Access,
  type NewMessage,
  type Queue,
} from './cloudflare.js';

/** The most messages Cloudflare takes or gives in one call. */
const BATCH = 100;
/** Cloudflare takes 256 KB (256,000 bytes) in one call, and adds up to 100 bytes of its own to each message. */
const BATCH_BYTES = 250_000;
const OWN_BYTES = 100;
/**
 * Far longer than one batch takes. After a stopped run, what it had pulled is free again when this is over. No run pulls
 * for longer, so nothing it leaves comes back to it.
 */
const RESERVED_MS = 5 * 60_000;

export interface FailedQueueSettings extends Access {
  /** The first words of the queues' names, such as `gco-mail`. No other queue is touched. */
  prefixes: readonly string[];
  /** The environment's code, with which the queues' names end, such as `prod`. */
  environment: string;
}

export interface FailedQueue {
  name: string;
  /** Cloudflare's count. It can lag behind, and be 0 for a moment although messages lie there. */
  count: number;
  /** When its oldest message was written, in milliseconds since 1970, or `null` if Cloudflare doesn't say. */
  oldestAt: number | null;
}

export interface FailedMessage {
  id: string;
  /** When it was written, in milliseconds since 1970. */
  writtenAt: number;
  /** How often it has been pulled from the failed queue. */
  tries: number;
  /** What was written: a value, or a text. A body of another type stays as Cloudflare gave it. */
  body: unknown;
}

/** The failed queues of the environment whose names start with one of the first words. */
export async function showFailedQueues(settings: FailedQueueSettings): Promise<FailedQueue[]> {
  const queues = await listQueues(settings);
  const failed = queues.filter(({ queue_name: name }) => normalName(settings, name) !== undefined);
  return Promise.all(
    failed.map(async (queue) => {
      const metrics = await readMetrics(settings, queue);
      return {
        name: queue.queue_name,
        count: metrics.backlog_count,
        oldestAt: metrics.oldest_message_timestamp_ms || null,
      };
    }),
  );
}

/** Up to 100 messages of a failed queue, none of which is taken out. `more` says that there may be others. */
export async function lookAtMessages(
  settings: FailedQueueSettings,
  name: string,
): Promise<{ messages: FailedMessage[]; more: boolean }> {
  normalNameOrThrow(settings, name);
  const queue = find(await listQueues(settings), name);
  const { backlog_count: count } = await readMetrics(settings, queue);
  const messages = await peek(settings, queue, BATCH);
  return {
    messages: messages.map((message) => ({
      id: message.id,
      writtenAt: message.timestamp_ms,
      tries: message.attempts,
      body: (asWritten(message) ?? message).body,
    })),
    more: messages.length === BATCH || messages.length < count,
  };
}

/**
 * Writes the messages of a failed queue back to its normal queue: those written before the call, or `limit` of them, for
 * up to 5 minutes. Each is deleted only once it is written, so a run that stops halfway loses none, but a message can
 * come twice. `skipped` counts those that can't be written back unchanged; they stay, and `left` counts them too.
 */
export async function sendAllAgain(
  settings: FailedQueueSettings,
  name: string,
  limit = Infinity,
): Promise<{ sent: number; left: number; skipped: number }> {
  const startedAt = Date.now();
  const normal = normalNameOrThrow(settings, name);
  if (limit !== Infinity && !(Number.isInteger(limit) && limit > 0)) {
    throw new Error(`The limit must be a whole number above 0, not ${limit}`);
  }
  const queues = await listQueues(settings);
  const from = find(queues, name);
  const to = find(queues, normal);

  let sent = 0;
  let skipped = 0;
  let newer = 0;
  let isEmpty = false;
  while (sent + skipped < limit && Date.now() < startedAt + RESERVED_MS) {
    const pulled = await pull(settings, from, {
      batch_size: Math.min(BATCH, limit - sent - skipped),
      visibility_timeout_ms: RESERVED_MS,
    });
    isEmpty = pulled.length === 0;
    // What fails again is written anew, so it is newer than the run and can't keep it going.
    const old = pulled.filter((raw) => raw.timestamp_ms <= startedAt);
    newer += pulled.length - old.length;
    if (old.length === 0) break;
    const movable = old.flatMap((raw) => {
      const message = asWritten(raw);
      return message ? [{ leaseId: raw.lease_id, message }] : [];
    });
    skipped += old.length - movable.length;
    for (const part of inParts(movable)) {
      await push(
        settings,
        to,
        part.map(({ message }) => message),
      );
      await acknowledge(
        settings,
        from,
        part.map(({ leaseId }) => leaseId),
      );
      sent += part.length;
    }
  }
  const kept = skipped + newer;
  // Cloudflare can still count what was just sent, so an empty queue is the better answer. But a queue also looks empty
  // while another run holds its messages, so a run that sent nothing asks for the count.
  if (isEmpty && sent > 0) return { sent, left: kept, skipped };
  const { backlog_count: count } = await readMetrics(settings, from);
  return { sent, left: Math.max(kept, count), skipped };
}

/** `gco-mail-prod` for `gco-mail-failed-prod`, or `undefined` for a queue that isn't one of ours that failed. */
function normalName(settings: FailedQueueSettings, name: string): string | undefined {
  const { prefixes, environment } = settings;
  const end = `-failed-${environment}`;
  if (!name.endsWith(end)) return undefined;
  const start = name.slice(0, -end.length);
  const isOurs = prefixes.some((prefix) => start === prefix || start.startsWith(`${prefix}-`));
  return isOurs ? `${start}-${environment}` : undefined;
}

function normalNameOrThrow(settings: FailedQueueSettings, name: string): string {
  const normal = normalName(settings, name);
  if (normal === undefined) throw new Error(`"${name}" isn't a failed queue of these settings`);
  return normal;
}

function find(queues: Queue[], name: string): Queue {
  const queue = queues.find(({ queue_name }) => queue_name === name);
  if (!queue) throw new Error(`There is no queue ${name}`);
  return queue;
}

interface Resend {
  leaseId: string;
  message: NewMessage;
}

/** The messages in parts that Cloudflare takes in one write. */
function inParts(movable: Resend[]): Resend[][] {
  const parts: Resend[][] = [];
  let bytes = Infinity;
  for (const one of movable) {
    const size = new TextEncoder().encode(JSON.stringify(one.message.body)).length + OWN_BYTES;
    if (bytes + size > BATCH_BYTES) {
      parts.push([]);
      bytes = 0;
    }
    parts.at(-1)?.push(one);
    bytes += size;
  }
  return parts;
}
