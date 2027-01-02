import { describe, expect, it } from 'vitest';

import { AgentError, errorSentence, noSessionSentence, type ErrorInfo } from '../../src/errors.js';

const VENDOR = 'failed on a vendor error (a server error, overload or lost connection)';

describe('errorSentence', () => {
  const sentence = (error: ErrorInfo): string => errorSentence('s1', error);

  it('gives the fixed sentence of each kind exactly', () => {
    expect(sentence({ kind: 'limit', message: 'x', resetsAt: '2026-10-05T10:00:00.000Z' })).toBe(
      "Session s1 hit its harness's usage limit, which resets at 2026-10-05T10:00:00.000Z; create a new session.",
    );
    expect(sentence({ kind: 'limit', message: 'x' })).toBe(
      "Session s1 hit its harness's usage limit and the vendor gave no reset time; create a new session.",
    );
    expect(sentence({ kind: 'transient', message: 'x', retries: 3 })).toBe(
      `Session s1 ${VENDOR} after 3 retries; create a new session.`,
    );
    expect(sentence({ kind: 'transient', message: 'x', retries: 2 })).toBe(
      `Session s1 ${VENDOR} after 2 retries; create a new session.`,
    );
    expect(sentence({ kind: 'transient', message: 'x' })).toBe(
      `Session s1 ${VENDOR} when its transcript was resumed; create a new session.`,
    );
    expect(sentence({ kind: 'auth', message: 'x' })).toBe(
      "Session s1 lost its harness's login; create a new session.",
    );
    expect(sentence({ kind: 'auth', message: 'x', reason: 'account_needs_top_up' })).toBe(
      'Session s1 needs its vendor account topped up; create a new session.',
    );
    expect(sentence({ kind: 'refusal', message: 'x' })).toBe(
      'Session s1 was refused by the model or provider (content policy); create a new session.',
    );
    expect(sentence({ kind: 'invalid', message: 'x' })).toBe(
      'Session s1 sent a request its harness rejected as invalid; create a new session.',
    );
    expect(sentence({ kind: 'unknown', message: 'x' })).toBe(
      'Session s1 failed on an error the package does not recognise; create a new session.',
    );
  });

  it('opens each kind with fixed words that neither equal nor begin another kind’s', () => {
    const kinds = ['limit', 'transient', 'auth', 'refusal', 'invalid', 'unknown'] as const;
    // The fixed part: the words after the id, up to the first variable field or the closing clause.
    const fixed = kinds.map(
      (kind) =>
        sentence({ kind, message: 'x' })
          .slice('Session s1 '.length)
          .split(/ (?:which resets|and the vendor|after|when its)|; create/)[0]!,
    );
    for (const [i, a] of fixed.entries()) {
      for (const [j, b] of fixed.entries()) if (i !== j) expect(a.startsWith(b)).toBe(false);
    }
  });

  it('never carries the vendor’s message', () => {
    const nonce = `nonce-${Math.random().toString(36).slice(2)}`;
    for (const kind of ['limit', 'transient', 'auth', 'refusal', 'invalid', 'unknown'] as const)
      expect(sentence({ kind, message: `vendor said ${nonce}` })).not.toContain(nonce);
  });
});

describe('noSessionSentence', () => {
  it('lists each option tried in order, with its kind’s body', () => {
    expect(
      noSessionSentence([
        { harness: 'codex', model: 'gpt-5', error: { kind: 'auth', message: 'x' } },
        {
          harness: 'claude',
          model: 'claude-sonnet-4-5',
          error: { kind: 'invalid', message: 'x' },
        },
      ]),
    ).toBe(
      "No session was created; codex gpt-5 lost its harness's login; claude claude-sonnet-4-5 sent a request its harness rejected as invalid; create a new session.",
    );
  });

  it('says an account needs a top-up, not that its login is lost', () => {
    const error = { kind: 'auth', message: 'x', reason: 'account_needs_top_up' } as const;
    expect(noSessionSentence([{ harness: 'pi', model: 'm', error }])).toBe(
      'No session was created; pi m needs its vendor account topped up; create a new session.',
    );
  });

  it('gives a skip the limit body with its until', () => {
    expect(
      noSessionSentence([
        {
          harness: 'claude',
          model: 'm',
          error: { kind: 'limit', message: 'x', resetsAt: '2026-10-05T11:00:00.000Z' },
        },
      ]),
    ).toBe(
      "No session was created; claude m hit its harness's usage limit, which resets at 2026-10-05T11:00:00.000Z; create a new session.",
    );
  });

  it('gives a transient that moved on without a retry the bare body, and the retried last cell its count', () => {
    expect(
      noSessionSentence([
        { harness: 'a', model: 'm1', error: { kind: 'transient', message: 'x' } },
        { harness: 'b', model: 'm2', error: { kind: 'transient', message: 'x', retries: 3 } },
      ]),
    ).toBe(
      `No session was created; a m1 ${VENDOR}; b m2 ${VENDOR} after 3 retries; create a new session.`,
    );
  });
});

describe('AgentError.withRetries', () => {
  it('keeps what the error says of its request: sent: false, the reset time and the Retry-After', () => {
    const error = new AgentError('transient', 'refused', {
      sent: false,
      retryAfterMs: 1000,
    }).withRetries(3);
    expect(error.info()).toEqual({
      kind: 'transient',
      message: 'refused',
      retries: 3,
      retryAfterMs: 1000,
      sent: false,
    });
    expect(
      new AgentError('auth', 'locked', { reason: 'account_needs_top_up' }).withRetries(3).info(),
    ).toEqual({ kind: 'auth', message: 'locked', reason: 'account_needs_top_up', retries: 3 });
    expect(new AgentError('transient', 'cut').withRetries(3).info()).toEqual({
      kind: 'transient',
      message: 'cut',
      retries: 3,
    });
  });
});
