// The scripted fake harness, published as `@galanov-and-co/agent/testing`: it is in no build's registry.
import type {
  Cost,
  Harness,
  HarnessContext,
  HarnessDeclaration,
  HarnessEvent,
  HarnessFactory,
  HarnessInput,
  HarnessSession,
  SessionSpec,
  ToolResult,
  Usage,
} from '../contracts.js';
import { AgentError } from '../errors.js';
import { EventQueue } from '../queue.js';
import type { FakeAttempt, FakeEnd, FakeInterrupt, FakeStep } from './script.js';

const baseDeclaration = {
  id: 'fake-a',
  builds: ['server', 'edge'],
  needs: 'nothing',
  auth: ['subscription'],
  textProtocols: [],
  toolLevels: ['read', 'all'],
  tools: {
    read: { server: ['look'], edge: ['look'] },
    all: { server: ['look', 'touch'], edge: ['look'] },
  },
  knownGaps: [],
  midTurnInput: true,
  steerRefusal: true,
  structuredOutput: true,
  workspace: true,
  mcp: true,
  env: [],
} as const satisfies HarnessDeclaration;

type Base = typeof baseDeclaration;

/** A fake declaration: the base with `overrides`, keeping their literal types for the `harnesses` field. */
export function fakeDeclaration<const O extends Partial<HarnessDeclaration> & { id: string }>(
  overrides: O,
): Omit<Base, keyof O> & O {
  return { ...baseDeclaration, ...overrides };
}

export type FakeCall =
  | { type: 'start'; session: number; spec: SessionSpec; input: HarnessInput }
  | { type: 'turn'; session: number; input: HarnessInput }
  | { type: 'message'; session: number; input: HarnessInput }
  | { type: 'interrupt'; session: number }
  | { type: 'kill'; session: number }
  | { type: 'close'; session: number };

export interface FakeToolResult {
  session: number;
  name: string;
  result: ToolResult;
}

export interface FakeOptions {
  declaration?: HarnessDeclaration;
  attempts: FakeAttempt[];
  /** A shared list the fake appends `<id>:<call>#<session>` to, so a test can order calls against events. */
  timeline?: string[];
  /** `Harness.end()`: `false` for a harness without one, else how it settles. */
  end?: false | { delayMs?: number; after?: Promise<void>; reject?: string };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Call ids unique across every fake in the process, as a vendor's are. */
let callCount = 0;

class FakeSession implements HarnessSession {
  readonly events = new EventQueue<HarnessEvent>();
  private turnIndex = 0;
  private interruptCount = 0;
  private messageCount = 0;
  private acknowledged = false;
  /** The main playback stops at its next step. */
  private halted = false;
  /** The current turn has ended, by its own turn end, an error or a stop. */
  private turnOver = false;
  private finalEnded = false;
  private closed = false;
  private releaseGate: (() => void) | null = null;
  private releaseHold: (() => void) | null = null;
  private messageWaiter: (() => void) | null = null;
  private acceptedMessages = 0;
  private awaitedMessages = 0;

  private readonly index: number;
  private readonly script: FakeAttempt;
  private readonly spec: SessionSpec;

  constructor(
    private readonly fake: FakeHarness,
    attempt: { readonly index: number; readonly script: FakeAttempt; readonly spec: SessionSpec },
  ) {
    this.index = attempt.index;
    this.script = attempt.script;
    this.spec = attempt.spec;
  }

  begin(): void {
    if (this.script.startError) {
      const { kind, message } = this.script.startError;
      this.emitError(new AgentError(kind, message ?? `${kind} inside start`));
      return;
    }
    void this.playTurn();
  }

  /** Releases the gate, else a `hold` step. */
  release(): void {
    const gate = this.releaseGate;
    if (gate) {
      this.releaseGate = null;
      gate();
      return;
    }
    const hold = this.releaseHold;
    this.releaseHold = null;
    hold?.();
  }

  message(input: HarnessInput): Promise<boolean> {
    this.fake.record({ type: 'message', session: this.index, input });
    const entry = this.script.messages?.[this.messageCount++];
    const accepted = entry?.accepted === true && !this.finalEnded;
    const answer = (): boolean => {
      if (accepted) {
        this.acceptedMessages += 1;
        const waiter = this.messageWaiter;
        this.messageWaiter = null;
        waiter?.();
      }
      return accepted;
    };
    if (entry?.after !== undefined) return entry.after.then(answer);
    if (entry?.delayMs === undefined) return Promise.resolve(answer());
    return sleep(entry.delayMs).then(answer);
  }

