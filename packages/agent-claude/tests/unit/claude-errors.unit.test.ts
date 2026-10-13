// Claude's error kinds and limit reset times (D6, D15, D19), on frames recorded from live calls on SDK 0.3.283
// (`tests/fixtures/claude/`), probe p12's capture and the docs frames for the states a call cannot provoke.
import type { SDKAssistantMessageError, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { ErrorKind } from '../../../agent/src/errors.js';
import { RECORDINGS_DIR } from '../../../agent/tests/contract/record.js';
import { ClaudeErrors, typedErrorKind } from '../../src/errors.js';

type Step = { out: SDKMessage } | { throw: string };

const FIXTURES = join(import.meta.dirname, '..', 'fixtures');

/** A recording's messages and its throw, in order. */
function stepsOf(file: string): Step[] {
  const { frames } = JSON.parse(readFileSync(file, 'utf8')) as {
    frames: { out?: SDKMessage; end?: string; message?: string }[];
  };
  return frames.flatMap((frame): Step[] => {
    if (frame.out) return [{ out: frame.out }];
    if (frame.end === 'throw') return [{ throw: frame.message ?? '' }];
    return [];
  });
}

/** Probe p12's capture: its messages, then `{ type: 'THROWN' }` for the SDK's throw. */
function probeSteps(name: string): Step[] {
  const { msgs } = JSON.parse(readFileSync(join(FIXTURES, 'probe', name), 'utf8')) as {
    msgs: (SDKMessage | { type: 'THROWN'; message: string })[];
  };
  return msgs.map((m) => (m.type === 'THROWN' ? { throw: m.message } : { out: m }));
}

const captured = (name: string) => stepsOf(join(FIXTURES, 'claude', `${name}.json`));
const recorded = (name: string) => stepsOf(join(RECORDINGS_DIR, 'claude', `${name}.json`));

interface Drive {
  readonly output?: boolean;
  readonly resumed?: boolean;
  /** Whether the attempt was acknowledged (its init seen) before each result, as the adapter tracks it (D29 S1). */
  readonly acknowledged?: boolean;
}

/** Feeds the steps through one session's tracker as the adapter does; returns every error it reports. */
function errorsOf(steps: readonly Step[], drive: Drive = {}) {
  const tracker = new ClaudeErrors({
    output: drive.output ?? false,
    resumed: drive.resumed ?? false,
  });
  const errors = steps.map((step) => {
    if ('throw' in step) return tracker.thrown(new Error(step.throw));
    if (step.out.type === 'result') return tracker.result(step.out, drive.acknowledged ?? false);
    return tracker.observe(step.out);
  });
  return errors
    .filter((error) => error !== undefined)
    .map((error) => ({
      kind: error.kind,
      message: error.message,
      ...(error.resetsAt ? { resetsAt: error.resetsAt } : {}),
    }));
}

const kinds = (steps: readonly Step[], drive?: Drive): ErrorKind[] =>
  errorsOf(steps, drive).map((error) => error.kind);

describe('Claude error kinds on recorded frames', () => {
  it('a plain turn reports no error', () => {
    expect(kinds(captured('ok'))).toEqual([]);
  });

  it('an unknown model is invalid (model_not_found)', () => {
    expect(errorsOf(captured('invalid-model'))).toEqual([
      { kind: 'invalid', message: expect.stringContaining('claude-no-such-model-0') as string },
    ]);
  });

  it('an unsatisfiable schema is invalid_output; the same frames without output set are no error', () => {
    expect(kinds(captured('schema-unsatisfiable'), { output: true })).toEqual(['invalid_output']);
    expect(kinds(captured('schema-unsatisfiable'))).toEqual([]);
  });

  it('a structured-output retry limit is invalid_output', () => {
    const steps = captured('interrupt').map((step) =>
      'out' in step && step.out.type === 'result'
        ? {
            out: {
              ...step.out,
              subtype: 'error_max_structured_output_retries',
            } as unknown as SDKMessage,
          }
        : step,
    );
    expect(kinds(steps, { output: true })).toEqual(['invalid_output']);
  });

  it('an interrupted turn, with no typed error, is transient (the core logs it aborted)', () => {
    expect(kinds(captured('interrupt'))).toEqual(['transient']);
  });

  it('an abort and a killed CLI throw with no result before: transient', () => {
    expect(errorsOf(captured('abort'))).toEqual([
      { kind: 'transient', message: 'Claude Code process aborted by user' },
    ]);
    expect(errorsOf(captured('killed'))).toEqual([
      { kind: 'transient', message: 'Claude Code process terminated by signal SIGKILL' },
    ]);
  });

  it('not logged in is auth (authentication_failed), on the live capture and on probe p12', () => {
    expect(kinds(captured('not-logged-in'))).toEqual(['auth']);
    // p12: the typed message, the is_error result, then the throw: exactly one error.
    expect(errorsOf(probeSteps('claude-p12-emptycfg.json'))).toEqual([
      { kind: 'auth', message: 'Not logged in · Please run /login' },
    ]);
  });

  it('a null api_error_status alone is not auth: an is_error result with no typed error is transient', () => {
    const steps = probeSteps('claude-p12-emptycfg.json').filter(
      (step) => !('out' in step && step.out.type === 'assistant'),
    );
    expect(kinds(steps)).toEqual(['transient']);
  });

  it('a typed error followed by a result without is_error is no error (the turn recovered)', () => {
    const steps = captured('not-logged-in').map((step) =>
      'out' in step && step.out.type === 'result'
        ? { out: { ...step.out, is_error: false } }
        : step,
    );
    expect(kinds(steps)).toEqual([]);
    // A later turn's is_error result does not take the recovered turn's typed error.
    const later = captured('not-logged-in').filter(
      (step) => 'out' in step && step.out.type === 'result',
    );
    expect(kinds([...steps, ...later])).toEqual(['transient']);
  });

  it('a resumed start whose first result is error_during_execution before its acknowledgement is invalid', () => {
    expect(errorsOf(captured('interrupt'), { resumed: true })).toEqual([
      { kind: 'invalid', message: 'transcript not found' },
    ]);
    expect(kinds(captured('interrupt'), { resumed: true, acknowledged: true })).toEqual([
      'transient',
    ]);
  });
});

describe('after init, the vendor failures a retry may cure are transient (D29 S1, S5)', () => {
  const typedOn = (error: SDKAssistantMessageError): Step[] =>
    captured('ok').map((step) => {
      if (!('out' in step)) return step;
      if (step.out.type === 'assistant')
        return { out: { ...step.out, error, is_api_error_message: true } };
      if (step.out.type === 'result') return { out: { ...step.out, is_error: true } };
      return step;
    });

  it('a typed overloaded or server_error, an is_error result with no typed error, a throw with no result', () => {
    const untyped = captured('ok').map((step) =>
      'out' in step && step.out.type === 'result' ? { out: { ...step.out, is_error: true } } : step,
    );
    expect(
      [typedOn('overloaded'), typedOn('server_error'), untyped, captured('killed')].map((steps) =>
        kinds(steps, { acknowledged: true }),
      ),
    ).toEqual([['transient'], ['transient'], ['transient'], ['transient']]);
  });

  it('none carries a retry delay: SDK 0.3.283 names none on these messages', () => {
    const tracker = new ClaudeErrors({ output: false, resumed: false });
    const errors = [...typedOn('overloaded'), { throw: 'x' } as Step].map((step) => {
      if ('throw' in step) return tracker.thrown(new Error(step.throw));
      return step.out.type === 'result'
        ? tracker.result(step.out, true)
        : tracker.observe(step.out);
    });
    const reported = errors.filter((error) => error !== undefined);
    expect(reported.map((error) => error.kind)).toEqual(['transient']);
    expect(reported[0]!.retryAfterMs).toBeUndefined();
  });
});

describe('Claude limits and refusals on docs frames', () => {
  it('a limit with no reset time', () => {
    expect(errorsOf(recorded('error-limit'))).toEqual([
      { kind: 'limit', message: "You've hit your limit" },
    ]);
  });

  it('a limit takes resetsAt from the last rate_limit_event, Unix seconds to ISO 8601', () => {
    expect(errorsOf(recorded('error-limit-reset'))).toEqual([
      {
        kind: 'limit',
        message: "You've hit your limit",
        resetsAt: new Date(1791077400 * 1000).toISOString(),
      },
    ]);
  });

  it('the live rate_limit_event on a plain turn is parsed the same way', () => {
    const limited = captured('ok').map((step) => {
      if (!('out' in step)) return step;
      if (step.out.type === 'assistant')
        return { out: { ...step.out, error: 'rate_limit' as const, is_api_error_message: true } };
      if (step.out.type === 'result') return { out: { ...step.out, is_error: true } };
      return step;
    });
    expect(errorsOf(limited)[0]).toMatchObject({
      kind: 'limit',
      resetsAt: '2026-10-04T01:30:00.000Z',
    });
  });

  it('a refusal is one refusal error, and the result after it adds none', () => {
    expect(errorsOf(recorded('error-refusal'))).toEqual([
      { kind: 'refusal', message: 'Claude declined to answer this request.' },
    ]);
    const fallback = recorded('error-refusal').map((step) =>
      'out' in step &&
      step.out.type === 'system' &&
      step.out.subtype === 'model_refusal_no_fallback'
        ? { out: { ...step.out, subtype: 'model_refusal_fallback' } as unknown as SDKMessage }
        : step,
    );
    expect(kinds(fallback)).toEqual(['refusal']);
  });
});

describe('typedErrorKind (D15 table)', () => {
  const table: Record<SDKAssistantMessageError, ErrorKind> = {
    authentication_failed: 'auth',
    oauth_org_not_allowed: 'auth',
    account_on_hold: 'auth',
    verification_required: 'auth',
    cloud_credential_error: 'auth',
    rate_limit: 'limit',
    billing_error: 'limit',
    overloaded: 'transient',
    server_error: 'transient',
    model_not_found: 'invalid',
    invalid_request: 'invalid',
    unknown: 'unknown',
    max_output_tokens: 'unknown',
  };

  it.each(Object.entries(table))('%s is %s', (error, kind) => {
    expect(typedErrorKind(error)).toBe(kind);
  });

  it('a value outside the union is unknown', () => {
    expect(typedErrorKind('a_future_error')).toBe('unknown');
  });
});
