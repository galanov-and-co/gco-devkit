import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FIXTURE_NAMES,
  fixtureOutputUrl,
  loadFixture,
  loadProvenance,
  type FixtureName,
} from '../src/__fixtures__/index.js';
import {
  ATTEMPT_CEILINGS,
  BACKOFF_BASE_MS,
  BACKOFF_CAP_MS,
  BILLABLE_UNITS_HEADER,
  DISABLE_FALLBACK_HEADER,
  OUTPUT_FORMAT_PARAM,
  QUEUE_BASE_URL,
  TERMINAL_FETCH_ATTEMPTS,
  backoffDelayMs,
  buildWirePayload,
  createFalProvider,
  deriveQueueUrls,
  isRefusalExhausted,
} from '../src/fal.js';
import type { CallBudget, EndpointDescriptor, ProviderRequest } from '../src/types.js';

/**
 * A synthetic credential. The real `FAL_KEY` is never read, printed or echoed
 * anywhere in this package's tests (contract §12).
 */
const SYNTHETIC_KEY = 'test-key-not-a-real-credential';

/** Read from the fixture, so replacing it with a real capture needs no test edit. */
const IMAGE_URL = fixtureOutputUrl();
const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/**
 * The reference param is a **descriptor field** (contract §8), not a constant
 * in `fal.ts`. The value is written out here so a descriptor that stopped
 * reaching the payload would fail rather than agree with itself.
 */
const REFERENCE_PARAM = 'image_urls';

/** The fake reads JSON request bodies; `createFalProvider` sends them as strings. */
function textBody(body: BodyInit | null): string {
  if (typeof body !== 'string') throw new Error('fake fetch: expected a string request body');
  return body;
}

function descriptor(overrides: Partial<EndpointDescriptor> = {}): EndpointDescriptor {
  return {
    id: 'openai/gpt-image-2/edit',
    referenceCap: 16,
    referenceParam: REFERENCE_PARAM,
    outputCountParam: 'num_images',
    truncation: 'reject',
    supportsSeed: false,
    modality: 'image',
    outputExt: 'png',
    outputFormat: 'png',
    price: () => null,
    source: 'test',
    sourceUrl: 'https://fal.ai/models/openai/gpt-image-2/edit',
    verifiedOn: '2026-08-16',
    ...overrides,
  };
}

function request(overrides: Partial<ProviderRequest> = {}): ProviderRequest {
  return {
    descriptor: descriptor(),
    prompt: 'a portrait in the style of the plates',
    referenceUrls: ['https://v3b.fal.media/files/b/aaa/one.png'],
    params: { quality: 'high' },
    seed: null,
    ...overrides,
  };
}

/** A `CallBudget` that records every `take()`. */
function budgetOf(limit: number): CallBudget & { taken: number } {
  const state = {
    taken: 0,
    remaining: () => limit - state.taken,
    take: () => {
      if (state.taken >= limit) {
        return false;
      }
      state.taken += 1;
      return true;
    },
  };
  return state;
}

type AttemptScript =
  | 'ok'
  | 'multi-output'
  | 'refused'
  | 'rate-limited'
  | 'error'
  | 'network'
  | 'queued-then-ok';

interface FakeQueue {
  fetchImpl: typeof globalThis.fetch;
  calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[];
  /** Per-attempt billable-units headers, keyed by the response they ride on. */
  billableUnits: { submit?: string; status?: string; result?: string };
  /** Merged into the result body — used to prove the header beats a body field. */
  resultBodyExtra: Record<string, unknown>;
  /** Fails this many status polls, counting down. Post-**submit** failures. */
  failStatusPolls: number;
  /** The HTTP status a failing status poll returns. */
  statusPollFailureStatus: number;
  /** Fails this many result fetches, counting down. Post-terminal failures. */
  failResultFetches: number;
  /** The HTTP status a failing result fetch returns. */
  resultFetchFailureStatus: number;
  /** Overrides the failing result body for phase-specific live response shapes. */
  resultFetchFailureBody?: unknown;
  /** Fails this many output downloads, counting down. Post-terminal failures. */
  failDownloads: number;
  /**
   * Rewrites the accepted submit body before it is returned. Used to model a
   * 2xx submit that names no request — a body with no `request_id`, and no
   * `x-fal-request-id` header either.
   */
  submitBody: ((body: Record<string, unknown>) => Record<string, unknown>) | null;
}

/** Drops keys from a fixture body — the `submitBody` rewrite these tests need. */
function without(...keys: string[]) {
  return (body: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(body).filter(([key]) => !keys.includes(key)));
}

/**
 * A fake fal queue. `script[i]` decides what the i-th *generation attempt*
 * does; the last entry repeats, so a one-entry script models an endpoint that
 * behaves the same way forever — which is what every ceiling test needs.
 */
function fakeQueue(script: AttemptScript[]): FakeQueue {
  const queue: FakeQueue = {
    fetchImpl: undefined as never,
    calls: [],
    billableUnits: {},
    resultBodyExtra: {},
    failStatusPolls: 0,
    statusPollFailureStatus: 500,
    failResultFetches: 0,
    resultFetchFailureStatus: 500,
    failDownloads: 0,
    submitBody: null,
  };
  let attempt = -1;

  const json = (body: unknown, status: number, units?: string): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        'content-type': 'application/json',
        ...(units === undefined ? {} : { [BILLABLE_UNITS_HEADER]: units }),
      },
    });

  const current = (): AttemptScript =>
    script[Math.min(attempt, script.length - 1)]!;

  // Annotated with the real `fetch` type rather than a hand-written signature:
  // the parameters are then contextually typed, so the fake cannot drift from
  // what `createFalProvider` accepts.
  const respond = (
    input: Parameters<typeof globalThis.fetch>[0],
    init: Parameters<typeof globalThis.fetch>[1],
  ): Response => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    const body: unknown = init?.body === undefined ? undefined : JSON.parse(textBody(init.body));
    queue.calls.push({ url, method, headers, body });

    if (url === IMAGE_URL) {
      if (queue.failDownloads > 0) {
        queue.failDownloads -= 1;
        return new Response('gateway', { status: 503 });
      }
      return new Response(IMAGE_BYTES, { status: 200 });
    }

    if (method === 'POST') {
      attempt += 1;
      const behaviour = current();
      if (behaviour === 'network') {
        throw new TypeError('fetch failed');
      }
      if (behaviour === 'refused') {
        return json(loadFixture('error-refused'), 422, queue.billableUnits.submit);
      }
      if (behaviour === 'rate-limited') {
        return json(loadFixture('error-rate-limited'), 429, queue.billableUnits.submit);
      }
      if (behaviour === 'error') {
        return json(loadFixture('error-transport'), 500, queue.billableUnits.submit);
      }
      const accepted = loadFixture('queue-submit');
      return json(
        queue.submitBody === null ? accepted : queue.submitBody(accepted),
        200,
        queue.billableUnits.submit,
      );
    }

    // fal has no request called `''`. A derived URL built from a missing
    // request id addresses nothing, and the fake says so rather than serving a
    // status for a request that was never named.
    if (url.includes('/requests//')) {
      return new Response('not found', { status: 404 });
    }

    if (url.endsWith('/status')) {
      if (queue.failStatusPolls > 0) {
        queue.failStatusPolls -= 1;
        const body =
          queue.statusPollFailureStatus === 429
            ? loadFixture('error-rate-limited')
            : loadFixture('error-transport');
        return json(body, queue.statusPollFailureStatus, queue.billableUnits.status);
      }
      const first = queue.calls.filter((c) => c.url.endsWith('/status')).length === 1;
      if (current() === 'queued-then-ok' && first) {
        return json(loadFixture('queue-status-in-queue'), 200, queue.billableUnits.status);
      }
      return json(loadFixture('queue-status-completed'), 200, queue.billableUnits.status);
    }

    if (queue.failResultFetches > 0) {
      queue.failResultFetches -= 1;
      const body =
        queue.resultFetchFailureBody ??
        (queue.resultFetchFailureStatus === 429
          ? loadFixture('error-rate-limited')
          : loadFixture('error-transport'));
      return json(body, queue.resultFetchFailureStatus, queue.billableUnits.result);
    }
    const payload =
      current() === 'multi-output' ? loadFixture('result-multi-output') : loadFixture('result-ok');
    return json({ ...payload, ...queue.resultBodyExtra }, 200, queue.billableUnits.result);
  };
  // `respond` is synchronous; the executor turns its throw into a rejection, as an async fetch's would be.
  const fetchImpl: typeof globalThis.fetch = (input, init) =>
    new Promise((resolve) => {
      resolve(respond(input, init));
    });
  queue.fetchImpl = fetchImpl;

  return queue;
}

