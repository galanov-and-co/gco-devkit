/**
 * The fal client, behind the `Provider` seam (contract.md §8).
 *
 * Three things about this module are load-bearing and are stated here because
 * they are invisible at the call site:
 *
 * 1. **Every request is a queue request.** `invocation` is deliberately not a
 *    descriptor field: fal offers synchronous and queue calls on every model,
 *    so the shape is the tool's choice. fal's automatic retry applies to queue
 *    calls only — "Direct calls via run() and stream() (without the queue) are
 *    never retried" — and contract §9's stacking rule depends on it.
 * 2. **Invocation goes through a raw `fetch` wrapper, not `@fal-ai/client`.**
 *    The official client's result handler returns `{ data, requestId }` and
 *    discards the response headers, and `x-fal-billable-units` is a header
 *    (contract §6). The client is used for `storage.upload` alone.
 * 3. **Nothing here opens a listening socket.** fal fetches references from its
 *    own infrastructure, so a server on this machine is unreachable; references
 *    reach fal by CDN upload. A source-level test asserts it.
 *
 * The `FAL_KEY` value is never logged, printed, or placed in an error message.
 */

import { shown } from './internal.js';
import type {
  Attempt,
  AttemptOutcome,
  CallBudget,
  EndpointDescriptor,
  Provider,
  ProviderRequest,
  ProviderResult,
} from './types.js';

/** The queue subdomain every request goes to. */
export const QUEUE_BASE_URL = 'https://queue.fal.run';

/**
 * Suppresses fal's fallback rerouting for this request (contract §9). Rerouting
 * is *prevented* rather than detected: no queue response — submit, status or
 * result — names the serving model, so a reroute would silently invalidate the
 * arm comparison the tool exists to make.
 */
export const DISABLE_FALLBACK_HEADER = 'x-app-fal-disable-fallback';

/** The billed quantity, in UNITS rather than currency (contract §6). */
export const BILLABLE_UNITS_HEADER = 'x-fal-billable-units';

/** fal's per-request identifier, echoed on every response. */
export const REQUEST_ID_HEADER = 'x-fal-request-id';

/** The vendor's output-format enum parameter, pinned from the descriptor. */
export const OUTPUT_FORMAT_PARAM = 'output_format';

/** The pinned output count. A multi-output response is an `error` regardless. */
export const PINNED_OUTPUT_COUNT = 1;

/**
 * Total attempt counts per outcome class (contract §1's Defaults table). These
 * are totals, not retry counts — the difference is 50% of the spend on a
 * refusing cell.
 *
 * **A ceiling counts every attempt of that class within one cell, not
 * consecutive ones** (contract §1). A cell terminates as soon as *any* class
 * reaches its ceiling, so a sequence alternating 500 and 429 is bounded by the
 * first ceiling it exhausts rather than by neither. The maximum attempts for
 * one cell is a *derived consequence* of this table and is deliberately not
 * declared as a separate belt: contract §1 states it as 4 + 3 + 4 = 11, which
 * is a safe over-estimate — the reachable maximum is 9, since a cell that has
 * taken 3 errors, 2 refusals and 3 rate limits terminates on its ninth attempt
 * whatever class that attempt lands in.
 */
export const ATTEMPT_CEILINGS = {
  error: 4,
  refused: 3,
  'rate-limited': 4,
} as const satisfies Record<Exclude<AttemptOutcome, 'ok'>, number>;

/**
 * Total attempts at each post-submit exchange step — every status poll, the
 * result fetch, and the output download.
 *
 * Once fal accepts a submit it has billed the generation, so a failure while
 * polling status or fetching the result is a failure to *collect* an image that
 * already exists and has already been paid for. Re-entering the submit ladder
 * there pays a second time for the same cell — twice over, since the first
 * generation is then orphaned. So post-submit transport and availability
 * failures retry on this bounded ladder, spend **no** budget unit (contract §8
 * spends per *generation request*, and none is issued), and on exhaustion
 * classify the attempt `error` and **terminate the cell** rather than
 * re-submitting (contract §9). A machine-readable policy refusal from the
 * result endpoint is the generation's real outcome and terminates immediately;
 * retrying the same result fetch cannot change it.
 *
 * This is the tool's own number; fal publishes none.
 */
