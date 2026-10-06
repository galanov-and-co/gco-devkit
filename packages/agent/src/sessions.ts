// A run's sessions (RFC §11, D4, D26): what the core keeps per session beside the log, the checks a session's cells
// pass before it starts (D9), and a child's plan from a `session_create` item. No Node built-in (D29).
import type { AgentSetup, HarnessEntry } from './agent.js';
import type { Cost, HarnessSession, JsonSchema, ToolingLevel, Usage } from './contracts.js';
import { RETRIES } from './declarations/defaults.js';
import {
  errorSentence,
  type AttemptError,
  type NoSessionOption,
  type SkippedHarness,
} from './errors.js';
import type { ModelChoice } from './events.js';
import type { RunState } from './log.js';
import { categoryKind, resolve, type Attempt } from './routing.js';

export const TOOLING: readonly ToolingLevel[] = ['none', 'builtin', 'full'];

/** A run-unique id for a session, turn, message or task: never a counter, which a continue would reuse (D29). */
export const newId = (): string => globalThis.crypto.randomUUID();

/** One attempt on one cell: the session object `start()` returned and what the core knows of it. */
export interface Current {
  readonly session: HarnessSession;
  readonly attempt: Attempt;
  readonly entry: HarnessEntry;
  /** The messages its `start` carried, logged delivered at its acknowledgement (D4). */
  readonly carried: readonly string[];
  /** The steps its `start` took: its turn and each carried message, given back if it is not acknowledged (D27). */
  readonly steps: number;
  /** No cell after this one can run now: a `transient` failure here is retried (D29 S5). */
  readonly last: boolean;
  /** The harness acknowledged this `start` (D29 S1). */
  acknowledged: boolean;
  /** A failure before the acknowledgement that must not move to the next cell: the vendor already answered (D5). */
  noFallback: boolean;
  /** What the harness's `error` event reported for the turn it cut off (D17); empty until one does. */
  spend: { readonly usage?: Usage; readonly cost?: Cost };
  /** The attempt or its session has ended: no further event changes anything. */
  over: boolean;
  /** Resolves once the core has applied the acknowledgement, or the attempt is over. */
  readonly opened: Promise<void>;
  readonly open: () => void;
}

/**
 * A retry from the moment its failure is logged with the retry mark: waiting for the failed harness session's
 * `close()`, then for its delay (D29 S5).
 */
export interface PendingRetry {
  readonly n: number;
  /** A stop cancelled it: the retry is not made. */
  cancelled: boolean;
  /** Resolves when the wait is over: its delay ran out, or it was cancelled. */
  readonly woken: Promise<void>;
  readonly wake: () => void;
}

/** One `session_create` item's answer: the child's id, or why it was never created (D29 S12). */
export type CreateEntry = { session_id: string } | { error: string };

/** One session of the run, as the core tracks it beside the log. Before its acknowledgement it has no id. */
export class SessionRun {
  /** The harness's own id, set at the acknowledgement (D29 S1). */
  sessionId = '';
  /** `session.created` is logged: the session exists, and every later `start` is a resume (D29 S1). */
  created = false;
  /** From its `start` call until a turn ends with no further turn, or its attempt ends unacknowledged (D4). */
  active = false;
  current: Current | null = null;
  turnId: string | null = null;
  /** The core called `interrupt()` or `kill()` on it: whatever ends now is `aborted` (D6). */
  interrupted = false;
  lastResult: { text: string; output?: unknown } | null = null;
  /** This session's failed attempts and breaker skips: a no-cell error lists them (RFC §10). */
  readonly failures: AttemptError[] = [];
  readonly skips: SkippedHarness[] = [];
  /** Each option tried or skipped before the acknowledgement, for `noSessionSentence` (D29 S12). */
  readonly options: NoSessionOption[] = [];
  /** Calls of ours a process death left without an outcome, told to the session at its next start (RFC §13). */
  notices: string[] = [];
  /** The retries made in the current retry sequence (D29 S5). */
  retries = 0;
  retry: PendingRetry | null = null;
  /** A fresh child's `session_create` answer, called once when it is acknowledged or left with no cell. */
  settle: ((entry: CreateEntry) => void) | null = null;
  /** The `session_message` calls that wait on this session's resume: each told its outcome (D29 S2, S11). */
  waiters: { readonly from: string; readonly done: (error?: string) => void }[] = [];

  constructor(
    /** Its recorded cell alone, with `resumeId`, from its acknowledgement on (D4, D29 S1). */
    public plan: {
      /** The category or exact model it was asked for. */
      readonly model: ModelChoice;
      readonly tooling: ToolingLevel;
      readonly parentId?: string;
      readonly prompt?: string;
      /** The cells it tries, in order; a created session has its own one only (D4). */
      readonly attempts: readonly Attempt[];
      /** The session a resumed `start` continues: its own id (RFC §13, D29 S1). */
      readonly resumeId?: string;
    },
    /** A fresh child's creator call and its index in the batch (D29 S12). */
    readonly origin?: { readonly callId: string; readonly item: number },
  ) {}