function provider(queue: FakeQueue, uploader?: (b: Uint8Array, f: string) => Promise<string>) {
  return createFalProvider({
    credentials: SYNTHETIC_KEY,
    fetchImpl: queue.fetchImpl,
    // Every ladder test would otherwise wait out 500 ms + 1 s + 2 s of real backoff.
    sleep: () => Promise.resolve(),
    pollIntervalMs: 0,
    ...(uploader === undefined ? {} : { uploader }),
  });
}

describe('the wire payload', () => {
  it('pins output_format from the descriptor and the output count from outputCountParam', () => {
    const req = request();
    const payload = buildWirePayload(req);

    expect(payload[OUTPUT_FORMAT_PARAM]).toBe('png');
    expect(payload['num_images']).toBe(1);
    expect(payload['prompt']).toBe(req.prompt);
    expect(payload[REFERENCE_PARAM]).toEqual(req.referenceUrls);
  });

  it('pins the vendor enum value, which differs from the extension for JPEG', () => {
    const payload = buildWirePayload(
      request({ descriptor: descriptor({ outputExt: 'jpg', outputFormat: 'jpeg' }) }),
    );
    expect(payload[OUTPUT_FORMAT_PARAM]).toBe('jpeg');
  });

  it('omits the output count where the endpoint exposes no such parameter', () => {
    const payload = buildWirePayload(
      request({ descriptor: descriptor({ id: 'fal-ai/flux-2-max/edit', outputCountParam: null }) }),
    );
    expect(payload['num_images']).toBeUndefined();
    expect(Object.keys(payload)).not.toContain('num_images');
  });

  it('leaves output_format and the output count out of ProviderRequest.params', () => {
    const req = request();
    const before = structuredClone(req.params);
    buildWirePayload(req);

    // Contract §2: both are added by `fal.ts` alone, so neither is in `params`
    // and neither is inside `requestKey`.
    expect(req.params).toEqual(before);
    expect(Object.keys(req.params)).not.toContain(OUTPUT_FORMAT_PARAM);
    expect(Object.keys(req.params)).not.toContain('num_images');
  });

  it('sends no seed param for a supportsSeed: false descriptor', () => {
    const payload = buildWirePayload(
      request({ descriptor: descriptor({ supportsSeed: false }), seed: 123456 }),
    );
    expect(Object.keys(payload)).not.toContain('seed');
  });

  it('sends req.seed for a supportsSeed: true descriptor', () => {
    const payload = buildWirePayload(
      request({
        descriptor: descriptor({ id: 'fal-ai/flux-2/flash/edit', supportsSeed: true }),
        seed: 3_735_928_559,
      }),
    );
    expect(payload['seed']).toBe(3_735_928_559);
  });

  it('omits the references key entirely when there are none', () => {
    const payload = buildWirePayload(request({ referenceUrls: [] }));
    expect(Object.keys(payload)).not.toContain(REFERENCE_PARAM);
  });

  it('names the references from the descriptor, not from a constant in fal.ts', () => {
    // Contract §8: a sixth candidate naming the param differently must be a
    // table row, not a code change. A hardcoded `image_urls` fails this.
    const payload = buildWirePayload(
      request({ descriptor: descriptor({ referenceParam: 'reference_image_urls' }) }),
    );
    expect(payload['reference_image_urls']).toEqual(request().referenceUrls);
    expect(Object.keys(payload)).not.toContain(REFERENCE_PARAM);
  });
});

describe('outcome classification', () => {
  it('classifies a single-image result as ok and returns its bytes', async () => {
    const queue = fakeQueue(['ok']);
    const result = await provider(queue).submit(request(), budgetOf(4));

    expect(result.attempts.map((a) => a.outcome)).toEqual(['ok']);
    expect(result.attempts[0]?.bytes).toEqual(IMAGE_BYTES);
    expect(result.attempts[0]?.error).toBeNull();
    // An `ok` is by construction past an accepted submit (contract §8).
    expect(result.attempts[0]?.accepted).toBe(true);
  });

  it('polls until the queue reports COMPLETED', async () => {
    const queue = fakeQueue(['queued-then-ok']);
    const result = await provider(queue).submit(request(), budgetOf(4));

    expect(result.attempts.map((a) => a.outcome)).toEqual(['ok']);
    expect(result.attempts[0]?.accepted).toBe(true);
    expect(queue.calls.filter((c) => c.url.endsWith('/status'))).toHaveLength(2);
  });

  it('classifies a content-policy refusal as refused', async () => {
    const queue = fakeQueue(['refused']);
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(new Set(result.attempts.map((a) => a.outcome))).toEqual(new Set(['refused']));
    expect(result.attempts[0]?.error).toMatch(/content_policy_violation/);
    // A submit-time 422: fal returned no 2xx, so nothing was accepted or billed
    // (contract §8, §9's "refused at submit" row).
    expect(result.attempts.map((a) => a.accepted)).toEqual([false, false, false]);
  });

  it('classifies a 429 as rate-limited', async () => {
    const queue = fakeQueue(['rate-limited']);
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(new Set(result.attempts.map((a) => a.outcome))).toEqual(new Set(['rate-limited']));
    // The submit was rejected, not queued.
    expect(result.attempts.every((a) => !a.accepted)).toBe(true);
  });

  it('classifies a 500 as error', async () => {
    const queue = fakeQueue(['error']);
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(new Set(result.attempts.map((a) => a.outcome))).toEqual(new Set(['error']));
    expect(result.attempts.every((a) => !a.accepted)).toBe(true);
  });

  it('classifies a transport throw as error', async () => {
    const queue = fakeQueue(['network']);
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(new Set(result.attempts.map((a) => a.outcome))).toEqual(new Set(['error']));
    // The submit never got a response at all, so no 2xx acceptance arrived.
    expect(result.attempts.every((a) => !a.accepted)).toBe(true);
  });

  it('classifies a multi-output response as error', async () => {
    const queue = fakeQueue(['multi-output']);
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(new Set(result.attempts.map((a) => a.outcome))).toEqual(new Set(['error']));
    expect(result.attempts[0]?.error).toMatch(/2 outputs|multi/i);
    expect(result.attempts[0]?.bytes).toBeNull();
    // Two images were generated and billed: the submit was accepted, and the
    // failure is in what came back from it.
    expect(result.attempts[0]?.accepted).toBe(true);
  });

  /**
   * `accepted` is the field the amendment added, and it is only useful if every
   * path sets it from what fal actually did rather than from the outcome class.
   * The split is exactly contract §8's definition — "did fal accept this
   * request into the queue (submit returned 2xx)" — so the line runs
   * through the submit response, not through the four-way outcome.
   */
  it.each([
    ['a submit-time 422 policy refusal', 'refused' as const, false],
    ['a submit-time 429', 'rate-limited' as const, false],
    ['a submit-time 500', 'error' as const, false],
    ['a submit that never got a response', 'network' as const, false],
    ['a multi-output response past an accepted submit', 'multi-output' as const, true],
    ['a completed generation', 'ok' as const, true],
  ])('sets accepted %s to %s on every attempt it records', async (_label, script, accepted) => {
    const result = await provider(fakeQueue([script])).submit(request(), budgetOf(99));

    expect(result.attempts.length).toBeGreaterThan(0);
    expect(result.attempts.map((a) => a.accepted)).toEqual(
      result.attempts.map(() => accepted),
    );
  });

  it('never returns bytes for a non-ok attempt, so nothing can be cached', async () => {
    for (const script of ['refused', 'rate-limited', 'error'] as const) {
      const result = await provider(fakeQueue([script])).submit(request(), budgetOf(9));
      for (const attempt of result.attempts) {
        expect(attempt.bytes).toBeNull();
      }
    }
  });
});

