/** What a project hands to `send`. */
export interface Mail {
  from: { name: string; address: string };
  /** One address. */
  to: string;
  subject: string;
  html: string;
  text: string;
  /** A person is waiting: the mail goes out now, within 10 minutes at the latest, or not at all. */
  urgent?: boolean;
  /** The project's own ID for this mail: 1 to 100 letters, digits, `-` or `_`. The same ID goes out only once. */
  id?: string;
}

/** A mail as it lies in the queue. */
export type QueuedMail = Omit<Mail, 'id' | 'urgent'> & {
  /** The ID the project passed, or one the library made. */
  id: string;
  urgent: boolean;
  /** When `send` was called, in milliseconds since 1970. */
  writtenAt: number;
};

/** Why a mail isn't in the queue. */
export type Reason = 'bad_address' | 'setup' | 'unreachable';

/**
 * `ok` means that the mail is in the queue, and gco-mail does the rest. `mailId` is the ID the project passed, or one
 * the library made. It also stands in the log lines.
 */
export type SendAnswer =
  { ok: true; mailId: string } | { ok: false; mailId: string; reason: Reason };

export interface Mailer {
  /** Never throws, and always answers within 10 seconds. */
  send(mail: Mail): Promise<SendAnswer>;
}

/** The part of a Cloudflare Queue binding that `mailer` uses. */
export interface MailQueue {
  send(mail: QueuedMail, options: { contentType: 'json' }): Promise<unknown>;
}

/** What `mailer` reads from the Worker's bindings. If something is missing, `send` answers `setup`. */
export interface MailEnv {
  GCO_MAIL_QUEUE?: MailQueue | undefined;
  GCO_MAIL_URGENT_QUEUE?: MailQueue | undefined;
  /** The domains this project sends from, separated by commas. */
  MAIL_DOMAINS?: string | undefined;
}