  turn(input: HarnessInput): void {
    this.fake.record({ type: 'turn', session: this.index, input });
    this.finalEnded = false;
    void this.playTurn();
  }

  interrupt(): void {
    this.fake.record({ type: 'interrupt', session: this.index });
    const scripts = this.script.interrupts ?? [{}];
    const entry: FakeInterrupt = scripts[Math.min(this.interruptCount++, scripts.length - 1)] ?? {};
    // An acknowledged turn stops at its next step; one held at its gate plays on if released first.
    if (this.acknowledged) this.halted = true;
    void this.runInterrupt(entry);
  }

  kill(): void {
    this.fake.record({ type: 'kill', session: this.index });
    this.halted = true;
    this.releaseGate = null;
    if (!this.turnOver) this.end(this.script.killEnd ?? 'aborted', this.script.killSpend);
    this.events.end();
  }

  close(): Promise<void> {
    this.fake.record({ type: 'close', session: this.index });
    this.closed = true;
    this.halted = true;
    this.events.end();
    const close = this.script.close;
    if (!close) return Promise.resolve();
    const settle = (): Promise<void> =>
      close.reject === undefined ? Promise.resolve() : Promise.reject(new Error(close.reject));
    if (close.after !== undefined) return close.after.then(settle);
    return close.delayMs === undefined ? settle() : sleep(close.delayMs).then(settle);
  }

  private async runInterrupt(entry: FakeInterrupt): Promise<void> {
    for (const step of entry.steps ?? []) {
      if (this.closed) return;
      await this.play(step);
    }
    const confirm = entry.confirmMs ?? 0;
    if (confirm === 'never') return;
    if (entry.after !== undefined) await entry.after;
    if (confirm > 0) await sleep(confirm);
    this.halted = true;
    this.releaseGate = null;
    if (!this.turnOver && !this.closed) this.end(entry.end ?? 'aborted');
  }

  private async playTurn(): Promise<void> {
    const first = this.turnIndex === 0;
    const steps =
      this.script.turns[this.turnIndex++] ?? (first ? [] : [{ type: 'turnEnd' as const }]);
    this.turnOver = false;
    this.halted = false;
    for (const step of steps) {
      if (this.halted || this.closed) return;
      await this.play(step);
    }
  }

  private async play(step: FakeStep): Promise<void> {
    switch (step.type) {
      case 'acknowledged':
      case 'builtinToolCall':
        await this.acknowledge();
        return;
      case 'text':
        if (await this.acknowledge()) this.events.push({ type: 'text', delta: step.delta });
        return;
      case 'toolCall': {
        if (!(await this.acknowledge())) return;
        const callId = `call-${(callCount += 1)}-${step.name}`;
        const args: unknown =
          typeof step.args === 'function' ? (step.args as () => unknown)() : step.args;
        const result = await this.spec.tools.call({ callId, name: step.name, args });
        this.fake.toolResults.push({ session: this.index, name: step.name, result });
        return;
      }
      case 'turnEnd':
        if (!(await this.acknowledge())) return;
        this.events.push({
          type: 'turnEnd',
          text: step.text ?? '',
          ...(step.output === undefined ? {} : { output: step.output }),
          usage: step.usage ?? { input: 0, cached: 0, output: 0 },
          cost: step.cost ?? { source: 'unknown' },
          continues: step.continues ?? false,
          ...(step.coverage ? { coverage: step.coverage } : {}),
        });
        if (step.continues !== true) {
          this.turnOver = true;
          this.finalEnded = true;
        } else {
          this.turnOver = false;
        }
        return;
      case 'error':
        this.emitError(
          new AgentError(step.kind, step.message ?? step.kind, {
            ...(step.reason === undefined ? {} : { reason: step.reason }),
            ...(step.resetsAt ? { resetsAt: step.resetsAt } : {}),
            ...(step.retryAfterMs === undefined ? {} : { retryAfterMs: step.retryAfterMs }),
            ...(step.sent === false ? { sent: false as const } : {}),
          }),
          {
            ...(step.usage === undefined ? {} : { usage: step.usage }),
            ...(step.cost === undefined ? {} : { cost: step.cost }),
          },
        );
        return;
      case 'delay':
        await sleep(step.ms);
        return;
      case 'awaitMessage':
        if (this.acceptedMessages <= this.awaitedMessages) {
          await new Promise<void>((resolve) => {
            this.messageWaiter = resolve;
          });
        }
        this.awaitedMessages += 1;
        await sleep(0);
        return;
      case 'hold':
        await new Promise<void>((resolve) => {
          this.releaseHold = resolve;
        });
        return;
      case 'endEvents':
        // One macrotask first, so the core applies the turn end before the events end.
        await sleep(0);
        this.events.end();
        return;
    }
  }