describe('the disable-fallback header', () => {
  it('is on every queue request, on every attempt', async () => {
    const queue = fakeQueue(['refused']);
    await provider(queue).submit(request(), budgetOf(9));

    const queueCalls = queue.calls.filter((c) => c.url.startsWith(QUEUE_BASE_URL));
    expect(queueCalls.length).toBeGreaterThan(0);
    for (const call of queueCalls) {
      expect(call.headers[DISABLE_FALLBACK_HEADER]).toBe('1');
    }
  });

  it('is on the status and result requests too, not only the submit', async () => {
    const queue = fakeQueue(['ok']);
    await provider(queue).submit(request(), budgetOf(4));

    const kinds = queue.calls.filter((c) => c.url.startsWith(QUEUE_BASE_URL));
    expect(kinds.some((c) => c.method === 'POST')).toBe(true);
    expect(kinds.some((c) => c.url.endsWith('/status'))).toBe(true);
    // The result request is the GET that is not a status poll. It is NOT
    // identified by a `/response` suffix: step 1.16's captured exchange shows
    // fal returning `response_url` as the bare `.../requests/{id}`, contrary to
    // the documented shape the hand-authored fixture carried.
    expect(kinds.some((c) => c.method === 'GET' && !c.url.endsWith('/status'))).toBe(true);
    for (const call of kinds) {
      expect(call.headers[DISABLE_FALLBACK_HEADER]).toBe('1');
    }
  });
});

describe('the ladder constants', () => {
  /**
   * Every other ladder assertion in this file derives its expectation from these
   * same constants, so editing one leaves the suite green while changing what a
   * run costs. These assertions are the only place the numbers are written out,
   * transcribed from **contract §1's Defaults table**: transport attempts 4
   * total, refusal attempts 3 total, rate-limit attempts 4 total — each a
   * **total attempt count, not a retry count** — and backoff of 500 ms base,
   * doubling, capped at 30 s.
   */
  it('pins the per-class ceilings to contract §1', () => {
    expect(ATTEMPT_CEILINGS).toEqual({ error: 4, refused: 3, 'rate-limited': 4 });
  });

  it('pins the backoff parameters to contract §1', () => {
    expect(BACKOFF_BASE_MS).toBe(500);
    expect(BACKOFF_CAP_MS).toBe(30_000);
  });

  /**
   * `TERMINAL_FETCH_ATTEMPTS` is not in the contract — it is the tool's own
   * documented choice (`fal.ts`), the bound on collecting an already-billed
   * generation, and a reader should not take it for a contract value.
   *
   * The sum of the ceilings is **not** a tool-owned constant. Contract §1
   * states it as `4 + 3 + 4 = 11`, "a derived consequence rather than a
   * separate declared belt", so it is derived here from the ceilings rather
   * than declared anywhere — the 11 is asserted as a consequence of the table.
   *
   * The 11 is the contract's **over-estimate**, a safe upper bound and not the
   * per-cell maximum. Under "a cell terminates as soon as any class reaches its
   * ceiling" the **reachable maximum is 9**: a cell holding 3 errors, 2
   * refusals and 3 rate limits ends on its ninth attempt whatever class that
   * attempt lands in. `src/fal.ts` states the same distinction.
   */
  it('pins the tool-owned bound and derives the ceiling sum from the ceilings', () => {
    expect(ceilingSum()).toBe(11);
    expect(TERMINAL_FETCH_ATTEMPTS).toBe(3);
  });
});

/** Contract §1's safe upper bound on one cell, derived rather than declared. */
function ceilingSum(): number {
  return Object.values(ATTEMPT_CEILINGS).reduce((sum, n) => sum + n, 0);
}

