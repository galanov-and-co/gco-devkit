// The contracts every adapter fulfils (RFC §3.1). Generic terms only: a harness or provider name is data here.
import type { AgentError } from './errors.js';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Build = 'server' | 'edge';
export type AuthMethod = 'subscription' | 'apiKey';
/** A session's tooling level (RFC §8). */
export type ToolingLevel = 'none' | 'builtin' | 'full';
/** The agent's built-in tool level (RFC §8, D10). */
export type BuiltinLevel = 'read' | 'all';
export type Medium = 'text' | 'image' | 'video';

/** A JSON Schema document (D13). */
export type JsonSchema = Readonly<Record<string, unknown>>;

/**
 * What a harness supports, as plain data (D28). Every field is required: a harness without a capability writes
 * `false` or `[]`, so a capability added here fails to compile until every harness declares it.
 */
export interface HarnessDeclaration {
  readonly id: string;
  /** The builds that carry this harness (RFC §6). */
  readonly builds: readonly Build[];
  /** What a build must offer to carry it, for the refusal in a build that lacks it (RFC §6). */
  readonly needs: string;
  readonly auth: readonly AuthMethod[];
  /** On an API key, the text protocols the harness can call; `[]` on a subscription harness. */
  readonly textProtocols: readonly string[];
  readonly toolLevels: readonly BuiltinLevel[];
  /** The vendor's tools per level, per build (D10). */
  readonly tools: Readonly<
    Record<BuiltinLevel, Readonly<Partial<Record<Build, readonly string[]>>>>
  >;
  /** Behaviour a capability field cannot state (D28). */
  readonly knownGaps: readonly string[];
  readonly midTurnInput: boolean;
  /** Whether the harness can report a refused mid-turn message (D3). */
  readonly steerRefusal: boolean;
  readonly structuredOutput: boolean;
  readonly workspace: boolean;
  readonly mcp: boolean;
  /** The variables its process gets beyond the common allowlist (D15). */
  readonly env: readonly string[];
}

/** A provider's text endpoint (RFC §3.1). */
export interface TextEndpoint {
  readonly protocol: string;
  readonly flavour: string;
  readonly baseUrl: string;
  readonly authScheme: string;
  /** Headers every request to the endpoint carries, with these values and no other. */
  readonly headers?: Readonly<Record<string, string>>;
  /** The provider's price per model, by the id the endpoint knows it by: what an estimate is priced at. */
  readonly prices?: Readonly<Record<string, TokenPrice>>;
}

/** A model's price in USD per million tokens. A cache rate left out is not known. */
export interface TokenPrice {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

/** What a provider serves, as plain data (D28). */
export interface ProviderDeclaration {
  readonly id: string;
  readonly serves: readonly Medium[];
  readonly text: TextEndpoint | null;
}

/** A picture given as bytes, with its media type. */
export interface PictureBytes {
  readonly data: Uint8Array;
  readonly mediaType: string;
}

/**
 * Makes a picture given as bytes a link the model reads: the provider's storage flow, on the access's key (P6, D16).
 * Rejects with the flow's error, `sent: false`.
 */
export type PictureLink = (picture: PictureBytes, signal?: AbortSignal) => Promise<URL>;

/** How a session is authenticated: a subscription login, or a provider key the host passed in code (D15). */
export type Access =
  | { readonly kind: 'subscription' }
  | {
      readonly kind: 'apiKey';
      readonly provider: string;
      readonly apiKey: string;
      readonly endpoint: TextEndpoint;
      /** The provider's flow for a picture given as bytes, where the build carries its media adapter. */
      readonly link?: PictureLink;
    };

/** How much of a picture the model reads; omitted, the model's default, and nothing is sent (P6, D16). */
export type ImageDetail = 'low' | 'high';

/**
 * A picture part: bytes with their media type, an `image/*` type with no parameter, or an `https:` link passed
 * through as it is (P6).
 */
export type ImagePart =
  | {
      readonly type: 'image';
      readonly mediaType: string;
      readonly data: Uint8Array;
      readonly detail?: ImageDetail;
    }
  | {
      readonly type: 'image';
      readonly data: URL;
      readonly mediaType?: undefined;
      readonly detail?: ImageDetail;
    };

/** One part of a harness's input. File parts arrive as paths in the run folder (D16). */
export type HarnessInputPart =
  | { readonly type: 'text'; readonly text: string }
  | ImagePart
  | { readonly type: 'file'; readonly name: string; readonly path: string };

export type HarnessInput = string | readonly HarnessInputPart[];

/** One of our tools, as an adapter hands it to its vendor (D13). */
export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly input: JsonSchema;
  /** The cap on one result in characters, from `maxResultTokens` (D13). */
  readonly maxResultChars?: number;
}

export interface ToolCall {
  readonly callId: string;
  readonly name: string;
  readonly args: unknown;
}

