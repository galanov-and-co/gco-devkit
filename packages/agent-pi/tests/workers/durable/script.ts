// What the scripted fal of fal-script.ts and the tests beside it share: the scenario's shape, its log and the
// answers a test compares with. It imports nothing, so a test in `workerd` loads it without the Node service.

export const SCRIPT_HOST = 'https://fal-script.test';

/** One scenario's answers. */
export interface Scenario {
  /** How long after its submit a job's status reads COMPLETED. Default 0. */
  readonly readyMs?: number;
  /** The second chat reply is held this long before it is sent. Default 0. */
  readonly chatHoldMs?: number;
  /** The download sends its first bytes, then nothing more. */
  readonly downloadStalls?: boolean;
  /** The steps whose request the service fails at the connection, by throwing. */
  readonly failAt?: readonly Step[];
}

export type Step =
  | 'initiate'
  | 'upload'
  | 'sign'
  | 'submit'
  | 'status'
  | 'result'
  | 'pricing'
  | 'download'
  | 'chat'
  | 'other';

/** A request as it left `workerd`. */
export interface Logged {
  readonly at: number;
  readonly step: Step;
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  /** The byte length of a body that is not text: the upload's. */
  readonly bytes?: number;
}

export interface ScenarioLog {
  readonly requests: readonly Logged[];
  readonly marks: Readonly<Record<string, number>>;
  readonly reports: readonly (Record<string, unknown> & { readonly at: number })[];
}

/** A PNG's signature and some bytes: what the download serves. */
export const OUTPUT_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4];
export const UNIT_PRICE = 0.04;

/** The text the run's `write` puts in its note, which its `read` brings back after the wait. */
export const NOTE = 'HERON-SLATE';

/** The stall case's name, by which vitest.workers.config.ts knows the one unhandled rejection it lets pass. */
export const STALL_CASE = 'ends transient when no byte came for mediaFailMs after its first bytes';
