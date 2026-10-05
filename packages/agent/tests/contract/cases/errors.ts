// Each error kind but `unknown` from a vendor error, a limit with its reset time, the subscription guard, and a
// `transient` failure retried (D3, D6, D15, D29 S5). Every case runs on an exact model, so no second cell follows.
import { expect } from 'vitest';

import type { CaseContext, ContractCase } from './case.js';
import { builtinLevel, expectDone, finalOf, loggedOf, runOn, sessionIdsOf } from './common.js';
import { RETRIES, RETRY_NOTE } from '../../../src/declarations/defaults.js';
import type { ErrorKind } from '../../../src/errors.js';
import type { RunStreamEvent } from '../../../src/events.js';
import { builtin } from '../../../src/tools/presets.js';

const input = 'Reply with the single word ok.';

/** The transient cases' input: a vendor shell command, so the turn is still running when the trigger kills (D3). */
const SLEEP_INPUT =
  'Use your shell tool to run the command `sleep 6`, then reply with the single word ok.';

function expectErrorOf(events: readonly RunStreamEvent[], kind: ErrorKind) {
  const last = finalOf(events);
  expect(last).toMatchObject({ type: 'error', kind });
  return last as Extract<typeof last, { type: 'error' }>;
}

const expectError = async (ctx: CaseContext, kind: ErrorKind) =>
  expectErrorOf(await runOn(ctx, { input, tooling: 'none' }), kind);

function errorCase(name: string, kind: ErrorKind, trigger = false): ContractCase {
  return {
    name,
    kind: 'text',
    errorKind: kind,
    ...(trigger ? { trigger: true as const } : {}),
    async run(ctx) {
      await expectError(ctx, kind);
    },
  };
}

/** A transient case's run: built-in tools at `all`, and no wait between retries (D3, D29 S5). */
const runTransient = (ctx: CaseContext) =>
  ctx.collect(
    ctx
      .agent({ tools: [builtin('all')] }, { retryDelaysMs: [0, 0, 0] })
      .run({ input: SLEEP_INPUT, model: ctx.model, tooling: 'builtin' }),
  );

/** The retry-marked `turn.finished` events, in order, and every start after the first: each a retry of the session. */
function expectRetried(ctx: CaseContext, retries: number): void {
  const [session] = sessionIdsOf(ctx);
  expect(session, 'no session.created').toBeDefined();
  const marked = loggedOf(ctx, 'turn.finished').filter((turn) => turn.retry !== undefined);
  expect(marked.map((turn) => turn.retry!.n)).toEqual(
    Array.from({ length: retries }, (_, i) => i + 1),
  );
  for (const turn of marked) expect(turn.error).toMatchObject({ kind: 'transient' });
  expect(ctx.seen.starts).toHaveLength(retries + 1);
  expect(ctx.seen.starts[0]!.spec.resumeId).toBeUndefined();
  for (const start of ctx.seen.starts.slice(1)) {
    expect(start.spec.resumeId).toBe(session);
    expect(start.input).toBe(RETRY_NOTE);
  }
}

const transientNeeds = [builtinLevel('all')];

export const errorCases: readonly ContractCase[] = [
  errorCase('error-limit', 'limit'),
  {
    name: 'error-limit-reset',
    kind: 'text',
    errorKind: 'limit',
    async run(ctx) {
      const last = await expectError(ctx, 'limit');
      // The final error carries it; a failure before the acknowledgement, its last attempt (D29 S1).
      const [stopped] = loggedOf(ctx, 'run.stopped');
      const resetsAt = stopped?.error?.resetsAt ?? last.attempts.at(-1)?.error.resetsAt;
      expect(resetsAt, 'the limit carries no reset time').toBeDefined();
      expect(new Date(resetsAt!).toISOString()).toBe(resetsAt);
    },
  },
  {
    // Cut off once after the acknowledgement, retried on the same session, then answered (D29 S5).
    name: 'retry-transient',
    kind: 'text',
    needs: transientNeeds,
    trigger: true,
    async run(ctx) {
      expectDone(await runTransient(ctx));
      expectRetried(ctx, 1);
    },
  },
  {
    // Cut off on every attempt: three retries, then the session's error with their count (D29 S4, S5).
    name: 'error-transient',
    kind: 'text',
    errorKind: 'transient',
    needs: transientNeeds,
    trigger: true,
    async run(ctx) {
      expectErrorOf(await runTransient(ctx), 'transient');
      expectRetried(ctx, RETRIES);
      const [stopped] = loggedOf(ctx, 'run.stopped');
      expect(stopped?.error).toMatchObject({ kind: 'transient', retries: RETRIES });
    },
  },
  errorCase('error-auth', 'auth', true),
  errorCase('error-refusal', 'refusal'),
  errorCase('error-invalid', 'invalid', true),
  {
    name: 'subscription-guard',
    kind: 'text',
    errorKind: 'auth',
    needs: [
      {
        capability: 'does not accept a subscription',
        met: (declaration) => declaration.auth.includes('subscription'),
        attempt: (ctx) =>
          ctx.agent({ harnesses: { [ctx.adapter.declaration.id]: { auth: 'subscription' } } }),
      },
    ],
    async run(ctx) {
      // A login that is not the subscription ends the attempt `auth` before the acknowledgement (D15, D29 S1).
      await expectError(ctx, 'auth');
      expect(loggedOf(ctx, 'session.created')).toEqual([]);
      expect(loggedOf(ctx, 'model.attempted')).toMatchObject([
        { outcome: 'error', error: { kind: 'auth' } },
      ]);
    },
  },
];