/** The core's answer to a call of one of our tools: a failure is text the model reads. */
export interface ToolResult {
  readonly ok: boolean;
  readonly text: string;
}

/** Our tools for one session: their definitions and the call-back the core answers (RFC §3.1). */
export interface SessionTools {
  readonly specs: readonly ToolSpec[];
  /** The call-back the adapter uses to run one of our tools (D29). */
  call(call: ToolCall): Promise<ToolResult>;
}

export type McpServer =
  | {
      readonly command: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
    }
  | { readonly url: string; readonly headers?: Readonly<Record<string, string>> };

/** What a harness gets to start a session (RFC §3.1). */
export interface SessionSpec {
  readonly model: string;
  readonly effort?: Effort;
  readonly access: Access;
  readonly tooling: ToolingLevel;
  /** The effective built-in level: `null` for none. */
  readonly builtin: BuiltinLevel | null;
  readonly tools: SessionTools;
  readonly workspace: boolean;
  readonly mcp: Readonly<Record<string, McpServer>>;
  readonly output?: JsonSchema;
  /**
   * True when the agent has an `eventLogDir`. Every session keeps its transcript for the run's life either way; false
   * asks the adapter to remove it at the run's end, `Harness.end()` (D16, D29).
   */
  readonly keepTranscript: boolean;
  /** To resume: the session's id, which is its harness's own (D29 S1), with its cost so far (D17). */
  readonly resumeId?: string;
  readonly costSoFar?: number;
  /**
   * Env entries for this session's child process only, the test-side input D3's `before` triggers return. A process
   * adapter applies, over D15's allowlist, only the entries its declaration's `env` names (D29).
   */
  readonly childEnv?: Readonly<Record<string, string>>;
}

export interface Usage {
  readonly input: number;
  readonly cached: number;
  readonly output: number;
}

/**
 * A cost, never 0 when unknown (D17). `reported` is the provider's own figure for what it billed; `estimated` is
 * the package's, from token counts and prices, and so is a sum that holds one estimate (decision 22).
 */
export interface Cost {
  readonly usd?: number;
  readonly source: 'reported' | 'estimated' | 'unknown';
}

/** The generic events a session emits (RFC §3.1). */
export type HarnessEvent =
  /**
   * The harness acknowledged the start: once per `start`, before any `text`, tool call or `turnEnd`, with its own
   * session id; on a resumed `start`, the id it resumed (D29 S1).
   */
  | { readonly type: 'acknowledged'; readonly sessionId: string }
  | { readonly type: 'text'; readonly delta: string }
  | {
      readonly type: 'turnEnd';
      readonly text: string;
      readonly output?: unknown;
      readonly usage: Usage;
      readonly cost: Cost;
      /** True until the turn ends seen so far name every input the adapter accepted (D4). */
      readonly continues: boolean;
      /** `'count'` when the adapter closed the turn without the vendor naming its inputs (D4). */
      readonly coverage?: 'count';
    }
  | {
      readonly type: 'error';
      readonly error: AgentError;
      /**
       * What the vendor reported for the turn the error cut off, when it reported any (D17, D29 S5). An adapter
       * that knows no model request of the turn left names no cost and marks `error` `sent: false`: the turn is
       * then no part of the run's total (decision 22). Any other error with no cost makes the total `unknown`.
       */
      readonly usage?: Usage;
      readonly cost?: Cost;
    };

/** One harness conversation. The core calls `close()` exactly once on every session `start()` returned (D20). */
export interface HarnessSession {
  readonly events: AsyncIterable<HarnessEvent>;
  /** Mid-turn input only; reports whether the harness accepted it (D4). */
  message(input: HarnessInput): Promise<boolean>;
  /** The wake: starts the next turn, never the first (D4). */
  turn(input: HarnessInput): void;
  interrupt(): void;
  kill(): void;
  close(): Promise<void>;
}

/** A harness adapter for one run. `start` never throws or rejects: a failure arrives as the session's `error`. */
export interface Harness {
  start(spec: SessionSpec, input: HarnessInput): HarnessSession;
  /**
   * The run's end: called once, after every session's `close()` has settled and before the final event; where an
   * adapter removes what its sessions kept for the run's life (D16, D29). A rejection is logged, never fatal.
   */
  end?(): Promise<void>;
}

export interface HarnessContext {
  readonly runId: string;
  /** The agent's `eventLogDir`, when it has one: a harness that stores its own sessions keeps them under it. */
  readonly logDir?: string;
}

export type HarnessFactory = (context: HarnessContext) => Harness;

/** The key a media provider's calls take: the one the host passed for the harness whose provider serves the medium (D15). */
export interface MediaAccess {
  readonly apiKey: string;
}

/** The media kinds a job may be. */
export type MediaKind = 'image' | 'video';

