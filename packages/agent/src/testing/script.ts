// The fake harness's script: what each attempt plays (D2). Published with the fake by `./testing`.
import type { Cost, Usage } from '../contracts.js';
import type { ErrorKind } from '../errors.js';

export type FakeStep =
  /** Emitted on its own before the first text, tool call or turn end; explicit only to place it (D29 S1). */
  | { type: 'acknowledged' }
  | { type: 'text'; delta: string }
  /**
   * One of our tools: the fake awaits the core's answer and records it. A function as `args` is called when the step
   * plays, so a script can name ids the run issued earlier.
   */
  | { type: 'toolCall'; name: string; args: unknown }
  /** A vendor built-in tool call: the core sees nothing of it but the `acknowledged` before it (D5, D29 S1). */
  | { type: 'builtinToolCall' }
  | {
      type: 'turnEnd';
      text?: string;
      output?: unknown;
      usage?: Usage;
      cost?: Cost;
      continues?: boolean;
      coverage?: 'count';
    }
  | {
      type: 'error';
      kind: ErrorKind;
      message?: string;
      resetsAt?: string;
      retryAfterMs?: number;
      /** The error says no model request of the turn left. */
      sent?: false;
      /** What the vendor reported for the cut-off turn, carried on the harness `error` event. */
      usage?: Usage;
      cost?: Cost;
    }
  | { type: 'delay'; ms: number }
  /** Waits mid-turn until a `message()` it accepts, then one macrotask, so the core logs the delivery first. */
  | { type: 'awaitMessage' }
  /** Waits mid-turn until the test calls `release()` on this session. */
  | { type: 'hold' }
  /** Ends the session's events, as a vendor process that dies between turns; after a final `turnEnd`, while idle. */
  | { type: 'endEvents' };

/** How a turn ends after `interrupt()` confirms or `kill()`: `aborted` unless the script sets another. */
export type FakeEnd = 'aborted' | 'normal' | ErrorKind;

export interface FakeInterrupt {
  /** Played after `interrupt()`, before it confirms; played all the same when it never confirms. */
  steps?: FakeStep[];
  /** Milliseconds until the confirmation, or never. Default 0. */
  confirmMs?: number | 'never';
  /** Holds the confirmation until it settles, then `confirmMs` runs. */
  after?: Promise<void>;
  end?: FakeEnd;
}

export interface FakeAttempt {
  /** A failure inside `start`: it arrives as the session's error, and `start` still returns the session. */
  startError?: { kind: ErrorKind; message?: string };
  /** Holds `acknowledged` and everything after it: a delay, or until the test calls `release()`. */
  gate?: { delayMs: number } | 'manual';
  /** `turns[0]` plays on `start`; each `turn()` plays the next, or an empty answer when none is left. */
  turns: FakeStep[][];
  /** One per `interrupt()` call, in order; the last repeats. */
  interrupts?: FakeInterrupt[];
  killEnd?: FakeEnd;
  /** What the error a `kill()` ends the turn with carries for it, as an adapter that counted a call before the kill. */
  killSpend?: { usage?: Usage; cost?: Cost };
  /** One per `message()` call, in order; absent means not accepted. `after` holds the answer until it settles. */
  messages?: { accepted: boolean; delayMs?: number; after?: Promise<void> }[];
  /** `after` holds the settling until it settles; else `delayMs`. */
  close?: { delayMs?: number; after?: Promise<void>; reject?: string };
  /** The id `acknowledged` carries: default the spec's `resumeId`, else `<harness>-s<n>` (D29 S1). */
  sessionId?: string;
  /** An adapter bug: plays its text, tool calls and turn ends with no `acknowledged` before them (D29 S1). */
  skipsAcknowledged?: boolean;
  /** Called inside `start()`, before it returns: a test's way to act while the core waits on the call. */
  onStart?: () => void;
}

const zeroUsage: Usage = { input: 0, cached: 0, output: 0 };

export const usage = (input: number, output: number): Usage => ({ input, cached: 0, output });

/** A turn that streams `text` and ends with it. */
export function answer(
  text: string,
  end: Partial<Extract<FakeStep, { type: 'turnEnd' }>> = {},
): FakeStep[] {
  return [
    { type: 'text', delta: text },
    {
      type: 'turnEnd',
      text,
      usage: usage(10, 5),
      cost: { usd: 0.01, source: 'estimated' },
      ...end,
    },
  ];
}

/** An attempt that answers `text` in one turn. */
export const oneShot = (text: string): FakeAttempt => ({ turns: [answer(text)] });

/** An attempt that fails with `kind` before its acknowledgement. */
export const failsBeforeAck = (
  kind: ErrorKind,
  extra: { resetsAt?: string } = {},
): FakeAttempt => ({
  turns: [[{ type: 'error', kind, message: `${kind} before the acknowledgement`, ...extra }]],
});

export { zeroUsage };