describe('the retry ladders', () => {
  it.each([
    ['error' as const, ATTEMPT_CEILINGS.error],
    ['refused' as const, ATTEMPT_CEILINGS.refused],
    ['rate-limited' as const, ATTEMPT_CEILINGS['rate-limited']],
  ])('retries a %s to its own ceiling of %i attempts and no further', async (script, ceiling) => {
    const budget = budgetOf(99);
    const result = await provider(fakeQueue([script])).submit(request(), budget);

    expect(result.attempts).toHaveLength(ceiling);
    expect(budget.taken).toBe(ceiling);
  });

  it('spends the budget on every attempt, retries included', async () => {
    const budget = budgetOf(99);
    await provider(fakeQueue(['error'])).submit(request(), budget);
    expect(budget.taken).toBe(ATTEMPT_CEILINGS.error);
  });

  it('stops at the budget rather than at the ceiling when the budget is smaller', async () => {
    const budget = budgetOf(2);
    const result = await provider(fakeQueue(['error'])).submit(request(), budget);

    expect(result.attempts).toHaveLength(2);
    expect(budget.taken).toBe(2);
  });

  it('makes no call at all and returns no attempts when the budget refuses the first take', async () => {
    const queue = fakeQueue(['ok']);
    const budget = budgetOf(0);
    const result = await provider(queue).submit(request(), budget);

    expect(result).toEqual({ attempts: [] });
    expect(queue.calls).toHaveLength(0);
  });

  it('stops as soon as an attempt succeeds', async () => {
    const budget = budgetOf(9);
    const result = await provider(fakeQueue(['error', 'ok'])).submit(request(), budget);

    expect(result.attempts.map((a) => a.outcome)).toEqual(['error', 'ok']);
    expect(budget.taken).toBe(2);
  });

  it('terminates a class-alternating ladder at the first ceiling either class reaches', async () => {
    // Amended contract §1: a ceiling counts **every** attempt of that class
    // within the cell, not consecutive ones, and the cell ends as soon as *any*
    // class reaches its own. So a script alternating 500 / 429 places the
    // errors at attempts 1, 3, 5, 7 and the rate limits at 2, 4, 6, 8: `error`
    // reaches its ceiling of 4 on attempt 7, one attempt before `rate-limited`
    // would reach its own. Seven attempts, not the sum of the ceilings — under
    // the superseded *consecutive* reading every trailing run was 1 and no
    // per-class ceiling was ever reached, which is the unbounded case §1's own
    // bounding argument rules out.
    const expected = 2 * ATTEMPT_CEILINGS.error - 1;
    const alternating = Array.from({ length: ceilingSum() + 4 }, (_, i) =>
      i % 2 === 0 ? ('error' as const) : ('rate-limited' as const),
    );
    const budget = budgetOf(99);
    const result = await provider(fakeQueue(alternating)).submit(request(), budget);

    expect(expected).toBe(7);
    expect(result.attempts).toHaveLength(expected);
    expect(result.attempts.map((a) => a.outcome)).toEqual(alternating.slice(0, expected));
    // `error` is what stopped it: four of them, against a ceiling of 4.
    expect(result.attempts.filter((a) => a.outcome === 'error')).toHaveLength(
      ATTEMPT_CEILINGS.error,
    );
    expect(result.attempts.filter((a) => a.outcome === 'rate-limited').length).toBeLessThan(
      ATTEMPT_CEILINGS['rate-limited'],
    );
    // One budget unit per attempt, retries included (contract §8).
    expect(budget.taken).toBe(expected);
  });

  it('bounds a ladder cycling all three classes below the derived per-cell maximum', async () => {
    // error, refused, rate-limited, repeating: the refusals land on attempts 2,
    // 5 and 8, so `refused` reaches its ceiling of 3 first and the cell ends on
    // attempt 8 — inside contract §1's derived maximum of 11, which is a safe
    // over-estimate rather than a reachable count.
    const cycle = Array.from(
      { length: ceilingSum() + 4 },
      (_, i) => (['error', 'refused', 'rate-limited'] as const)[i % 3] as AttemptScript,
    );
    const result = await provider(fakeQueue(cycle)).submit(request(), budgetOf(99));

    expect(result.attempts).toHaveLength(8);
    expect(result.attempts.length).toBeLessThanOrEqual(ceilingSum());
    expect(result.attempts.filter((a) => a.outcome === 'refused')).toHaveLength(
      ATTEMPT_CEILINGS.refused,
    );
  });

  it('backs off 500 ms doubling, capped at 30 s', () => {
    expect(backoffDelayMs(0)).toBe(500);
    expect(backoffDelayMs(1)).toBe(1000);
    expect(backoffDelayMs(2)).toBe(2000);
    expect(backoffDelayMs(20)).toBe(30_000);
  });

  it('waits between retries and not before the first attempt', async () => {
    // Typed with the real `sleep` signature so `mock.calls` carries the delay
    // this test asserts on, instead of an empty argument tuple.
    const sleep = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
    const falProvider = createFalProvider({
      credentials: SYNTHETIC_KEY,
      fetchImpl: fakeQueue(['refused']).fetchImpl,
      sleep,
      pollIntervalMs: 0,
    });
    await falProvider.submit(request(), budgetOf(9));

    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([500, 1000]);
  });
});

/**
 * An `Attempt` literal for the pure `isRefusalExhausted` tests. `accepted` is a
 * **required** argument rather than a defaulted one: the whole amendment turns
 * on that field, and a helper that filled it in silently would let the very
 * defect it fixes pass unnoticed.
 */
function attemptOf(outcome: 'refused' | 'error', accepted: boolean) {
  return { outcome, accepted, bytes: null, billableUnits: null, ms: 1, error: 'x' };
}

describe('refusalExhausted', () => {
  it('is true when the attempts hold the full refusal count', async () => {
    const result = await provider(fakeQueue(['refused'])).submit(request(), budgetOf(9));

    expect(result.attempts).toHaveLength(ATTEMPT_CEILINGS.refused);
    // All three are submit-time 422s — unaccepted, unbilled — which is what
    // makes the ceiling genuinely reached (contract §8).
    expect(result.attempts.every((a) => !a.accepted)).toBe(true);
    expect(isRefusalExhausted(result)).toBe(true);
  });

  /**
   * **The defect the amendment fixes.** A cell going
   * `[submit-refused, submit-refused, body-refused]` holds three `refused`
   * attempts but only **two** refusals fal never accepted. Contract §8: the
   * flag is set "only when the attempts array holds the full refusal count of
   * refusals with `accepted: false`". This helper must exclude the accepted
   * one from the provider/in-run ladder; the runner independently counts all
   * three refused rows toward its cumulative cross-run marker.
   */
  it('does not count an accepted body refusal toward the provider retry ceiling', () => {
    expect(
      isRefusalExhausted({
        attempts: [
          attemptOf('refused', false),
          attemptOf('refused', false),
          attemptOf('refused', true),
        ],
      }),
    ).toBe(false);
  });

  it('is true for three unaccepted submit-time refusals', () => {
    expect(
      isRefusalExhausted({
        attempts: [
          attemptOf('refused', false),
          attemptOf('refused', false),
          attemptOf('refused', false),
        ],
      }),
    ).toBe(true);
  });

  it('is false when every refusal was accepted, however many there are', () => {
    // Not a reachable ladder — §9 terminates the cell on an accepted refusal —
    // but it pins the rule to `accepted`, not to a count of `refused`.
    expect(
      isRefusalExhausted({
        attempts: [
          attemptOf('refused', true),
          attemptOf('refused', true),
          attemptOf('refused', true),
          attemptOf('refused', true),
        ],
      }),
    ).toBe(false);
  });

  it('is false when submit returned early on an exhausted budget', async () => {
    const result = await provider(fakeQueue(['refused'])).submit(request(), budgetOf(0));

    expect(result.attempts).toEqual([]);
    expect(isRefusalExhausted(result)).toBe(false);
  });

  it('is false for a refusal ladder the budget truncated short of the ceiling', async () => {
    const result = await provider(fakeQueue(['refused'])).submit(request(), budgetOf(2));

    expect(result.attempts).toHaveLength(2);
    expect(result.attempts.every((a) => !a.accepted)).toBe(true);
    expect(isRefusalExhausted(result)).toBe(false);
  });

  it('counts refusals in total, so a mixed sequence still reaches the ceiling', () => {
    // Amended contract §8: the count is "a total for the cell, not a
    // consecutive run, matching §1's ladder rule". So
    // refused/error/refused/error/refused has reached it — three unaccepted
    // refusals — even though no three are consecutive.
    expect(
      isRefusalExhausted({
        attempts: [
          attemptOf('refused', false),
          attemptOf('error', false),
          attemptOf('refused', false),
          attemptOf('error', false),
          attemptOf('refused', false),
        ],
      }),
    ).toBe(true);
    // Two refusals is short of the ceiling of 3 however they are arranged.
    expect(
      isRefusalExhausted({
        attempts: [
          attemptOf('refused', false),
          attemptOf('error', false),
          attemptOf('refused', false),
        ],
      }),
    ).toBe(false);
  });

  it('is false for an exhausted rate-limit ladder, which is a different class', async () => {
    const result = await provider(fakeQueue(['rate-limited'])).submit(request(), budgetOf(9));

    expect(result.attempts).toHaveLength(ATTEMPT_CEILINGS['rate-limited']);
    expect(isRefusalExhausted(result)).toBe(false);
  });
});

/** The GET that is neither a status poll nor the output download. */
function resultFetches(queue: FakeQueue) {
  return queue.calls.filter(
    (c) => c.method === 'GET' && !c.url.endsWith('/status') && c.url !== IMAGE_URL,
  );
}

/** Every generation request in the exchange — the only thing that costs money. */
function submits(queue: FakeQueue) {
  return queue.calls.filter((c) => c.method === 'POST');
}

function statusPolls(queue: FakeQueue) {
  return queue.calls.filter((c) => c.url.endsWith('/status'));
}

