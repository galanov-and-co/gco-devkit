import { prepare } from './prepare.js';
import type { Mailer, MailEnv, QueuedMail, Reason } from './types.js';

export interface FakeMailerOptions {
  /** What `send` answers to a mail that passes the checks. The fake keeps the mail either way. */
  answer?: 'ok' | Reason;
  /** How long `send` waits before it answers. */
  waitMs?: number;
  /** Prints each mail to the terminal. */
  print?: boolean;
}

export type FakeMailer = Mailer & {
  /** The mails that passed the checks, oldest first, as the queue would have got them. */
  readonly mails: readonly QueuedMail[];
};

/** Stands in for `mailer` in tests and local development: refuses what `mailer` refuses, and needs no queue. */
export function fakeMailer(
  env: Pick<MailEnv, 'MAIL_DOMAINS'>,
  { answer = 'ok', waitMs = 0, print = false }: FakeMailerOptions = {},
): FakeMailer {
  const mails: QueuedMail[] = [];
  return {
    mails,
    async send(given) {
      const prepared = prepare(env, given);
      if (!prepared.ok) return prepared;

      const { mail } = prepared;
      mails.push(mail);
      if (print) {
        const { from, to, subject, text } = mail;
        console.log(
          `From: ${from.name} <${from.address}>\nTo: ${to}\nSubject: ${subject}\n\n${text}\n`,
        );
      }
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      return answer === 'ok'
        ? { ok: true, mailId: mail.id }
        : { ok: false, mailId: mail.id, reason: answer };
    },
  };
}