  /** Plays `acknowledged` once, after the gate; false when the turn ended meanwhile. */
  private async acknowledge(): Promise<boolean> {
    if (this.acknowledged) return !this.closed;
    const gate = this.script.gate;
    if (gate === 'manual') {
      await new Promise<void>((resolve) => {
        this.releaseGate = resolve;
      });
    } else if (gate) {
      await sleep(gate.delayMs);
    }
    if (this.turnOver || this.closed) {
      this.halted = true;
      return false;
    }
    this.acknowledged = true;
    if (this.script.skipsAcknowledged === true) return true;
    this.events.push({
      type: 'acknowledged',
      sessionId:
        this.script.sessionId ?? this.spec.resumeId ?? `${this.fake.declaration.id}-s${this.index}`,
    });
    return true;
  }

  private end(how: FakeEnd, spend: { usage?: Usage; cost?: Cost } = {}): void {
    this.turnOver = true;
    this.finalEnded = true;
    if (how === 'normal') {
      this.events.push({
        type: 'turnEnd',
        text: '',
        usage: { input: 0, cached: 0, output: 0 },
        cost: { source: 'unknown' },
        continues: false,
      });
      return;
    }
    this.emitError(new AgentError(how, `${how} after a stop`), spend);
  }

  private emitError(error: AgentError, spend: { usage?: Usage; cost?: Cost } = {}): void {
    this.turnOver = true;
    this.finalEnded = true;
    this.halted = true;
    this.events.push({ type: 'error', error, ...spend });
    this.events.end();
  }
}

/** The fake harness: plays one scripted attempt per `start`, records every call it receives. */
export class FakeHarness {
  readonly declaration: HarnessDeclaration;
  readonly calls: FakeCall[] = [];
  readonly toolResults: FakeToolResult[] = [];
  readonly sessions: FakeSession[] = [];
  private readonly attempts: FakeAttempt[];
  private readonly timeline: string[] | undefined;
  private readonly endScript: FakeOptions['end'];

  constructor(options: FakeOptions) {
    this.declaration = options.declaration ?? baseDeclaration;
    this.attempts = [...options.attempts];
    this.timeline = options.timeline;
    this.endScript = options.end;
  }

  record(call: FakeCall): void {
    this.calls.push(call);
    this.timeline?.push(`${this.declaration.id}:${call.type}#${call.session}`);
  }

  /** Releases a manual gate on session `index` (default the latest). */
  release(index = this.sessions.length - 1): void {
    this.sessions[index]?.release();
  }

  callsOf<T extends FakeCall['type']>(type: T): Extract<FakeCall, { type: T }>[] {
    return this.calls.filter((call): call is Extract<FakeCall, { type: T }> => call.type === type);
  }

  /** What the core passed the factory, one per run that used this harness. */
  readonly contexts: HarnessContext[] = [];

  readonly factory: HarnessFactory = (context): Harness => {
    this.contexts.push(context);
    return this.harness();
  };

  private harness = (): Harness => ({
    start: (spec, input) => {
      const index = this.sessions.length;
      const script = this.attempts.shift() ?? {
        turns: [[{ type: 'error', kind: 'invalid', message: 'no script left' }]],
      };
      const session = new FakeSession(this, { index, script, spec });
      this.sessions.push(session);
      this.record({ type: 'start', session: index, spec, input });
      session.begin();
      script.onStart?.();
      return session;
    },
    ...(this.endScript === false ? {} : { end: () => this.end() }),
  });

  /** `Harness.end()` calls, kept apart from `calls`; the timeline gets `<id>:end`. */
  ends = 0;

  private end(): Promise<void> {
    this.ends += 1;
    this.timeline?.push(`${this.declaration.id}:end`);
    const script = this.endScript || {};
    const settle = (): Promise<void> =>
      script.reject === undefined ? Promise.resolve() : Promise.reject(new Error(script.reject));
    if (script.after !== undefined) return script.after.then(settle);
    return script.delayMs === undefined ? settle() : sleep(script.delayMs).then(settle);
  }
}