export const TERMINAL_FETCH_ATTEMPTS = 3;

export const BACKOFF_BASE_MS = 500;
export const BACKOFF_CAP_MS = 30_000;

/**
 * fal documents no poll interval. 500 ms is the `DEFAULT_POLL_INTERVAL` of
 * `@fal-ai/client` 1.10.1 — the vendor's own client's choice, so it is the one
 * value with a defensible provenance.
 */
export const DEFAULT_POLL_INTERVAL_MS = 500;

/**
 * The tool's own ceiling on one attempt's queue exchange; fal publishes none.
 * `X-Fal-Request-Timeout` is a *time-to-start* deadline and stops once a runner
 * begins, so it cannot bound a stalled generation.
 */
export const DEFAULT_QUEUE_TIMEOUT_MS = 600_000;

/** Queue lifecycle states. `COMPLETED` is the only terminal one. */
export const TERMINAL_QUEUE_STATUS = 'COMPLETED';

/** 500 ms base, doubling, capped at 30 s (contract §1). */
export function backoffDelayMs(retryIndex: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** retryIndex, BACKOFF_CAP_MS);
}

export interface FalProviderOptions {
  /** The `FAL_KEY` value. Never logged, never placed in an error message. */
  credentials: string;
  /** Injected for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof globalThis.fetch;
  /** Injected for tests, so a ladder test does not wait out real backoff. */
  sleep?: (ms: number) => Promise<void>;
  /** Injected for tests; defaults to `Date.now`. */
  now?: () => number;
  pollIntervalMs?: number;
  queueTimeoutMs?: number;
  /** Injected for tests; defaults to `@fal-ai/client`'s `storage.upload`. */
  uploader?: (bytes: Uint8Array, filename: string) => Promise<string>;
}

/**
 * Builds the wire payload. `output_format` and the pinned output count are
 * added *here* and never appear in `ProviderRequest.params` (contract §2), so
 * they stay outside `requestKey`; `params` is not mutated.
 */
export function buildWirePayload(req: ProviderRequest): Record<string, unknown> {
  const { descriptor } = req;
  const payload: Record<string, unknown> = {
    ...req.params,
    prompt: req.prompt,
    [OUTPUT_FORMAT_PARAM]: descriptor.outputFormat,
  };

  // Contract §8: the reference param is a descriptor field, not a constant
  // here — a uniform value is still an exception waiting to become a hardcoded
  // switch, and a sixth candidate naming it differently is then a table row.
  if (req.referenceUrls.length > 0) {
    payload[descriptor.referenceParam] = [...req.referenceUrls];
  }

  // `null` on `fal-ai/flux-2-max/edit`, which exposes no such parameter: the
  // request omits it and relies on the multi-output assertion alone.
  if (descriptor.outputCountParam !== null) {
    payload[descriptor.outputCountParam] = PINNED_OUTPUT_COUNT;
  }

  // A `supportsSeed: false` descriptor sends no seed param at all — an
  // unrecognised parameter is an invalid request on several endpoints.
  if (descriptor.supportsSeed && req.seed !== null) {
    payload['seed'] = req.seed;
  }

  return payload;
}

/**
 * Four-way classification of a failing HTTP response (contract §9).
 *
 * `refused` keys on fal's documented `content_policy_violation` error type. The
 * *textual* fallback below is a **guess**: fal's own Model Errors page warns
 * that "Some APIs are still being migrated to this error structure", so an
 * unmigrated endpoint may return a policy refusal without the typed shape. It
 * is deliberately narrow — a false `refused` costs two extra attempts and a
 * mislabelled row, never a wrong image.
 */
export function classifyHttpFailure(input: { status: number; body: unknown }): AttemptOutcome {
  if (input.status === 429) {
    return 'rate-limited';
  }
  return isContentPolicyRefusal(input.body) ? 'refused' : 'error';
}