/** What a media call takes, in the package's own terms; a provider maps it to its endpoint's fields (RFC §17). */
export interface MediaInput {
  readonly prompt?: string;
  /**
   * Reference images: bytes, which the adapter uploads by its provider's flow, or `https:` links, passed through to
   * the provider as they are.
   */
  readonly images?: readonly (Uint8Array | URL)[];
  /** A size the endpoint names, or a width and a height in pixels. */
  readonly size?: string | { readonly width: number; readonly height: number };
}

export interface MediaRequest {
  readonly kind: MediaKind;
  /** The provider's endpoint: a media cell's model. */
  readonly endpoint: string;
  readonly effort?: Effort;
  readonly input: MediaInput;
  /** Ends an upload, or the call before its submit is sent; never a submit in flight. */
  readonly signal?: AbortSignal;
}

/** A job the provider accepted, as the core holds it; an adapter's own job type extends it with what it needs. */
export interface MediaJobRef {
  readonly endpoint: string;
  /** The provider's own id for the job. */
  readonly providerJobId: string;
}

/** One output of a finished job: where the provider serves it, and what it is. */
export interface MediaOutput {
  readonly url: string;
  /** Its media type. */
  readonly type: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationS?: number;
}

/**
 * One poll's answer: the job in progress, or final, finished with its outputs or failed with its error, each with
 * what the provider's reply says it cost. `retryAfterMs` replaces the schedule's next wait when longer, up to
 * `RETRY_AFTER_MAX_MS`.
 */
export type MediaPoll =
  | { readonly status: 'in_progress'; readonly retryAfterMs?: number }
  | {
      readonly status: 'finished';
      readonly files: readonly MediaOutput[];
      readonly cost: Cost;
      readonly retryAfterMs?: number;
    }
  | { readonly status: 'failed'; readonly error: AgentError; readonly cost: Cost };

/** The part of a job's id its adapter writes and reads: its format version and payload. */
export interface MediaIdPart {
  /** Lower-case letters and digits. */
  readonly v: string;
  /** base64url. */
  readonly payload: string;
}

/**
 * A media provider's job calls. Each takes the key in code, and each request has an end of its own: one
 * with no reply for `mediaFailMs` is a request without a reply.
 */
export interface MediaAdapter {
  /** The kinds this adapter serves. */
  readonly kinds: readonly MediaKind[];
  /**
   * One submit request, never retried and ended by no signal: a submit sent is waited for. Rejects with the error,
   * `sent: false` where no submit request left, or `SubmitUnanswered` for one that got no reply to read.
   */
  submit(access: MediaAccess, request: MediaRequest): Promise<MediaJobRef>;
  /** One poll. A read that did not answer for the job rejects with `PollFailure`; the signal, with `aborted`. */
  poll(
    access: MediaAccess,
    job: MediaJobRef,
    options?: { readonly signal?: AbortSignal },
  ): Promise<MediaPoll>;
  /**
   * One output's bytes, a stall being no byte for `mediaFailMs`. A file the host no longer holds rejects
   * `invalid`, which is final; a stall or a missing reply, `transient`.
   */
  fetchFile(
    access: MediaAccess,
    job: MediaJobRef,
    options: { readonly file: MediaOutput; readonly signal?: AbortSignal },
  ): Promise<Uint8Array>;
  /** One cancel request; resolves whatever the provider answers, since a running job may outlive it. */
  cancel(access: MediaAccess, job: MediaJobRef): Promise<void>;
  /**
   * A picture of `run()`'s input given as bytes, made a link the provider's text endpoint reads: uploaded and
   * signed by the same flow as a job's references (P6, D16). Rejects as a failed upload does, `sent: false`.
   */
  link?(access: MediaAccess, picture: PictureBytes, signal?: AbortSignal): Promise<URL>;
  /** The job as its id carries it. */
  encodeId(job: MediaJobRef): MediaIdPart;
  /** The job its id carries. Throws `invalid` for a part this adapter does not read, or a URL it does not trust. */
  decodeId(part: MediaIdPart): MediaJobRef;
}

/** A routing cell (D18). */
export interface RoutingCell {
  readonly harness: string;
  readonly model: string;
  readonly effort: Effort;
  readonly priority: number;
}

export interface RoutingRow {
  readonly kind: 'text' | 'media';
  readonly cells: readonly RoutingCell[];
}

export type RoutingTable = Readonly<Record<string, RoutingRow>>;

/** One build's view: the declarations from the index, the adapters it carries, the table filtered by `builds`. */
export interface Registry {
  readonly build: Build;
  readonly harnesses: readonly HarnessDeclaration[];
  readonly providers: readonly ProviderDeclaration[];
  readonly adapters: Readonly<Record<string, HarnessFactory>>;
  /** The media adapters this build carries, by provider id: each agent makes its own, once (D17). */
  readonly media?: Readonly<Record<string, () => MediaAdapter>>;
  /** The table module, unfiltered: a category's kind is read here (D18). */
  readonly table: RoutingTable;
  /** The table filtered by the declarations' `builds`. */
  readonly routes: RoutingTable;
}