/** One scripted status-poll response; the last entry repeats. */
interface ScriptedStatus {
  httpStatus?: number;
  body: unknown;
}

/**
 * A provider whose **status polls alone** are scripted, with every other step —
 * the submit, the result fetch, the download — served by `queue`. The status
 * body is what carries a queue-reported failure, so it is the only thing these
 * tests need to control.
 */
function withStatusBodies(queue: FakeQueue, script: ScriptedStatus[]) {
  let poll = -1;
  return createFalProvider({
    credentials: SYNTHETIC_KEY,
    // Unannotated on purpose: `fetchImpl` is contextually typed by
    // `createFalProvider`'s options, so the fake keeps the real signature.
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/status')) {
        return queue.fetchImpl(input, init);
      }
      queue.calls.push({ url, method: 'GET', headers: {}, body: undefined });
      poll += 1;
      const entry = script[Math.min(poll, script.length - 1)]!;
      return new Response(JSON.stringify(entry.body), {
        status: entry.httpStatus ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    sleep: () => Promise.resolve(),
    pollIntervalMs: 0,
  });
}

/**
 * A content-policy refusal as the queue reports it: there is no `FAILED` state,
 * so a terminal 200 body carries `error` (human) and `error_type` (machine).
 */
const BODY_REFUSAL = {
  status: 'COMPLETED',
  error: 'The content was flagged by a content checker.',
  error_type: 'content_policy_violation',
};

describe('a failure after the generation has been billed', () => {
  it('classifies a result-fetch 422 content_policy_violation immediately as refused', async () => {
    // The exact live Nano Banana Pro shape from Phase 6: fal accepted and billed
    // the submit, reported COMPLETED, then the result endpoint itself returned
    // the machine-readable policy refusal. It is not a transient collection
    // error, so retrying the same GET three times only delays and misclassifies
    // the refusal; re-entering the submit ladder would pay again.
    const queue = fakeQueue(['ok']);
    queue.failResultFetches = Number.MAX_SAFE_INTEGER;
    queue.resultFetchFailureStatus = 422;
    queue.resultFetchFailureBody = loadFixture('error-refused');
    const budget = budgetOf(99);
    const result = await provider(queue).submit(request(), budget);

    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.outcome).toBe('refused');
    expect(result.attempts[0]?.accepted).toBe(true);
    expect(result.attempts[0]?.error).toMatch(/content_policy_violation/);
    // Accepted refusals never reach the in-run refusal ladder; run.ts's
    // manifest-wide count is what marks the third ordinary run exhausted.
    expect(isRefusalExhausted(result)).toBe(false);
    expect(resultFetches(queue)).toHaveLength(1);
    expect(submits(queue)).toHaveLength(1);
    expect(budget.taken).toBe(1);
  });

  it('retries a failed download against the known URL instead of re-submitting', async () => {
    const queue = fakeQueue(['ok']);
    queue.failDownloads = 1;
    const budget = budgetOf(9);
    const result = await provider(queue).submit(request(), budget);

    expect(result.attempts.map((a) => a.outcome)).toEqual(['ok']);
    expect(result.attempts[0]?.bytes).toEqual(IMAGE_BYTES);
    // The image was already generated and billed: exactly one POST, so no
    // second generation was paid for.
    expect(queue.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    // And no budget unit for the retry — contract §8 spends the budget per
    // *generation request*, and none was issued.
    expect(budget.taken).toBe(1);
  });

  it('retries a failed result fetch the same way', async () => {
    const queue = fakeQueue(['ok']);
    queue.failResultFetches = 2;
    const budget = budgetOf(9);
    const result = await provider(queue).submit(request(), budget);

    expect(result.attempts.map((a) => a.outcome)).toEqual(['ok']);
    expect(resultFetches(queue)).toHaveLength(3);
    expect(queue.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(budget.taken).toBe(1);
  });

  it('retries a failing status poll against the same URL instead of re-submitting', async () => {
    const queue = fakeQueue(['ok']);
    queue.failStatusPolls = 2;
    const budget = budgetOf(9);
    const result = await provider(queue).submit(request(), budget);

    expect(result.attempts.map((a) => a.outcome)).toEqual(['ok']);
    expect(statusPolls(queue)).toHaveLength(3);
    expect(submits(queue)).toHaveLength(1);
    expect(budget.taken).toBe(1);
  });

  /**
   * The money bug, in the four shapes contract §9 forbids. In every one the
   * submit was **accepted** — fal has run and billed the generation — and the
   * failure is in collecting the result. Re-entering the submit ladder there
   * pays a second time for the same cell, twice over since the first generation
   * is orphaned. So: exactly one `POST`, exactly one budget unit, one attempt
   * classified `error`, and the cell terminates.
   */
  describe.each([
    ['a 429 on a status poll', 'status' as const, 429],
    ['a 500 on a status poll', 'status' as const, 500],
    ['a 429 on the post-terminal result fetch', 'result' as const, 429],
    ['a 500 on the post-terminal result fetch', 'result' as const, 500],
  ])('%s', (_label, phase, status) => {
    it('never re-submits: exactly one POST, one budget unit, and the cell terminates', async () => {
      const queue = fakeQueue(['ok']);
      if (phase === 'status') {
        queue.failStatusPolls = Number.MAX_SAFE_INTEGER;
        queue.statusPollFailureStatus = status;
      } else {
        queue.failResultFetches = Number.MAX_SAFE_INTEGER;
        queue.resultFetchFailureStatus = status;
      }
      const budget = budgetOf(99);
      const result = await provider(queue).submit(request(), budget);

      // Exactly one generation request, whatever the class of the failure —
      // a 429 in the collection phase is not a rate-limited *generation*.
      expect(submits(queue)).toHaveLength(1);
      expect(budget.taken).toBe(1);
      // Contract §9: the exhausted collection ladder is classified `error`.
      expect(result.attempts.map((a) => a.outcome)).toEqual(['error']);
      // And it is an `accepted` one — submit returned 2xx, so §6 counts this
      // row's null cost as unknown
      // rather than as free.
      expect(result.attempts.map((a) => a.accepted)).toEqual([true]);
      // Bounded, and bounded once: TERMINAL_FETCH_ATTEMPTS of the failing step
      // and no second pass through the outer ladder.
      const attempted = phase === 'status' ? statusPolls(queue) : resultFetches(queue);
      expect(attempted).toHaveLength(TERMINAL_FETCH_ATTEMPTS);
    });
  });

  it('bounds a failing output download and terminates without re-submitting', async () => {
    const queue = fakeQueue(['ok']);
    queue.failDownloads = Number.MAX_SAFE_INTEGER;
    const budget = budgetOf(99);
    const result = await provider(queue).submit(request(), budget);

    // One collection ladder, then the cell ends: the image was billed, and the
    // ordinary error ladder must not re-issue the generation to reach it.
    expect(result.attempts.map((a) => a.outcome)).toEqual(['error']);
    expect(result.attempts.map((a) => a.accepted)).toEqual([true]);
    expect(queue.calls.filter((c) => c.url === IMAGE_URL)).toHaveLength(TERMINAL_FETCH_ATTEMPTS);
    expect(submits(queue)).toHaveLength(1);
    expect(budget.taken).toBe(1);
  });

  it('does not retry a response whose shape re-fetching cannot change, and does not re-submit', async () => {
    const queue = fakeQueue(['multi-output']);
    const budget = budgetOf(99);
    const result = await provider(queue).submit(request(), budget);

    // One result fetch, not TERMINAL_FETCH_ATTEMPTS of them: re-reading a body
    // that carried two images returns the same two images. And one POST: the
    // two images were generated and billed, so re-submitting pays again for a
    // body shape a second generation cannot fix (contract §9).
    expect(result.attempts.map((a) => a.outcome)).toEqual(['error']);
    expect(resultFetches(queue)).toHaveLength(1);
    expect(submits(queue)).toHaveLength(1);
    expect(budget.taken).toBe(1);
  });

  /**
   * A failure the queue reports **inside** a terminal 200 status body — the
   * queue's documented failure shape: there is no `FAILED` state to key on, so
   * the failure rides in the body as `error` (human) and `error_type`
   * (machine).
   *
   * Contract §9 admits no exception: once a submit returns 2xx, nothing in the
   * status or result phase may
   * re-submit. So the attempt is classified, **recorded with its real
   * outcome**, and the cell terminates — one POST, one budget unit — for every
   * in-body failure, a content-policy refusal included. Only the re-submission
   * is removed; the classification is not.
   *
   * A policy refusal at *submit* time is untouched by this: it arrives as an
   * HTTP 422, the submit was never accepted and nothing was paid, so the
   * refusal ladder still runs there (the 422 case is asserted above).
   */
  describe.each([
    ['a content-policy refusal', BODY_REFUSAL, 'refused' as const],
    [
      'a non-refusal error',
      {
        status: 'COMPLETED',
        error: 'the runner failed while generating',
        error_type: 'internal_server_error',
      },
      'error' as const,
    ],
  ])('%s reported inside a terminal 200 status body', (_label, statusBody, outcome) => {
    it('records the classified outcome once, spends one budget unit, and never re-submits', async () => {
      const queue = fakeQueue(['ok']);
      const budget = budgetOf(99);
      const result = await withStatusBodies(queue, [{ body: statusBody }]).submit(
        request(),
        budget,
      );

      // The generation was accepted and billed: paying again for it is the
      // defect this asserts against.
      expect(submits(queue)).toHaveLength(1);
      expect(budget.taken).toBe(1);
      // The manifest keeps the real outcome — only the re-submission is gone.
      expect(result.attempts.map((a) => a.outcome)).toEqual([outcome]);
      expect(result.attempts[0]?.bytes).toBeNull();
      // A failure reported inside a terminal status body arrived *after* a 2xx
      // submit, so it is accepted and billed (contract §8). A `refused` one is
      // excluded from the provider retry ladder but included in the runner's
      // cumulative cross-run marker.
      expect(result.attempts[0]?.accepted).toBe(true);
      // One poll: the failure terminates the cell rather than polling on.
      expect(statusPolls(queue)).toHaveLength(1);
    });
  });

  it('leaves the provider helper false for one accepted terminal-body refusal', async () => {
    // One refusal is below both ceilings. The distinction matters once the
    // runner has accumulated three refused rows across this and other runs.
    const result = await withStatusBodies(fakeQueue(['ok']), [{ body: BODY_REFUSAL }]).submit(
      request(),
      budgetOf(99),
    );

    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.accepted).toBe(true);
    expect(isRefusalExhausted(result)).toBe(false);
  });

  /**
   * Two submit-time 422s, then
   * a submit fal accepts whose terminal status body carries the refusal: three
   * `refused` attempts, but only **two** of them unaccepted. The provider helper
   * stays false because its in-run ceiling counts only `accepted: false`;
   * run.ts counts all three rows toward the cumulative cross-run marker and
   * later skips the key when no object is cached.
   */
  it('keeps [two unaccepted + one accepted refusal] below the provider ceiling', async () => {
    const queue = fakeQueue(['refused', 'refused', 'ok']);
    const budget = budgetOf(99);
    const result = await withStatusBodies(queue, [{ body: BODY_REFUSAL }]).submit(
      request(),
      budget,
    );

    expect(result.attempts.map((a) => a.outcome)).toEqual(['refused', 'refused', 'refused']);
    expect(result.attempts.map((a) => a.accepted)).toEqual([false, false, true]);
    // Three generation requests were issued; only the third was queued and paid.
    expect(submits(queue)).toHaveLength(3);
    expect(budget.taken).toBe(3);
    expect(isRefusalExhausted(result)).toBe(false);
  });

  it('marks a cell of three submit-time refusals exhausted', async () => {
    // The same shape with the third refusal arriving at submit time instead:
    // three unaccepted refusals, and the ceiling is genuinely reached.
    const result = await provider(fakeQueue(['refused'])).submit(request(), budgetOf(99));

    expect(result.attempts.map((a) => a.outcome)).toEqual(['refused', 'refused', 'refused']);
    expect(result.attempts.map((a) => a.accepted)).toEqual([false, false, false]);
    expect(isRefusalExhausted(result)).toBe(true);
  });

  it('does not read a non-terminal poll body for a reported failure', async () => {
    // The in-body check is gated on the terminal status: an `error` field on an
    // HTTP 202 `IN_PROGRESS` body is not the generation's outcome, and treating
    // it as one would end a cell that goes on to succeed.
    const queue = fakeQueue(['ok']);
    const budget = budgetOf(99);
    const result = await withStatusBodies(queue, [
      {
        httpStatus: 202,
        body: {
          status: 'IN_PROGRESS',
          error: 'a queued worker logged a transient hiccup',
          error_type: 'internal_server_error',
        },
      },
      { body: loadFixture('queue-status-completed') },
    ]).submit(request(), budget);

    expect(result.attempts.map((a) => a.outcome)).toEqual(['ok']);
    expect(result.attempts[0]?.bytes).toEqual(IMAGE_BYTES);
    expect(statusPolls(queue)).toHaveLength(2);
    expect(submits(queue)).toHaveLength(1);
    expect(budget.taken).toBe(1);
  });

  it('treats an explicit null error_type as no reported failure', async () => {
    // `error_type: null` is a field that is *present* and reports nothing. A
    // `!== undefined` test fires on it and terminates a perfectly good cell.
    const queue = fakeQueue(['ok']);
    const result = await withStatusBodies(queue, [
      { body: { ...loadFixture('queue-status-completed'), error: null, error_type: null } },
    ]).submit(request(), budgetOf(99));

    expect(result.attempts.map((a) => a.outcome)).toEqual(['ok']);
    expect(result.attempts[0]?.bytes).toEqual(IMAGE_BYTES);
  });
});

/**
 * **A 2xx submit that names no request.** Contract §8 defines the 2xx itself as
 * acceptance: a response may carry neither a body `request_id` nor an
 * `x-fal-request-id` header and is still potentially billable, so `accepted`
 * is **true**.
 *
 * These tests exist because that is a *ruling*, not an accident of the code —
 * and an unasserted ruling is one the next fix pass reverses for free. It is
 * the safe direction twice over: on the ceiling, `true` keeps the attempt out
 * of `isRefusalExhausted` so the worst case is one extra re-attempt next run,
 * where `false` risks the permanent-skip defect the amendment exists to close;
 * on the money, `true` records a billed row with an unknown cost, where `false`
 * would report a possibly-billed generation as free — the failure contract §6
 * names by name.
 */
describe('a 2xx submit carrying no request id', () => {
  /** No `request_id` in the body; the fake sets no `x-fal-request-id` either. */
  const NAMELESS = without('request_id');
  /** Nothing to address the request by at all — no id and no queue URLs. */
  const UNADDRESSABLE = without('request_id', 'status_url', 'response_url', 'cancel_url');

  it('is accepted, because acceptance is the 2xx and not the id', async () => {
    const queue = fakeQueue(['ok']);
    queue.submitBody = NAMELESS;
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(result.attempts.map((a) => a.outcome)).toEqual(['ok']);
    expect(result.attempts[0]?.accepted).toBe(true);
    // Nothing in the exchange carried the id, so this is genuinely the
    // id-less path rather than a header quietly supplying one.
    expect(submits(queue)).toHaveLength(1);
  });

  it('keeps a terminal-body refusal out of the provider in-run ceiling', async () => {
    // The money path: the generation was accepted and billed, so §9 forbids
    // re-submitting and §8 excludes it from the provider in-run ladder. The
    // runner still counts this refusal toward its cumulative cross-run marker;
    // the absent id must not flip either rule.
    const queue = fakeQueue(['ok']);
    queue.submitBody = NAMELESS;
    const budget = budgetOf(99);
    const result = await withStatusBodies(queue, [{ body: BODY_REFUSAL }]).submit(
      request(),
      budget,
    );

    expect(result.attempts.map((a) => a.outcome)).toEqual(['refused']);
    expect(result.attempts.map((a) => a.accepted)).toEqual([true]);
    expect(isRefusalExhausted(result)).toBe(false);
    expect(submits(queue)).toHaveLength(1);
    expect(budget.taken).toBe(1);
  });

  it('records an unaddressable request as a billed collection failure, never re-submitting', async () => {
    // With no id and no queue URLs the derived status URL is
    // `.../requests//status`, which addresses nothing and 404s. The failure is
    // graceful and correctly attributed: one bounded collection ladder, one
    // `error` attempt, `accepted: true` so the spend stays visible, one POST.
    const queue = fakeQueue(['ok']);
    queue.submitBody = UNADDRESSABLE;
    const budget = budgetOf(99);
    const result = await provider(queue).submit(request(), budget);

    expect(result.attempts.map((a) => a.outcome)).toEqual(['error']);
    expect(result.attempts.map((a) => a.accepted)).toEqual([true]);
    expect(submits(queue)).toHaveLength(1);
    expect(budget.taken).toBe(1);
    expect(statusPolls(queue)).toHaveLength(TERMINAL_FETCH_ATTEMPTS);
    // And it is not marked exhausted on the way out: an `error` is not a
    // refusal, whatever the shape of the submit that produced it.
    expect(isRefusalExhausted(result)).toBe(false);
  });
});

describe('deriveQueueUrls', () => {
  it('drops the endpoint trailing segments and emits no empty path segment', () => {
    // measurements.md's live capture: submitted to `.../openai/gpt-image-2/edit`
    // but polled at `.../openai/gpt-image-2/requests/{id}/status`.
    const urls = deriveQueueUrls('openai/gpt-image-2/edit', 'abc-123');

    expect(urls.status).toBe(`${QUEUE_BASE_URL}/openai/gpt-image-2/requests/abc-123/status`);
    expect(urls.result).toBe(`${QUEUE_BASE_URL}/openai/gpt-image-2/requests/abc-123`);
    for (const url of [urls.status, urls.result]) {
      expect(url.slice(QUEUE_BASE_URL.length)).not.toContain('//');
    }
  });

  it('handles a four-segment endpoint id the same way', () => {
    const urls = deriveQueueUrls('fal-ai/flux-2/flash/edit', 'abc-123');

    expect(urls.status).toBe(`${QUEUE_BASE_URL}/fal-ai/flux-2/requests/abc-123/status`);
    expect(urls.result.slice(QUEUE_BASE_URL.length)).not.toContain('//');
  });

  it('produces the bounded collection URL for an accepted response with an empty request id', () => {
    // The empty segment cannot address a request, so the collection ladder
    // records one accepted error without authorising another submit.
    const urls = deriveQueueUrls('openai/gpt-image-2/edit', '');

    expect(urls.status).toContain('/requests//');
    expect(urls.result.endsWith('/requests/')).toBe(true);
  });
});

describe('queueTimeoutMs', () => {
  /** The whole exchange's deadline: every request, poll and read shares it. */
  const QUEUE_TIMEOUT_MS = 10;
  /**
   * A fake exchange past this many requests is a regression that never ends.
   * With `sleep` stubbed and `pollIntervalMs: 0` such a loop is microtask-only,
   * so it starves the event loop and vitest's own timeout could never fire; the
   * fake fetch throws instead, and the case names what happened. Derived from
   * the deadline because the poll case makes QUEUE_TIMEOUT_MS + 1 polls: a
   * fixed cap would call a correct provider a runaway once QUEUE_TIMEOUT_MS is
   * raised to meet it.
   */
  const RUNAWAY_REQUESTS = 5 * QUEUE_TIMEOUT_MS;

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    'submit-fetch', 'submit-body',
    'status-fetch', 'status-body',
    'result-fetch', 'result-body',
    'download-fetch', 'download-body',
  ] as const)(
    'aborts the request signal for a never-settling %s and never re-submits the generation',
    async (phase) => {
      // The clock moves only when the test moves it, so a loaded runner cannot
      // decide where the timeout fires. Each request before the stalled read
      // costs 1 ms, so that read's timer is due at what is left of the whole
      // exchange's deadline, not at a fresh queueTimeoutMs per request.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const queue = fakeQueue(['ok']);
      const baseFetch = queue.fetchImpl;
      const calls: { url: string; method: string }[] = [];
      let timedSignal: AbortSignal | undefined;
      let stalledCalls = 0;
      let spent = 0;
      const spend = (): void => {
        vi.advanceTimersByTime(1);
        spent += 1;
      };
      let reachedStall = false;
      let reached!: () => void;
      const stalled = new Promise<void>((resolve) => {
        reached = () => {
          reachedStall = true;
          resolve();
        };
      });
      const never = <T>(): Promise<T> => {
        reached();
        return new Promise<T>(() => undefined);
      };
      const fetchImpl: typeof globalThis.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        calls.push({ url, method });
        if (calls.length > RUNAWAY_REQUESTS) throw new Error('runaway exchange');
        const requestPhase =
          method === 'POST'
            ? 'submit'
            : url.endsWith('/status')
              ? 'status'
              : url === IMAGE_URL
                ? 'download'
                : 'result';
        const [target, stalledPart] = phase.split('-') as [
          typeof requestPhase,
          'fetch' | 'body',
        ];
        if (requestPhase === target) {
          timedSignal = init?.signal ?? undefined;
          if (stalledCalls === 0) stalledCalls = calls.length;
          if (stalledPart === 'fetch') return await never<Response>();
          // The response headers took 1 ms, so the body read gets what is left.
          spend();
          if (target === 'download') {
            return {
              ok: true,
              status: 200,
              arrayBuffer: () => never<ArrayBuffer>(),
            } as Response;
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: () => never<unknown>(),
          } as Response;
        }
        spend();
        return baseFetch(input, init);
      };
      const budget = budgetOf(99);
      const timed = createFalProvider({
        credentials: SYNTHETIC_KEY,
        fetchImpl,
        sleep: () => Promise.resolve(),
        pollIntervalMs: 0,
        queueTimeoutMs: QUEUE_TIMEOUT_MS,
      });

      let settled = false;
      const pending = timed.submit(request(), budget).finally(() => {
        settled = true;
      });
      // Either the stalled read has started, and its timer with it, or the
      // exchange ended before reaching it.
      await Promise.race([stalled, pending]);
      expect(calls.length, 'the exchange ran away instead of ending').toBeLessThanOrEqual(
        RUNAWAY_REQUESTS,
      );
      // Each request before the stall costs 1 ms, so an exchange that now makes
      // more requests runs out of fake deadline before the stall, as does one
      // that never reaches the stalled phase. Say both, not a deadline bug.
      expect(
        spent,
        'the exchange spent the whole deadline before the stalled read: it makes more requests than QUEUE_TIMEOUT_MS covers (raise it), or it never reaches the stalled phase',
      ).toBeLessThan(QUEUE_TIMEOUT_MS);
      expect(reachedStall, 'the exchange ended before the stalled read started').toBe(true);
      const left = QUEUE_TIMEOUT_MS - spent;
      await vi.advanceTimersByTimeAsync(left - 1);
      expect(settled, 'the stalled read timed out before the exchange deadline').toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled, 'the stalled read outlived the exchange deadline').toBe(true);
      const result = await pending;

      // A timed-out read is never retried: past the deadline a retry would only
      // spend another request, and a retried submit could pay twice.
      expect(calls.slice(stalledCalls), 'a request followed the timed-out read').toEqual([]);
      expect(result.attempts.map((attempt) => attempt.outcome)).toEqual(['error']);
      expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
      expect(budget.taken).toBe(1);
      expect(result.attempts[0]?.accepted).toBe(phase === 'submit-fetch' ? false : true);
      expect(timedSignal?.aborted).toBe(true);
    },
  );

  it('ends an exchange whose status never reaches COMPLETED at the deadline, without re-submitting', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const queue = fakeQueue(['ok']);
    let polls = 0;
    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/status')) return queue.fetchImpl(input, init);
      polls += 1;
      if (polls > RUNAWAY_REQUESTS) throw new Error('runaway poll loop');
      // The live queue answers every non-terminal poll with HTTP 202.
      return new Response(JSON.stringify(loadFixture('queue-status-in-queue')), {
        status: 202,
        headers: { 'content-type': 'application/json' },
      });
    };
    const budget = budgetOf(99);
    const timed = createFalProvider({
      credentials: SYNTHETIC_KEY,
      fetchImpl,
      // Time passes only between polls, so no request timer can end the exchange
      // first: the poll loop's own deadline check is the only way out.
      sleep: (ms) => {
        vi.advanceTimersByTime(ms);
        return Promise.resolve();
      },
      pollIntervalMs: 1,
      queueTimeoutMs: QUEUE_TIMEOUT_MS,
    });

    let settled = false;
    const pending = timed.submit(request(), budget).finally(() => {
      settled = true;
    });
    // The test never advances fake time; only the injected sleep moves it. So a
    // poll loop that waits on a timer instead of the injected sleep stalls, and
    // real event-loop turns bound the wait.
    for (let turn = 0; turn < 1000 && !settled; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(settled, 'the poll loop waited on a timer instead of the injected sleep').toBe(true);
    const result = await pending;

    expect(polls, 'the poll loop ran away instead of ending').toBeLessThanOrEqual(
      RUNAWAY_REQUESTS,
    );
    expect(result.attempts.map((attempt) => attempt.outcome)).toEqual(['error']);
    expect(result.attempts[0]?.error).toBe(
      `queue did not reach COMPLETED within ${String(QUEUE_TIMEOUT_MS)} ms`,
    );
    expect(result.attempts[0]?.accepted).toBe(true);
    // One poll at each millisecond from the submit to the deadline, inclusive.
    expect(polls).toBe(QUEUE_TIMEOUT_MS + 1);
    expect(queue.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    expect(budget.taken).toBe(1);
  });
});