const REFUSAL_TYPE = 'content_policy_violation';
/** GUESSED: the prose an unmigrated endpoint returns instead of the typed body. */
const REFUSAL_PROSE = /content polic|flagged by a content|safety (system|checker)|nsfw/i;

function isContentPolicyRefusal(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) {
    return false;
  }
  const record = body as Record<string, unknown>;
  if (record['error_type'] === REFUSAL_TYPE) {
    return true;
  }
  const detail = record['detail'];
  if (Array.isArray(detail)) {
    for (const entry of detail) {
      if (typeof entry !== 'object' || entry === null) {
        continue;
      }
      const item = entry as Record<string, unknown>;
      if (item['type'] === REFUSAL_TYPE) {
        return true;
      }
      if (typeof item['msg'] === 'string' && REFUSAL_PROSE.test(item['msg'])) {
        return true;
      }
    }
  }
  const error = record['error'];
  return typeof error === 'string' && REFUSAL_PROSE.test(error);
}

/**
 * Contract §9: a key whose refusal ceiling was reached records
 * `refusalExhausted: true`, and later runs skip it unless `--retry-refused` is
 * passed.
 *
 * Amended contract §8 states the rule in full: the flag is set "only when the
 * attempts array holds the full refusal count of refusals with
 * `accepted: false` — a total for the cell, not a consecutive run, matching
 * §1's ladder rule". Both halves are load-bearing:
 *
 * - **A total, not a consecutive run.** A mixed
 *   refused/error/refused/error/refused sequence has reached the ceiling. §8's
 *   earlier "consecutive" wording is gone, so nothing here is in conflict any
 *   more; §1's ladder rule and §9's "ceiling was reached" agree with it.
 * - **Only unaccepted refusals count in this provider-level helper.** §9
 *   forbids re-submitting once fal has accepted a submit with a 2xx, so a
 *   refusal arriving in a terminal status body or from the result endpoint is
 *   recorded once and cannot be re-attempted. The mixed sequence
 *   `[submit-refused, submit-refused, accepted-refused]` is therefore **not
 *   in-run exhausted**; three submit-time refusals are. The runner separately
 *   counts all three refused manifest rows toward §8's cumulative cross-run
 *   marker and later skips the key when no cached object remains.
 *
 * The budget guard is preserved and is the reason this counts rather than
 * merely tests the length: `submit` returning early on an exhausted budget
 * yields fewer than the ceiling's worth of refusals, so the flag stays false
 * and the next run does not skip a key that was never really tried.
 *
 * It is derived rather than carried: `ProviderResult` is fixed by contract §8
 * at `{ attempts }`, and the manifest field (contract §6) is written by the
 * runner in Phase 3.
 */
export function isRefusalExhausted(result: ProviderResult): boolean {
  const unaccepted = result.attempts.filter(
    (attempt) => attempt.outcome === 'refused' && !attempt.accepted,
  );
  return unaccepted.length >= ATTEMPT_CEILINGS.refused;
}

/** Every attempt of one class within the cell — a total, never a trailing run. */
function countOutcome(attempts: readonly Attempt[], outcome: AttemptOutcome): number {
  return attempts.filter((attempt) => attempt.outcome === outcome).length;
}

function readBillableUnits(response: Response): number | null {
  const raw = response.headers.get(BILLABLE_UNITS_HEADER);
  if (raw === null || raw.trim() === '') {
    return null;
  }
  const parsed = Number(raw);
  // An unparseable header is an absent one, never a zero: `null` is a supported
  // state and a zero would read as a free call (contract §6).
  return Number.isFinite(parsed) ? parsed : null;
}

/** The single output the request was pinned to, or a count that is not one. */
function extractOutputs(body: unknown, descriptor: EndpointDescriptor): unknown[] {
  if (typeof body !== 'object' || body === null) {
    return [];
  }
  const record = body as Record<string, unknown>;
  const keys = descriptor.modality === 'video' ? ['videos', 'video'] : ['images', 'image'];
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) {
      return value;
    }
    if (typeof value === 'object' && value !== null) {
      return [value];
    }
  }
  return [];
}

