// The contract suite's types (D3): a case, the context the frame hands it, and what an adapter supplies.
import type { Agent, AgentConfig, AgentInternals, Run } from '../../../src/agent.js';
import type {
  Build,
  Effort,
  HarnessDeclaration,
  HarnessEvent,
  HarnessFactory,
  HarnessInput,
  HarnessSession,
  MediaAccess,
  MediaInput,
  MediaProvider,
  MediaRequest,
  ProviderDeclaration,
  SessionSpec,
} from '../../../src/contracts.js';
import type { ErrorKind } from '../../../src/errors.js';
import type { ExactModel, LogEvent, RunStreamEvent } from '../../../src/events.js';
import type { Recorded } from '../record.js';

export type Mode = 'live' | 'replay';

/** What a case reads of the session the frame wrapped: every call and event the adapter saw or sent. */
export interface Seen {
  /** Every logged event, from the agent's `onEvent` sink. */
  readonly logged: LogEvent[];
  /** Each `start(spec, input)` the core made, after any trigger changed it. */
  readonly starts: { spec: SessionSpec; input: HarnessInput }[];
  /** The harness events' types, in the order the core read them. */
  readonly events: HarnessEvent['type'][];
  /** One per `close()` the core called: whether it had settled when the run's final event arrived. */
  readonly closes: { settled: boolean; settledBeforeFinal?: boolean }[];
  /** The core's calls on each session, numbered in `start` order; a `message()` once it is answered. */
  readonly calls: SessionCall[];
}

export interface SessionCall {
  readonly session: number;
  readonly call: 'start' | 'message' | 'turn' | 'interrupt' | 'kill';
  readonly accepted?: boolean;
}

/** A harness event as the frame saw it, before the core reads it, with the session it came on. */
export interface SeenEvent {
  readonly event: HarnessEvent;
  /** The adapter's session itself: a call on it is the case's, never recorded in `seen.calls`. */
  readonly session: HarnessSession;
  readonly index: number;
}

export interface CaseContext {
  readonly adapter: ContractAdapter;
  readonly mode: Mode;
  /** The exact model every case runs on, so no second cell follows. */
  readonly model: ExactModel;
  /** The category, one cell on `model`, that a case's children are created on (D26). */
  readonly category: string;
  /** An agent on the adapter alone, with the case's configuration; `internals.retryDelaysMs` shortens the retry. */
  agent(config?: Partial<AgentConfig>, internals?: CaseInternals): Agent;
  /** Reads a run's whole stream, noting at its final event which `close()` calls had settled. */
  collect(run: Run): Promise<RunStreamEvent[]>;
  readonly seen: Seen;
  /** Called once at the case's first `acknowledged`, the first session's `session.created` (D29 S1). */
  atAcknowledged(fn: () => void | Promise<void>): void;
  /** Called at every harness event, before the core reads it. */
  atEvent(fn: (seen: SeenEvent) => void | Promise<void>): void;
  /** Live: the one vendor process the case's session runs; fails unless there is exactly one. */
  vendorPid(): number;
}

/**
 * A capability a case needs; without it the core must refuse the case loudly, naming it. A capability the core
 * meets another way has no `attempt`: without `midTurnInput` the core wakes the session instead (D4), and without
 * `steerRefusal` the harness reports every steer accepted (D3), so the case is refused by the declaration alone.
 */
export interface Need {
  /** The words the core's refusal names the capability with. */
  readonly capability: string;
  met(declaration: HarnessDeclaration): boolean;
  /** Makes the call the core must refuse; it throws `invalid` naming `capability`. */
  attempt?(ctx: CaseContext): unknown;
}

/** The internals a case may set on its agent (D29 S5). */
export type CaseInternals = Pick<AgentInternals, 'retryDelaysMs'>;

/** What a `during` trigger is called with, at each attempt's acknowledgement and its first output (D3). */
export interface DuringContext {
  readonly at: 'acknowledged' | 'output';
  /** The spec passed to this attempt's `start`, after any `before` trigger: `resumeId` tells a retry (D29 S5). */
  readonly spec: SessionSpec;
  vendorPid(): number;
}

/** A case on the harness contract, run through an agent on the adapter's harness. */
export interface TextCase {
  readonly name: string;
  readonly kind: 'text';
  readonly needs?: readonly Need[];
  /** Live, its failure is provoked by the adapter's trigger, or the case is on its `byDesign` list (D3). */
  readonly trigger?: true;
  /** The error kind this case's vendor frame carries: a live run that meets one saves the real frame (D3). */
  readonly errorKind?: ErrorKind;
  run(ctx: CaseContext): Promise<void>;
}

/** One request a media provider sent during a case. */
export interface MediaSent {
  readonly method: string;
  readonly url: string;
}