describe('billableUnits', () => {
  it('comes from the response header, not from a body field of the same name', async () => {
    const queue = fakeQueue(['ok']);
    queue.billableUnits.result = '7';
    // Reading a body field is exactly the failure contract §6 names, so the
    // result body carries both spellings with a different value; the header
    // must win.
    queue.resultBodyExtra = { billableUnits: 99, [BILLABLE_UNITS_HEADER]: 99 };
    const result = await provider(queue).submit(request(), budgetOf(4));

    expect(result.attempts[0]?.billableUnits).toBe(7);
  });

  it('is null when only the body carries the value and no response carries the header', async () => {
    const queue = fakeQueue(['ok']);
    queue.resultBodyExtra = { billableUnits: 99, [BILLABLE_UNITS_HEADER]: 99 };
    const result = await provider(queue).submit(request(), budgetOf(4));

    expect(result.attempts[0]?.billableUnits).toBeNull();
  });

  it('is null, not zero and not NaN, for an unparseable header value', async () => {
    const queue = fakeQueue(['ok']);
    queue.billableUnits.result = 'two';
    const result = await provider(queue).submit(request(), budgetOf(4));

    expect(result.attempts[0]?.billableUnits).toBeNull();
  });

  it('is null, not zero, when no response in the exchange carries the header', async () => {
    const result = await provider(fakeQueue(['ok'])).submit(request(), budgetOf(4));
    expect(result.attempts[0]?.billableUnits).toBeNull();
  });

  it('records the last non-null across the exchange', async () => {
    const queue = fakeQueue(['ok']);
    queue.billableUnits.submit = '3';
    queue.billableUnits.result = '9';
    const first = await provider(queue).submit(request(), budgetOf(4));
    expect(first.attempts[0]?.billableUnits).toBe(9);

    const later = fakeQueue(['ok']);
    later.billableUnits.submit = '3';
    const second = await provider(later).submit(request(), budgetOf(4));
    expect(second.attempts[0]?.billableUnits).toBe(3);
  });

  it('is read from a failing response too', async () => {
    const queue = fakeQueue(['refused']);
    queue.billableUnits.submit = '2';
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(result.attempts[0]?.billableUnits).toBe(2);
  });
});

