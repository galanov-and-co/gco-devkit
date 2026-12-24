import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isAddress, mailer, type Mail, type MailEnv, type QueuedMail } from '../src/index.js';

const NOW = Date.UTC(2026, 11, 24, 14, 20, 0, 123);
const TEXT = 'Your code is 482913';

const MAIL: Mail = {
  from: { name: 'Example', address: 'no-reply@notify.example.com' },
  to: 'anna@example.org',
  subject: 'Sign in',
  html: `<p>${TEXT}</p>`,
  text: TEXT,
};

/** A queue that keeps what it takes. `faults` holds what goes wrong at each write; after the last one it works. */
function queue(...faults: (() => Promise<unknown>)[]) {
  const written: QueuedMail[] = [];
  const times: number[] = [];
  return {
    written,
    /** Milliseconds from the start of the test to each write. */
    times,
    send: vi.fn(async (mail: QueuedMail) => {
      times.push(Date.now() - NOW);
      const fault = faults.shift();
      if (fault) await fault();
      written.push(mail);
    }),
  };
}

const never = () => new Promise(() => undefined);
const fails = () => Promise.reject(new Error(`no room for ${MAIL.to}: ${TEXT}`));

function setUp(settings: Partial<MailEnv> = {}) {
  const normal = queue();
  const urgent = queue();
  const env: MailEnv = {
    GCO_MAIL_QUEUE: normal,
    GCO_MAIL_URGENT_QUEUE: urgent,
    MAIL_DOMAINS: 'notify.example.com',
    ...settings,
  };
  return { normal, urgent, send: (mail: Mail) => mailer(env).send(mail) };
}

/** Lets every wait pass, and says how long the answer took. */
async function timed<T>(answer: Promise<T>): Promise<{ answer: T; took: number }> {
  const done = answer.then((value) => ({ answer: value, took: Date.now() - NOW }));
  await vi.advanceTimersByTimeAsync(60_000);
  return done;
}