/** What the frame hands a media case: the provider's four calls, on the adapter's endpoint and key. */
export interface MediaContext {
  readonly mode: Mode;
  readonly provider: MediaProvider;
  readonly access: MediaAccess;
  /** A key the provider's vendor does not know. */
  readonly wrongAccess: MediaAccess;
  /** The cheapest request the endpoint takes: one image. */
  readonly request: MediaRequest;
  /** The same request with an input the endpoint refuses once it runs the job. */
  readonly refusedRequest: MediaRequest;
  /** The wait between two status reads: the package's own live, none on a replay. */
  readonly pollMs: number;
  /** Every request the provider has sent in this case, in order. */
  sent(): readonly MediaSent[];
}

/** A case on the media-provider contract, run on the provider's calls themselves, with no agent. */
export interface MediaCase {
  readonly name: string;
  readonly kind: 'media';
  readonly needs?: undefined;
  /** Live, the vendor cannot be made to give it on purpose: the case is on the adapter's `byDesign` list (D3). */
  readonly trigger?: true;
  /** The error kind this case's vendor frame carries: a live run that meets one saves the real frame (D3). */
  readonly errorKind?: ErrorKind;
  run(ctx: MediaContext): Promise<void>;
}

export type ContractCase = TextCase | MediaCase;

/** A trigger for a case a live call provokes on purpose (D3). */
export type Trigger =
  | {
      /** Applied before `start`: a changed spec, and env entries for this session's `childEnv` only. */
      before(spec: SessionSpec): { spec?: SessionSpec; env?: Readonly<Record<string, string>> };
    }
  | {
      /**
       * Called at every attempt's acknowledgement and again at its first output (its first text or tool call, a
       * vendor built-in one included); the trigger decides when it acts (D3).
       */
      during(ctx: DuringContext): void | Promise<void>;
    };

export type Triggers = Readonly<Partial<Record<string, Trigger>>>;

/** A case the adapter cannot run as written (D3). */
export type ByDesignEntry =
  | {
      readonly case: string;
      readonly reason: 'cannot be provoked';
      /** The recording replay runs: a docs frame (`source: 'docs'`) or a probe capture. */
      readonly frame: string;
    }
  | {
      readonly case: string;
      readonly reason: 'does not arise';
      /** Why, with a vendor citation, or the docs frame proving the absence. */
      readonly why: string;
    };

export type ByDesign = readonly ByDesignEntry[];

/** What an adapter's contract files hand the suite. */
export interface ContractAdapter {
  readonly declaration: HarnessDeclaration;
  /** The exact model id the cases run on: the cheapest that proves them. */
  readonly model: string;
  readonly effort?: Effort;
  readonly auth: 'subscription' | { readonly provider: string; readonly apiKey: string };
  /** Providers for an API-key adapter. */
  readonly providers?: readonly ProviderDeclaration[];
  readonly build?: Build;
  /** One case's harness: live, the real adapter; replay, the adapter over the case's recording, or `missing`. */
  harness(caseName: string, mode: Mode): HarnessFactory | { readonly missing: string };
  /** The tool names the vendor reported for a started session. */
  observedTools(spec: SessionSpec): readonly string[];
  /**
   * Live: registers the listener, replacing any earlier one, that the adapter calls at each vendor call's first
   * output. No harness event shows a vendor built-in tool call, so without it the first output is the first `text`
   * or `turnEnd` (D3).
   */
  watchOutput?(listener: () => void): void;
  /** Live: the vendor process ids that appeared since the case started. */
  vendorPids?(): readonly number[];
  /** Record mode: what the vendor sent during the case. */
  recorded?(): { vendor: string; version: string; recorded: Recorded } | undefined;
  /** The vendor's own frame for the case's last error, saved when its case replays from a docs frame. */
  errorFrame?(): unknown;
}

/** What a media provider's contract files hand the suite. */
export interface MediaContractAdapter {
  readonly declaration: ProviderDeclaration;
  /** The endpoint the cases run on, and its cheapest setting. */
  readonly endpoint: string;
  readonly effort?: Effort;
  readonly auth: { readonly provider: string; readonly apiKey: string };
  readonly input: MediaInput;
  /** An input the endpoint accepts at the submit and refuses once it runs the job. */
  readonly refusedInput: MediaInput;
  /** One case's provider: live, the real one; replay, the provider over the case's recording, or `missing`. */
  media(
    caseName: string,
    mode: Mode,
  ):
    | {
        readonly provider: MediaProvider;
        sent(): readonly MediaSent[];
        problems?(): readonly string[];
      }
    | { readonly missing: string };
  /** Record mode: the exchanges of the case. */
  recorded?(): { vendor: string; version: string; recorded: Recorded } | undefined;
  /** Live: the vendor's own frame for the case's last error reply, with the kind the adapter gave it. */
  errorFrame?(): { readonly kind: ErrorKind; readonly frame: unknown } | undefined;
}