function outputUrl(output: unknown): string | null {
  if (typeof output !== 'object' || output === null) {
    return null;
  }
  const url = (output as Record<string, unknown>)['url'];
  return typeof url === 'string' ? url : null;
}

interface ExchangeState {
  billableUnits: number | null;
  /**
   * Contract §8's `Attempt.accepted`: did fal accept this request into the
   * queue — did submit return 2xx? It is tracked on the exchange rather
   * than derived from the failure at the end, because that is where the fact
   * actually is: it flips exactly once, when the submit response comes back
   * `ok`, and every step after that runs with it already true. Deriving it
   * afterwards would have to guess for a throw that is not an `AttemptFailure`,
   * and a wrong guess either double-counts a billed refusal against the ceiling
   * or reports a paid attempt as free (contract §6).
   */
  accepted: boolean;
}

/** Records the last non-null `x-fal-billable-units` across the whole exchange. */
function noteUnits(state: ExchangeState, response: Response): void {
  const units = readBillableUnits(response);
  if (units !== null) {
    state.billableUnits = units;
  }
}

interface FailureTraits {
  /**
   * Whether re-issuing the *same* request could plausibly succeed. Transport
   * and HTTP failures are; a response whose shape is wrong is not — re-fetching
   * a body that carried two images returns the same two images. Consulted only
   * by the post-submit collection ladder.
   */
  retryable?: boolean;
  /**
   * Whether this failure is the **generation's own outcome** rather than a
   * failure to collect one — which is to say, whether re-submitting is allowed
   * at all. True **only** for a failure of the submit request itself: nothing
   * was accepted and nothing was billed, so contract §9's refusal and transport
   * ladders own it and re-submit under their ceilings.
   *
   * False for everything after an accepted submit — a status poll, the result
   * fetch, the output download, and a failure the queue reports inside a
   * terminal status body alike. Contract §9 admits no exception there: the
   * generation is potentially paid for the moment submit returns 2xx, so the
   * attempt is recorded with its classified outcome and the cell terminates.
   */
  fromGeneration?: boolean;
}

/** The failure shapes an attempt can end in, before it becomes an `Attempt`. */
class AttemptFailure extends Error {
  readonly outcome: AttemptOutcome;
  readonly retryable: boolean;
  readonly fromGeneration: boolean;

  constructor(outcome: AttemptOutcome, message: string, traits: FailureTraits = {}) {
    super(message);
    this.name = 'AttemptFailure';
    this.outcome = outcome;
    this.retryable = traits.retryable ?? true;
    this.fromGeneration = traits.fromGeneration ?? false;
  }
}

class RequestTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequestTimeoutError';
  }
}

async function readBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function describeFailure(status: number, body: unknown): string {
  if (typeof body === 'object' && body !== null) {
    const detail = (body as Record<string, unknown>)['detail'];
    if (Array.isArray(detail) && detail.length > 0) {
      const first = detail[0] as Record<string, unknown>;
      return `HTTP ${status} ${shown(first['type'] ?? 'unknown')}: ${shown(first['msg'] ?? '')}`;
    }
    const error = (body as Record<string, unknown>)['error'];
    if (typeof error === 'string') {
      return `HTTP ${status}: ${error}`;
    }
  }
  return `HTTP ${status}`;
}

/**
 * Whether a terminal queue body reports a failure of the generation itself.
 *
 * Both fields are treated as present only when they are a **non-empty string**.
 * An explicit `error_type: null` — a field the queue emitted and left empty —
 * is a field that reports nothing, and a mere presence test fires on it and
 * ends a cell whose image is waiting at the result URL.
 */
function reportsFailure(body: Record<string, unknown>): boolean {
  return isReportedValue(body['error']) || isReportedValue(body['error_type']);
}