  get isTop(): boolean {
    return this.plan.parentId === undefined;
  }

  /** Whether its harness session is live and idle: a wake reaches it with `turn()` (D4). */
  get idle(): boolean {
    const current = this.current;
    return (
      !this.active &&
      current !== null &&
      current.acknowledged &&
      !current.over &&
      this.turnId === null
    );
  }
}

/** Why a cell cannot run a session at `tooling` on this agent (D9, D12), or undefined. */
export function cellRefusal(
  setup: AgentSetup,
  attempt: Attempt,
  session: { readonly tooling: ToolingLevel; readonly output?: JsonSchema },
): string | undefined {
  const { declaration } = setup.harnesses.get(attempt.harness)!;
  if (!Object.hasOwn(setup.registry.adapters, declaration.id))
    return `${declaration.id} has no adapter in the ${setup.registry.build} build`;
  const level = setup.builtin;
  if (session.tooling !== 'none' && level !== null && !declaration.toolLevels.includes(level)) {
    return `${declaration.id} offers no '${level}' built-in tools; it offers: ${declaration.toolLevels.join(', ') || 'none'}`;
  }
  const servers = Object.keys(setup.mcp).length > 0;
  if (
    session.tooling === 'full' &&
    ((setup.workspace && !declaration.workspace) || (servers && !declaration.mcp))
  ) {
    return `${declaration.id} does not support workspace settings or mcp servers; start it at 'builtin'`;
  }
  if (session.output !== undefined && !declaration.structuredOutput)
    return `${declaration.id} does not support structured output`;
  return undefined;
}

/** A child's plan from one `session_create` item, or the refusal its `{ error }` entry carries (D9, D26, D29 S12). */
export function planChild(
  setup: AgentSetup,
  creator: SessionRun,
  item: Readonly<Record<string, unknown>>,
):
  | { model: string; tooling: ToolingLevel; prompt: string; attempts: Attempt[] }
  | { refusal: string } {
  const { prompt, model } = item;
  if (typeof prompt !== 'string' || prompt.trim() === '')
    return { refusal: 'a session needs a prompt' };
  if (typeof model !== 'string')
    return { refusal: 'session_create takes a category, not an exact model' };
  if (categoryKind(setup.registry.table, model) === 'media')
    return { refusal: `${model} is a media category; sessions take text categories` };
  const tooling = (item['tooling'] as ToolingLevel | undefined) ?? creator.plan.tooling;
  if (TOOLING.indexOf(tooling) > TOOLING.indexOf(creator.plan.tooling))
    return { refusal: `tooling '${tooling}' is above its creator's '${creator.plan.tooling}'` };
  let attempts: Attempt[];
  try {
    attempts = resolve({
      routes: setup.registry.routes,
      declared: new Set(setup.harnesses.keys()),
      model,
      random: setup.random,
    });
  } catch (error) {
    return { refusal: (error as Error).message };
  }
  for (const attempt of attempts) {
    const refusal = cellRefusal(setup, attempt, { tooling });
    if (refusal !== undefined) return { refusal };
  }
  return { model, tooling, prompt, attempts };
}

/** A session as `session_list` and `session_read` show it: `running`, `idle` or `error` (D29 S3). */
export function sessionView(
  session: SessionRun,
  context: { readonly state: RunState; readonly caller: string; readonly full: boolean },
): Record<string, unknown> {
  const { state, caller, full } = context;
  const recorded = state.sessions.get(session.sessionId);
  const terminal = state.terminal.get(session.sessionId);
  // Derived, never stored; a stopped session is idle (D29 S3).
  const status = terminal !== undefined ? 'error' : session.active ? 'running' : 'idle';
  const view: Record<string, unknown> = {
    session_id: session.sessionId,
    ...(session.plan.parentId === undefined ? {} : { parent_session_id: session.plan.parentId }),
    model: session.plan.model,
    status,
    ...(terminal === undefined ? {} : { error: errorSentence(session.sessionId, terminal) }),
    ...(status === 'running' && session.retry !== null
      ? { note: `retrying ${session.retry.n}/${RETRIES}` }
      : {}),
    ...(session.sessionId === caller ? { you: true } : {}),
  };
  if (!full) return view;
  return {
    ...view,
    tooling: session.plan.tooling,
    ...(session.plan.prompt === undefined ? {} : { prompt: session.plan.prompt }),
    ...(recorded === undefined ? {} : { harness: recorded.harness, harness_model: recorded.model }),
    ...(recorded?.effort === undefined ? {} : { effort: recorded.effort }),
    ...(session.lastResult === null ? {} : { last_result: session.lastResult.text }),
  };
}