describe('the Provider seam', () => {
  it('is constructed by a factory and satisfies the interface', () => {
    const falProvider = provider(fakeQueue(['ok']));
    expect(typeof falProvider.upload).toBe('function');
    expect(typeof falProvider.submit).toBe('function');
  });

  it('uploads references without consulting a budget', async () => {
    const uploader = vi.fn(() => Promise.resolve('https://v3b.fal.media/files/b/aaa/one.png'));
    const falProvider = provider(fakeQueue(['ok']), uploader);

    const url = await falProvider.upload(IMAGE_BYTES, 'one.png');

    expect(url).toBe('https://v3b.fal.media/files/b/aaa/one.png');
    expect(uploader).toHaveBeenCalledWith(IMAGE_BYTES, 'one.png');
    // `upload` takes two arguments, never a `CallBudget` — the ceiling counts
    // generation requests only (contract §8).
    expect(falProvider.upload).toHaveLength(2);
  });
});

describe('the credential', () => {
  it('never appears in an attempt error message', async () => {
    const result = await provider(fakeQueue(['error'])).submit(request(), budgetOf(9));
    for (const attempt of result.attempts) {
      expect(attempt.error ?? '').not.toContain(SYNTHETIC_KEY);
    }
  });
});

describe('the fixtures', () => {
  let seen: FixtureName[];

  beforeEach(() => {
    seen = [...FIXTURE_NAMES];
  });

  it('all carry a provenance block naming captured or hand-authored', () => {
    for (const name of seen) {
      const provenance = loadProvenance(name);
      expect(['captured', 'hand-authored']).toContain(provenance.kind);
      expect(provenance.source.length).toBeGreaterThan(20);
      expect(provenance.sourceUrl).toMatch(/^https:\/\//);
    }
  });

  it('never leak their provenance block into the payload under test', () => {
    for (const name of seen) {
      expect(Object.keys(loadFixture(name))).not.toContain('__provenance');
    }
  });
});
