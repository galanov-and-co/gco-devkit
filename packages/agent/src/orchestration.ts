// What a handler of ours gets beside its arguments, and the run-side calls behind `sessionTools` and `taskTools`
// (RFC §11). The presets reach the run only through the context's symbol, never through an import of the run.

/** The second argument of every tool handler. */
export interface ToolContext {
  /** Aborted once the run begins to stop (RFC §14). */
  readonly signal: AbortSignal;
  /** The session whose turn called the tool. */
  readonly sessionId: string;
}

/** The key the core puts its `Orchestration` under in a handler's context. Not exported by the package entry. */
export const ORCHESTRATION = Symbol('orchestration');

/**
 * The run's side of the session and task tools: each takes the calling session, the checked arguments and the call's
 * id, which a fresh child's attempts are logged against (D29 S12).
 */
export interface Orchestration {
  sessionCreate(from: string, args: unknown, callId: string): unknown;
  sessionMessage(from: string, args: unknown): unknown;
  sessionList(from: string, args: unknown): unknown;
  sessionRead(from: string, args: unknown): unknown;
  taskCreate(from: string, args: unknown): unknown;
  taskUpdate(from: string, args: unknown): unknown;
  taskRead(from: string, args: unknown): unknown;
  taskList(from: string, args: unknown): unknown;
  taskLog(from: string, args: unknown): unknown;
  /** Submits an image job for the calling session and answers its id at once (P1). */
  imageCreate(from: string, args: unknown, callId: string): unknown;
  /** The run's jobs, each with its kind and status, from the table. */
  jobList(from: string, args: unknown): unknown;
  /** The jobs named, from the table. */
  jobRead(from: string, args: unknown): unknown;
  /** Waits until every job named is final, the timeout passes or the run stops; then answers as `jobRead`. */
  jobWait(from: string, args: unknown): unknown;
  /** One cancel request per job named. */
  jobCancel(from: string, args: unknown): unknown;
}

export type CoreContext = ToolContext & {
  readonly [ORCHESTRATION]: Orchestration;
  /** The id of the call this context belongs to. */
  readonly callId: string;
};

/** The id of the call behind a handler's context. */
export const callIdOf = (context: ToolContext): string =>
  (context as Partial<CoreContext>).callId ?? '';

/** The run behind a handler's context. */
export function orchestration(context: ToolContext): Orchestration {
  const found = (context as Partial<CoreContext>)[ORCHESTRATION];
  if (found === undefined) throw new Error('this tool runs only inside a run');
  return found;
}

/** A refusal of a tool call's arguments, as the model reads it. */
export const refused = (message: string): Error => new Error(`invalid: ${message}`);
