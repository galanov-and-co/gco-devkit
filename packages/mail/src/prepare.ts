import { isAddress } from './address.js';
import type { Mail, MailEnv, QueuedMail, SendAnswer } from './types.js';

const ID = /^[A-Za-z0-9_-]{1,100}$/;
/** A queue takes messages of up to 128 KB (128,000 bytes), its own notes included. */
const TOO_LARGE_BYTES = 120_000;

type Refusal = Extract<SendAnswer, { ok: false }>;

/** The mail as the queue gets it, or the answer to one that isn't handed over. */
type Prepared = { ok: true; mail: QueuedMail } | Refusal;

/** The answer to a mail that didn't reach the queue through no fault of its reader, and the one line about it. */
export function handoverFailed(
  reason: 'setup' | 'unreachable',
  line: { cause: string; domain: string; mailId: string },
): Refusal {
  console.error({ ...line, event: 'mail_handover_failed', level: 'error' });
  return { ok: false, mailId: line.mailId, reason };
}

export function senderDomain({ from: { address } }: Pick<Mail, 'from'>): string {
  return isAddress(address) ? address.slice(address.indexOf('@') + 1).toLowerCase() : 'unknown';
}

/** Every check that needs no queue. */
export function prepare(env: MailEnv, mail: Mail): Prepared {
  try {
    return check(env, mail);
  } catch {
    // What the caller passed isn't a mail. The error can quote it, so it isn't logged.
    const mailId = crypto.randomUUID();
    return handoverFailed('setup', { cause: 'bad_input', domain: 'unknown', mailId });
  }
}

function check(env: MailEnv, mail: Mail): Prepared {
  const { from, to, subject, html, text, urgent = false, id = crypto.randomUUID() } = mail;
  const idIsGood = typeof id === 'string' && ID.test(id);
  // A malformed ID can hold an address, so neither the answer nor the line repeats it.
  const mailId = idIsGood ? id : crypto.randomUUID();
  const domain = senderDomain(mail);
  const setup = (cause: string) => handoverFailed('setup', { cause, domain, mailId });

  const listed = (env.MAIL_DOMAINS ?? '').split(',').map((entry) => entry.trim().toLowerCase());
  if (!listed.includes(domain)) return setup('domain_not_listed');
  if (!idIsGood) return setup('bad_id');
  if (!isAddress(to)) return { ok: false, mailId, reason: 'bad_address' };

  const queued = { from, to, subject, html, text, id, urgent, writtenAt: Date.now() };
  const bytes = new TextEncoder().encode(JSON.stringify(queued)).length;
  if (bytes >= TOO_LARGE_BYTES) return setup('too_large');
  return { ok: true, mail: queued };
}