function isReportedValue(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * The queue URLs for one endpoint id, used only when a response omits them.
 *
 * A `requestId` of `''` — a 2xx submit carrying neither a body `request_id` nor
 * an `x-fal-request-id` header — yields `…/requests//status`, a URL that cannot
 * resolve. That is deliberate and **not** silent: the poll fails, the bounded
 * collection ladder exhausts, and the attempt is recorded `error` with
 * `accepted: true`, so the generation stays visible as billed and is never
 * re-submitted.
 */
export function deriveQueueUrls(
  endpointId: string,
  requestId: string,
): {
  status: string;
  result: string;
} {
  // fal's own client addresses status and result by `<owner>/<alias>` — the
  // endpoint's trailing path segments (`/edit`) are part of the submit URL only.
  const [owner, alias] = endpointId.split('/');
  const base = `${QUEUE_BASE_URL}/${owner ?? ''}/${alias ?? ''}/requests/${requestId}`;
  return { status: `${base}/status`, result: base };
}

export function createFalProvider(options: FalProviderOptions): Provider {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const sleep =
    options.sleep ??
    ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? ((): number => Date.now());
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const queueTimeoutMs = options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS;

  async function beforeDeadline<T>(input: {
    operation: (signal: AbortSignal) => Promise<T>;
    controller: AbortController;
    deadline: number;
    label: string;
  }): Promise<T> {
    const remaining = Math.max(0, input.deadline - now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutError = new RequestTimeoutError(
      `${input.label} did not settle within the ${String(queueTimeoutMs)} ms queue timeout`,
    );
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        input.controller.abort();
        reject(timeoutError);
      }, remaining);
    });
    const pending = input.operation(input.controller.signal).catch((cause: unknown) => {
      // A real fetch reacts to abort by rejecting its own promise. Convert that
      // race to the same timeout classification as a fetch implementation that
      // ignores AbortSignal and loses the Promise.race instead.
      if (input.controller.signal.aborted) throw timeoutError;
      throw cause;
    });

    try {
      return await Promise.race([pending, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  const queueHeaders = (): Record<string, string> => ({
    Authorization: `Key ${options.credentials}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    [DISABLE_FALLBACK_HEADER]: '1',
  });

  /**
   * One HTTP exchange step. `phase` decides who owns a failure of it: the
   * `generation` phase is the submit alone, and everything after it is
   * `collection` — which may never re-submit (contract §9).
   */
  async function call(input: {
    url: string;
    method: 'GET' | 'POST';
    state: ExchangeState;
    phase: 'generation' | 'collection';
    body?: unknown;
    deadline: number;
  }): Promise<{ response: Response; body: unknown }> {
    const fromGeneration = input.phase === 'generation';
    const controller = new AbortController();
    let response: Response;
    try {
      response = await beforeDeadline({
        controller,
        deadline: input.deadline,
        label: `${input.method} ${input.url}`,
        operation: (signal) => doFetch(input.url, {
          method: input.method,
          headers: queueHeaders(),
          signal,
          ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
        }),
      });
    } catch (cause) {
      if (cause instanceof RequestTimeoutError) {
        // A submit that never answers is ambiguous: fal may have accepted it
        // before the connection stalled. Terminating the cell is the only
        // choice that cannot double-spend; immediate transport failures still
        // use the ordinary submit retry ladder below.
        throw new AttemptFailure('error', cause.message, {
          retryable: false,
          fromGeneration: false,
        });
      }
      // A transport failure never reached fal, so it is an `error` and never a
      // refusal. The message carries no headers, so it cannot carry the key.
      throw new AttemptFailure('error', `transport failure: ${errorMessage(cause)}`, {
        fromGeneration,
      });
    }
    // The authoritative acceptance event is the submit's 2xx response. It is
    // deliberately recorded before reading the body: a 2xx body that stalls or
    // omits request_id is still an accepted, potentially billable generation
    // and must never re-enter the submit ladder.
    if (fromGeneration && response.ok) input.state.accepted = true;
    noteUnits(input.state, response);
    let body: unknown;
    try {
      body = await beforeDeadline({
        controller,
        deadline: input.deadline,
        label: `response body for ${input.method} ${input.url}`,
        operation: async () => await readBody(response),
      });
    } catch (cause) {
      if (cause instanceof RequestTimeoutError) {
        throw new AttemptFailure('error', cause.message, {
          retryable: false,
          fromGeneration: false,
        });
      }
      throw cause;
    }
    if (!response.ok) {
      throw new AttemptFailure(
        classifyHttpFailure({ status: response.status, body }),
        describeFailure(response.status, body),
        { fromGeneration },
      );
    }
    return { response, body };
  }

  interface CollectionOptions {
    /** Preserve a policy refusal as the accepted generation's terminal outcome. */
    stopOnRefusal?: boolean;
  }

  /**
   * The bounded, budget-free ladder both post-submit phases share (contract §9).
   * Nothing reached from here may re-submit: the generation is already billed.
   *
   * - Only the submit carries the generation's own outcome, and the submit
   *   never runs through this ladder; the `fromGeneration` guard below is a
   *   belt against a future caller wiring one in, not a live path.
   * - A failure re-issuing the same request cannot fix — a multi-output body, a
   *   result carrying no output URL — skips the ladder, and still terminates
   *   the cell rather than paying for a second generation.
   * - A result-endpoint policy refusal is the accepted generation's real
   *   outcome, so that caller sets `stopOnRefusal` and it terminates without a
   *   redundant result retry. Everything else is retried against the same URL;
   *   on exhaustion the attempt is classified `error` and the cell terminates.
   */
  async function collect<T>(
    operation: () => Promise<T>,
    options: CollectionOptions = {},
  ): Promise<T> {
    let last: AttemptFailure | null = null;
    for (let attempt = 0; attempt < TERMINAL_FETCH_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        await sleep(backoffDelayMs(attempt - 1));
      }
      try {
        return await operation();
      } catch (cause) {
        if (
          !(cause instanceof AttemptFailure) ||
          cause.fromGeneration ||
          !cause.retryable ||
          (options.stopOnRefusal === true && cause.outcome === 'refused')
        ) {
          throw cause;
        }
        last = cause;
      }
    }
    throw new AttemptFailure(
      // Contract §9 names the class: an exhausted collection ladder is an
      // `error`, whatever the individual responses were classified as.
      'error',
      `collection failed after ${String(TERMINAL_FETCH_ATTEMPTS)} attempts: ${last?.message ?? 'unknown'}`,
    );
  }

  async function runExchange(req: ProviderRequest, state: ExchangeState): Promise<Uint8Array> {
    const deadline = now() + queueTimeoutMs;
    const submit = await call({
      url: `${QUEUE_BASE_URL}/${req.descriptor.id}`,
      method: 'POST',
      body: buildWirePayload(req),
      state,
      phase: 'generation',
      deadline,
    });
    // The queue took it: `call` only returns on a 2xx, and a 2xx submit is fal
    // accepting the request into the queue. From here on the generation is
    // billed, so every attempt this exchange ends in — an `ok`, a refusal
    // reported in a terminal status body or by the result endpoint, an
    // exhausted collection ladder — is `accepted: true` (contract §8, §9's
    // "the submit was accepted and billed").
    //
    // **The flip is the 2xx, deliberately, and not the presence of a
    // `request_id`.** A 2xx carrying no id in either the body or headers is
    // still accepted and potentially billable, so it must not be submitted
    // again.
    //
    // It is also the safe direction on **both** consequences, which is why it
    // is not merely a defensible reading:
    //
    // - *On the ceiling.* `true` keeps the attempt out of
    //   `isRefusalExhausted`, so the worst case is one extra re-attempt on the
    //   next run. `false` would let it count, risking exactly the permanent-skip
    //   defect the amendment exists to close.
    // - *On the money.* `true` records the row as billed with an unknown cost
    //   (contract §6). `false` would report a possibly-billed generation as
    //   free — the failure §6 names, in the number a maintainer decides the
    //   next experiment on.
    //
    // Over-reporting uncertainty is the correct bias in both directions here.
    // A test pins this; do not "simplify" it to a `request_id` check.
    state.accepted = true;

    const submitBody = (submit.body ?? {}) as Record<string, unknown>;
    const requestId =
      typeof submitBody['request_id'] === 'string'
        ? submitBody['request_id']
        : (submit.response.headers.get(REQUEST_ID_HEADER) ?? '');
    const derived = deriveQueueUrls(req.descriptor.id, requestId);
    const statusUrl =
      typeof submitBody['status_url'] === 'string' ? submitBody['status_url'] : derived.status;
    let resultUrl =
      typeof submitBody['response_url'] === 'string' ? submitBody['response_url'] : derived.result;

    for (;;) {
      // Each poll gets its own bounded, budget-free ladder: a 429 or a 500 on a
      // status poll must never re-enter the submit loop (contract §9).
      const status = await collect(() =>
        call({ url: statusUrl, method: 'GET', state, phase: 'collection', deadline }),
      );
      const statusBody = (status.body ?? {}) as Record<string, unknown>;
      if (statusBody['status'] === TERMINAL_QUEUE_STATUS) {
        // A terminal status may still carry a failure: the queue reports it in
        // the body rather than in the HTTP status of the poll. Only a
        // **terminal** body is read for one — a non-terminal poll body's
        // `error` field is not the generation's outcome, and ending the cell on
        // it would abandon a generation that goes on to succeed.
        //
        // The attempt is classified so the manifest keeps the real outcome
        // (`refused` stays `refused`), and then the cell **terminates**:
        // contract §9 admits no exception — once a submit returns 2xx, nothing
        // in the status or result phase may
        // re-submit. A policy refusal at *submit* time is untouched by this; it
        // arrives as an HTTP 422, where nothing was accepted or paid for and
        // §9's refusal ladder still runs.
        if (reportsFailure(statusBody)) {
          throw new AttemptFailure(
            classifyHttpFailure({ status: 200, body: statusBody }),
            describeFailure(200, statusBody),
          );
        }
        if (typeof statusBody['response_url'] === 'string') {
          resultUrl = statusBody['response_url'];
        }
        break;
      }
      if (now() >= deadline) {
        // The submit was accepted, so this is a collection failure: the cell
        // terminates rather than paying for a second generation.
        throw new AttemptFailure(
          'error',
          `queue did not reach ${TERMINAL_QUEUE_STATUS} within ${String(queueTimeoutMs)} ms`,
        );
      }
      await sleep(pollIntervalMs);
    }

    return collect(() => readOutputOnce(resultUrl, req, state, deadline), { stopOnRefusal: true });
  }

  async function readOutputOnce(
    resultUrl: string,
    req: ProviderRequest,
    state: ExchangeState,
    deadline: number,
  ): Promise<Uint8Array> {
    const result = await call({
      url: resultUrl,
      method: 'GET',
      state,
      phase: 'collection',
      deadline,
    });
    const outputs = extractOutputs(result.body, req.descriptor);
    if (outputs.length !== PINNED_OUTPUT_COUNT) {
      // Contract §8: a multi-output response is an `error` in every case — with
      // an `outputCountParam` and without one.
      throw new AttemptFailure(
        'error',
        `expected ${String(PINNED_OUTPUT_COUNT)} output, got ${String(outputs.length)} outputs`,
        { retryable: false },
      );
    }
    const url = outputUrl(outputs[0]);
    if (url === null) {
      throw new AttemptFailure('error', 'the result carried no output url', { retryable: false });
    }

    const controller = new AbortController();
    let download: Response;
    try {
      download = await beforeDeadline({
        controller,
        deadline,
        label: `GET ${url}`,
        operation: (signal) => doFetch(url, { method: 'GET', signal }),
      });
    } catch (cause) {
      if (cause instanceof RequestTimeoutError) {
        throw new AttemptFailure('error', cause.message, { retryable: false });
      }
      throw new AttemptFailure('error', `output download failed: ${errorMessage(cause)}`);
    }
    if (!download.ok) {
      throw new AttemptFailure('error', `output download failed: HTTP ${download.status}`);
    }
    try {
      const bytes = await beforeDeadline({
        controller,
        deadline,
        label: `response body for GET ${url}`,
        operation: async () => await download.arrayBuffer(),
      });
      return new Uint8Array(bytes);
    } catch (cause) {
      if (cause instanceof RequestTimeoutError) {
        throw new AttemptFailure('error', cause.message, { retryable: false });
      }
      throw cause;
    }
  }

  /**
   * One attempt, plus whether the cell must **terminate** on it. A cell
   * terminates on any failure that is not the generation's own outcome: the
   * submit was accepted and billed, so re-entering the submit ladder would pay
   * twice for one cell (contract §9). An unrecognised throw terminates for the
   * same reason — an unexplained failure is not a licence to spend again.
   */
  async function runAttempt(req: ProviderRequest): Promise<{
    attempt: Attempt;
    terminate: boolean;
  }> {
    const started = now();
    const state: ExchangeState = { billableUnits: null, accepted: false };
    try {
      const bytes = await runExchange(req, state);
      return {
        attempt: {
          outcome: 'ok',
          // Always true here — an `ok` is only reachable past an accepted
          // submit — and read from the state rather than written as a literal,
          // so the two paths cannot disagree about what `accepted` means.
          accepted: state.accepted,
          bytes,
          billableUnits: state.billableUnits,
          ms: now() - started,
          error: null,
        },
        terminate: false,
      };
    } catch (cause) {
      const failure = cause instanceof AttemptFailure ? cause : null;
      return {
        attempt: {
          outcome: failure?.outcome ?? 'error',
          // False for a submit-time 422, 429, 500 or transport failure —
          // nothing was queued and nothing was billed. True for every failure
          // past the submit, including a refusal reported inside a terminal
          // status body or by the result endpoint, which §8 keeps out of the
          // in-run refusal ceiling.
          accepted: state.accepted,
          bytes: null,
          billableUnits: state.billableUnits,
          ms: now() - started,
          error: errorMessage(cause),
        },
        terminate: !(failure?.fromGeneration ?? false),
      };
    }
  }

  return {
    /**
     * Reference delivery. Takes **no** budget: the ceiling counts generation
     * requests, and nine uploads per subject would otherwise exhaust it before
     * a single image (contract §8).
     */
    upload: async (bytes: Uint8Array, filename: string): Promise<string> => {
      if (options.uploader !== undefined) {
        return options.uploader(bytes, filename);
      }
      const { createFalClient } = await import('@fal-ai/client');
      const client = createFalClient({ credentials: options.credentials });
      // `Uint8Array<ArrayBufferLike>` is not a `BlobPart`; the copy narrows the
      // backing buffer to a plain `ArrayBuffer`, which is.
      const part = new Uint8Array(bytes);
      return client.storage.upload(new File([part.buffer], filename));
    },

    submit: async (req: ProviderRequest, budget: CallBudget): Promise<ProviderResult> => {
      const attempts: Attempt[] = [];
      for (;;) {
        // Contract §8: `take()` runs before *every* generation request, retries
        // included. When it refuses the first one, `submit` makes no call and
        // returns `{ attempts: [] }`.
        if (!budget.take()) {
          break;
        }
        if (attempts.length > 0) {
          await sleep(backoffDelayMs(attempts.length - 1));
        }
        const { attempt, terminate } = await runAttempt(req);
        attempts.push(attempt);
        if (attempt.outcome === 'ok') {
          break;
        }
        // Contract §9: a failure to *collect* an already-billed generation ends
        // the cell here. Nothing past an accepted submit may re-submit.
        if (terminate) {
          break;
        }
        // Contract §1: the ceiling counts every attempt of that class within
        // the cell, and the cell ends as soon as *any* class reaches its own.
        // That is what bounds a ladder alternating classes — under a
        // consecutive reading it would reach no ceiling at all.
        if (countOutcome(attempts, attempt.outcome) >= ATTEMPT_CEILINGS[attempt.outcome]) {
          break;
        }
      }
      return { attempts };
    },
  };
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