let lines: unknown[];

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  lines = [];
  vi.spyOn(console, 'error').mockImplementation((line) => {
    lines.push(line);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const handoverFailed = (cause: string, domain = 'notify.example.com') => ({
  event: 'mail_handover_failed',
  level: 'error',
  domain,
  cause,
  mailId: expect.stringMatching(/^[A-Za-z0-9_-]{1,100}$/) as string,
});

describe('what it writes', () => {
  it.each([
    ['normal', undefined],
    ['normal', false],
    ['urgent', true],
  ] as const)('writes to the %s queue alone when urgent is %s', async (name, urgent) => {
    const { send, ...queues } = setUp();
    const answer = await send({ ...MAIL, id: 'invite_1', ...(urgent !== undefined && { urgent }) });

    expect(answer).toEqual({ ok: true, mailId: 'invite_1' });
    const other = name === 'normal' ? 'urgent' : 'normal';
    expect(queues[other].send).not.toHaveBeenCalled();
    expect(queues[name].written).toEqual([
      { ...MAIL, id: 'invite_1', urgent: name === 'urgent', writtenAt: NOW },
    ]);
    // As JSON whatever the Worker's compatibility date, so a failed mail can be read and sent again over HTTP.
    expect(queues[name].send).toHaveBeenCalledWith(expect.anything(), { contentType: 'json' });
    expect(lines).toEqual([]);
  });

  it('makes a new ID for each mail that has none', async () => {
    const { send, normal } = setUp();
    const answers = [await send(MAIL), await send(MAIL)];

    const ids = normal.written.map((mail) => mail.id);
    expect(answers).toEqual(ids.map((mailId) => ({ ok: true, mailId })));
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{1,100}$/);
  });

  it('passes on an ID of 100 characters', async () => {
    const id = 'aZ09-_'.repeat(17).slice(0, 100);
    expect(await setUp().send({ ...MAIL, id })).toEqual({ ok: true, mailId: id });
  });
});

describe('what it refuses, before it writes', () => {
  const noText = null as unknown as string;
  it.each(['', 'a'.repeat(101), 'two words', 'anna@example.org', 'é', noText])(
    'the malformed ID "%s", which it doesn’t repeat',
    async (id) => {
      const { send, normal } = setUp();
      const answer = await send({ ...MAIL, id });

      expect(answer).toMatchObject({ ok: false, reason: 'setup' });
      expect(answer.mailId).toMatch(/^[A-Za-z0-9_-]{1,100}$/);
      expect(answer.mailId).not.toBe(id);
      expect(normal.send).not.toHaveBeenCalled();
      expect(lines).toEqual([handoverFailed('bad_id')]);
    },
  );

  it('a bad address, without a line: a person mistyped it', async () => {
    const { send, normal } = setUp();
    expect(await send({ ...MAIL, to: 'anna@example', id: 'm1' })).toEqual({
      ok: false,
      reason: 'bad_address',
      mailId: 'm1',
    });
    expect(normal.send).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });

  it('a mail of 120 KB and more, measured in bytes as the queue stores it', async () => {
    const { send, normal } = setUp();
    const id = 'm1';
    // é takes two bytes in UTF-8, and a quote takes two in JSON: neither shows in the text's length.
    await send({ ...MAIL, id, html: 'é"' });
    const base = new TextEncoder().encode(JSON.stringify(normal.written[0])).length;
    const fill = (bytes: number) => `é"${'x'.repeat(bytes - base)}`;

    expect(await send({ ...MAIL, id, html: fill(119_999) })).toEqual({ ok: true, mailId: id });
    expect(await send({ ...MAIL, id, html: fill(120_000) })).toEqual({
      ok: false,
      reason: 'setup',
      mailId: id,
    });
    expect(normal.send).toHaveBeenCalledTimes(2);
    expect(lines).toEqual([handoverFailed('too_large')]);
  });

  it.each([
    ['another project’s domain', 'notify.example.com', 'notify.other.example'],
    ['a domain above the listed one', 'notify.example.com', 'example.com'],
    ['a domain below the listed one', 'notify.example.com', 'a.notify.example.com'],
    ['any domain while the list is empty', ' , ', 'notify.example.com'],
    ['any domain while the list is missing', undefined, 'notify.example.com'],
  ])('%s', async (_, list, domain) => {
    const { send, normal } = setUp({ MAIL_DOMAINS: list });
    const from = { name: 'Example', address: `no-reply@${domain}` };

    expect(await send({ ...MAIL, id: 'm1', from })).toEqual({
      ok: false,
      reason: 'setup',
      mailId: 'm1',
    });
    expect(normal.send).not.toHaveBeenCalled();
    expect(lines).toEqual([handoverFailed('domain_not_listed', domain)]);
  });

  it('a sender that is no address, and a mail that isn’t one, without throwing', async () => {
    const { send } = setUp();
    const noAddress = await send({ ...MAIL, from: { name: 'Example', address: TEXT } });
    const noMail = await send(undefined as unknown as Mail);

    expect([noAddress, noMail]).toMatchObject([
      { ok: false, reason: 'setup' },
      { ok: false, reason: 'setup' },
    ]);
    expect(lines).toEqual([
      handoverFailed('domain_not_listed', 'unknown'),
      handoverFailed('bad_input', 'unknown'),
    ]);
  });

  it.each([
    ['GCO_MAIL_QUEUE', false],
    ['GCO_MAIL_URGENT_QUEUE', true],
  ] as const)('a mail whose binding %s is missing', async (binding, urgent) => {
    const { send } = setUp({ [binding]: undefined });
    expect(await send({ ...MAIL, urgent })).toMatchObject({ ok: false, reason: 'setup' });
    expect(lines).toEqual([handoverFailed('no_queue')]);
  });
});

it('finds the sender’s domain in a list with spaces and capitals', async () => {
  const { send } = setUp({ MAIL_DOMAINS: 'mail.example.net , Notify.Example.COM' });
  const from = { name: 'Example', address: 'no-reply@NOTIFY.example.com' };
  expect(await send({ ...MAIL, from })).toMatchObject({ ok: true });
});

describe('a queue that fails', () => {
  it.each([
    ['throws', fails, [0, 1_000, 4_000]],
    ['doesn’t answer', never, [0, 2_900, 7_800]],
  ])('one that %s twice gets the same mail a third time', async (_, fault, times) => {
    const normal = queue(fault, fault);
    const { send } = setUp({ GCO_MAIL_QUEUE: normal });
    const { answer } = await timed(send(MAIL));

    expect(answer).toMatchObject({ ok: true });
    expect(normal.times).toEqual(times);
    const mails = normal.send.mock.calls.map(([mail]) => mail);
    expect(mails).toEqual([mails[0], mails[0], mails[0]]);
    expect(mails[0]).toMatchObject({ id: answer.mailId, writtenAt: NOW });
    expect(lines).toEqual([]);
  });

  it.each([
    ['throws', fails],
    ['doesn’t answer', never],
  ])('one that always %s: `unreachable` within 10 seconds, and one line', async (_, fault) => {
    const broken = queue(...Array.from({ length: 9 }, () => fault));
    const { send } = setUp({ GCO_MAIL_URGENT_QUEUE: broken });
    const { answer, took } = await timed(send({ ...MAIL, id: 'm1', urgent: true }));

    expect(answer).toEqual({ ok: false, reason: 'unreachable', mailId: 'm1' });
    expect(took).toBeLessThan(10_000);
    expect(broken.send).toHaveBeenCalledTimes(3);
    expect(lines).toEqual([handoverFailed('queue_failed')]);
    // The queue's own error quotes the mail.
    expect(JSON.stringify([answer, lines])).not.toMatch(/482913|anna/);
  });

  it('one that throws without a promise is a failure like any other', async () => {
    const { send } = setUp({
      GCO_MAIL_QUEUE: {
        send() {
          throw new Error('gone');
        },
      },
    });
    const { answer } = await timed(send(MAIL));
    expect(answer).toMatchObject({ ok: false, reason: 'unreachable' });
  });
});

describe('isAddress', () => {
  it.each([
    'anna@example.org',
    'anna.b+tag@mail.example.co.uk',
    "o'neil_1@ex-ample.org",
    'анна@пример.рф',
    'anna@xn--e1afmkfd.xn--p1ai',
    `${'a'.repeat(64)}@example.org`,
  ])('takes %s', (address) => {
    expect(isAddress(address)).toBe(true);
  });

  it.each([
    '',
    'anna',
    'anna@example',
    '@example.org',
    'anna@@example.org',
    'anna@b@example.org',
    'anna@example.org, ben@example.org',
    'Anna <anna@example.org>',
    '"anna b"@example.org',
    ' anna@example.org',
    'anna@example.org\n',
    'anna\r\nBcc: ben@example.org',
    'an\u200Bna@example.org',
    '.anna@example.org',
    'anna..b@example.org',
    'anna@.example.org',
    'anna@example.org.',
    'anna@-example.org',
    'anna@example-.org',
    'anna@127.0.0.1',
    `${'a'.repeat(65)}@example.org`,
    `anna@${'a'.repeat(64)}.org`,
    `anna@${'a.'.repeat(125)}org`,
    undefined,
    42,
  ])('refuses %j', (address) => {
    expect(isAddress(address)).toBe(false);
  });
});
