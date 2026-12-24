import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Mail } from '../src/index.js';
import { fakeMailer } from '../src/testing.js';

// A project's own tests have no queue, only its list of domains.
const ENV = { MAIL_DOMAINS: 'notify.example.com' };

const MAIL: Mail = {
  from: { name: 'Example', address: 'no-reply@notify.example.com' },
  to: 'anna@example.org',
  subject: 'Sign in',
  html: '<p>Your code is 482913</p>',
  text: 'Your code is 482913',
  id: 'm1',
};

const OTHER_PROJECT = { name: 'Example', address: 'no-reply@notify.other.example' };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('fakeMailer', () => {
  it('keeps each mail as the queue would get it, and answers ok', async () => {
    const fake = fakeMailer(ENV);
    expect(await fake.send(MAIL)).toEqual({ ok: true, mailId: 'm1' });
    expect(await fake.send({ ...MAIL, id: 'm2', urgent: true })).toMatchObject({ ok: true });

    const writtenAt = expect.any(Number) as number;
    expect(fake.mails).toEqual([
      { ...MAIL, urgent: false, writtenAt },
      { ...MAIL, id: 'm2', urgent: true, writtenAt },
    ]);
  });

  it.each<[string, Partial<Mail>, string]>([
    ['another project’s domain, before a bad address', { from: OTHER_PROJECT, to: 'x' }, 'setup'],
    ['a bad address', { to: 'nobody' }, 'bad_address'],
    ['a malformed ID', { id: 'two words' }, 'setup'],
    ['a mail that is too large', { html: 'x'.repeat(120_000) }, 'setup'],
  ])('refuses %s, whatever it is set to, and keeps nothing', async (_, change, reason) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = fakeMailer(ENV, { answer: 'unreachable' });

    expect(await fake.send({ ...MAIL, ...change })).toMatchObject({ ok: false, reason });
    expect(fake.mails).toEqual([]);
  });

  it.each(['bad_address', 'setup', 'unreachable'] as const)(
    'answers %s when set to it, and still keeps the mail',
    async (answer) => {
      const fake = fakeMailer(ENV, { answer });
      expect(await fake.send(MAIL)).toEqual({ ok: false, reason: answer, mailId: 'm1' });
      expect(fake.mails).toHaveLength(1);
    },
  );

  it('waits before it answers', async () => {
    vi.useFakeTimers();
    const answered = vi.fn();
    void fakeMailer(ENV, { waitMs: 5_000 }).send(MAIL).then(answered);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(answered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(answered).toHaveBeenCalledOnce();
  });

  it('prints a mail to the terminal only when asked', async () => {
    const print = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await fakeMailer(ENV).send(MAIL);
    expect(print).not.toHaveBeenCalled();

    await fakeMailer(ENV, { print: true }).send(MAIL);
    expect(print).toHaveBeenCalledOnce();
    const printed = String(print.mock.calls[0]?.[0]);
    for (const part of [MAIL.to, MAIL.subject, MAIL.text]) expect(printed).toContain(part);
  });
});
