/**
 * The spend stop-loss (plan.md Execution Setup rule 4; decisions.md PD-48, PD-49): `--max-calls` and
 * `--max-output-tokens` cap one owner go-ahead, not one run. The lockfile's ledger keeps, per go-ahead id, the calls
 * and output tokens spent and each call's kind, language, row, provider, model and tokens.
 *
 * A call is recorded before it is made, with its output estimate standing in for its output tokens, and the lock is
 * written then, so a call that never returns (a kill, a crash) is spent on disk; its reply replaces the estimate with
 * the real figure. Reaching either cap stops before the next call: the run writes what is complete, records the
 * abort in the ledger and returns it, and a later run under the same id makes no call and names the new go-ahead it
 * needs.
 */
import type { Lock } from '../lock/format.js';
import type { Request } from './client.js';

/** The caps of one owner go-ahead. */
export interface Spend {
  readonly goAhead: string;
  readonly maxCalls: number;
  readonly maxOutputTokens: number;
}

export const GO_AHEAD = /^[A-Za-z0-9._-]+$/;

/** One call as the ledger records it. */
export interface CallRecord {
  /** `back-translation`: the drill's arm 2 (phase-12-drill.md "Quality checks"), through this module's caps. */
  readonly kind: Request['kind'] | 'back-translation';
  readonly language: string;
  readonly row: string;
  readonly provider: string;
  readonly model: string;
  inputTokens?: number;
  outputTokens: number;
  // quality-check: plants
  /** The plants among the call's items (the plants quality check). */
  readonly plants?: number;
  /** Set until the reply arrives: `outputTokens` is the estimate. */
  estimated?: true;
}

export interface Ledger {
  calls: number;
  outputTokens: number;
  log: CallRecord[];
  aborted?: string;
  [field: string]: unknown;
}

/** The stop: thrown before a call the caps do not allow. */
export class SpendStop extends Error {}

/** `spend`'s ledger in `lock`, created empty. */
export function ledgerOf(lock: Lock, spend: Spend): Ledger {
  const ledger = (lock.ledger[spend.goAhead] ??= { calls: 0, outputTokens: 0, log: [] }) as Ledger;
  ledger.log ??= [];
  return ledger;
}

/** The abort message: the counts, and that a further run needs a new go-ahead. */
export function stopMessage(spend: Spend, ledger: Ledger): string {
  return (
    `go-ahead ${spend.goAhead} is spent: ${ledger.calls} of ${spend.maxCalls} calls and ${ledger.outputTokens} of ` +
    `${spend.maxOutputTokens} output tokens. What was complete is written; a further run needs a new go-ahead from the owner (--go-ahead <new id>).`
  );
}

/**
 * Records `call` (its output estimate standing in) before it is made; returns the record to settle.
 * @throws SpendStop when either cap is reached.
 */
export function reserve(lock: Lock, spend: Spend, call: Omit<CallRecord, 'estimated'>): CallRecord {
  const ledger = ledgerOf(lock, spend);
  if (ledger.calls >= spend.maxCalls || ledger.outputTokens >= spend.maxOutputTokens) throw new SpendStop(stopMessage(spend, ledger));
  const record: CallRecord = { ...call, estimated: true };
  ledger.calls += 1;
  ledger.outputTokens += call.outputTokens;
  ledger.log.push(record);
  return record;
}

/** Replaces `record`'s estimate with the reply's tokens. */
export function settleCall(lock: Lock, spend: Spend, reply: { record: CallRecord; inputTokens: number; outputTokens: number }): void {
  const ledger = ledgerOf(lock, spend);
  const { record } = reply;
  ledger.outputTokens += reply.outputTokens - record.outputTokens;
  record.outputTokens = reply.outputTokens;
  record.inputTokens = reply.inputTokens;
  delete record.estimated;
}
