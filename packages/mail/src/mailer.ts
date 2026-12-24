import { handoverFailed, prepare, senderDomain } from './prepare.js';
import type { Mail, Mailer, MailEnv, MailQueue, QueuedMail, SendAnswer } from './types.js';

// Three tries of 1.9 seconds and the waits between them make 9.7 seconds in all.
const WAITS_MS = [0, 1_000, 3_000];
const TRY_MS = 1_900;

/** Hands mails to gco-mail, through the two queues the Worker is bound to. */
export function mailer(env: MailEnv): Mailer {
  return { send: (mail) => handOver(env, mail) };
}

async function handOver(env: MailEnv, given: Mail): Promise<SendAnswer> {
  const prepared = prepare(env, given);
  if (!prepared.ok) return prepared;

  const { mail } = prepared;
  const line = { domain: senderDomain(mail), mailId: mail.id };
  const queue = mail.urgent ? env.GCO_MAIL_URGENT_QUEUE : env.GCO_MAIL_QUEUE;
  if (!queue) return handoverFailed('setup', { ...line, cause: 'no_queue' });

  for (const wait of WAITS_MS) {
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    if (await isWritten(queue, mail)) return { ok: true, mailId: mail.id };
  }
  return handoverFailed('unreachable', { ...line, cause: 'queue_failed' });
}

/** One try. A write still open when its time is up may arrive after all: every try carries the same ID. */
async function isWritten(queue: MailQueue, mail: QueuedMail): Promise<boolean> {
  const write = async () => {
    await queue.send(mail, { contentType: 'json' });
    return true;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeIsUp = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), TRY_MS);
  });
  // The queue's own error can quote the mail, so it isn't logged.
  const written = await Promise.race([write().catch(() => false), timeIsUp]);
  clearTimeout(timer);
  return written;
}
