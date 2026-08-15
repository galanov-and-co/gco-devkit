import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  isRefusalExhausted,
} from '../src/fal.js';
import {
  FIXTURE_NAMES,
  fixtureOutputUrl,
  loadFixture,
  loadProvenance,
  type FixtureName,
} from '../src/__fixtures__/index.js';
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
  /** Fails this many output downloads, counting down. Post-terminal failures. */
  failDownloads: number;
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
    script[Math.min(attempt, script.length - 1)] as AttemptScript;

  // Annotated with the real `fetch` type rather than a hand-written signature:
  // the parameters are then contextually typed, so the fake cannot drift from
  // what `createFalProvider` accepts.
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body));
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
      return json(loadFixture('queue-submit'), 200, queue.billableUnits.submit);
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
        queue.resultFetchFailureStatus === 429
          ? loadFixture('error-rate-limited')
          : loadFixture('error-transport');
      return json(body, queue.resultFetchFailureStatus, queue.billableUnits.result);
    }
    const payload =
      current() === 'multi-output' ? loadFixture('result-multi-output') : loadFixture('result-ok');
    return json({ ...payload, ...queue.resultBodyExtra }, 200, queue.billableUnits.result);
  };
  queue.fetchImpl = fetchImpl;

  return queue;
}

function provider(queue: FakeQueue, uploader?: (b: Uint8Array, f: string) => Promise<string>) {
  return createFalProvider({
    credentials: SYNTHETIC_KEY,
    fetchImpl: queue.fetchImpl,
    // Every ladder test would otherwise wait out 500 ms + 1 s + 2 s of real backoff.
    sleep: async () => {},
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
  });

  it('polls until the queue reports COMPLETED', async () => {
    const queue = fakeQueue(['queued-then-ok']);
    const result = await provider(queue).submit(request(), budgetOf(4));

    expect(result.attempts.map((a) => a.outcome)).toEqual(['ok']);
    expect(queue.calls.filter((c) => c.url.endsWith('/status'))).toHaveLength(2);
  });

  it('classifies a content-policy refusal as refused', async () => {
    const queue = fakeQueue(['refused']);
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(new Set(result.attempts.map((a) => a.outcome))).toEqual(new Set(['refused']));
    expect(result.attempts[0]?.error).toMatch(/content_policy_violation/);
  });

  it('classifies a 429 as rate-limited', async () => {
    const queue = fakeQueue(['rate-limited']);
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(new Set(result.attempts.map((a) => a.outcome))).toEqual(new Set(['rate-limited']));
  });

  it('classifies a 500 as error', async () => {
    const queue = fakeQueue(['error']);
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(new Set(result.attempts.map((a) => a.outcome))).toEqual(new Set(['error']));
  });

  it('classifies a transport throw as error', async () => {
    const queue = fakeQueue(['network']);
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(new Set(result.attempts.map((a) => a.outcome))).toEqual(new Set(['error']));
  });

  it('classifies a multi-output response as error', async () => {
    const queue = fakeQueue(['multi-output']);
    const result = await provider(queue).submit(request(), budgetOf(9));

    expect(new Set(result.attempts.map((a) => a.outcome))).toEqual(new Set(['error']));
    expect(result.attempts[0]?.error).toMatch(/2 outputs|multi/i);
    expect(result.attempts[0]?.bytes).toBeNull();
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
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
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

describe('refusalExhausted', () => {
  it('is true when the attempts hold the full refusal count', async () => {
    const result = await provider(fakeQueue(['refused'])).submit(request(), budgetOf(9));

    expect(result.attempts).toHaveLength(ATTEMPT_CEILINGS.refused);
    expect(isRefusalExhausted(result)).toBe(true);
  });

  it('is false when submit returned early on an exhausted budget', async () => {
    const result = await provider(fakeQueue(['refused'])).submit(request(), budgetOf(0));

    expect(result.attempts).toEqual([]);
    expect(isRefusalExhausted(result)).toBe(false);
  });

  it('is false for a refusal ladder the budget truncated short of the ceiling', async () => {
    const result = await provider(fakeQueue(['refused'])).submit(request(), budgetOf(2));

    expect(result.attempts).toHaveLength(2);
    expect(isRefusalExhausted(result)).toBe(false);
  });

  it('counts refusals in total, so a mixed sequence still reaches the ceiling', () => {
    // Amended contract §1 makes a ceiling a **total** within the cell, and §9
    // sets the flag when "the refusal ceiling was reached". So
    // refused/error/refused/error/refused has reached it — three refusals —
    // even though no three are consecutive. (Contract §8 still says
    // "consecutive"; that wording is stale and is reported, not chosen.)
    const attempt = (outcome: 'refused' | 'error') => ({
      outcome,
      bytes: null,
      billableUnits: null,
      ms: 1,
      error: 'x',
    });
    expect(
      isRefusalExhausted({
        attempts: [
          attempt('refused'),
          attempt('error'),
          attempt('refused'),
          attempt('error'),
          attempt('refused'),
        ],
      }),
    ).toBe(true);
    // Two refusals is short of the ceiling of 3 however they are arranged.
    expect(
      isRefusalExhausted({
        attempts: [attempt('refused'), attempt('error'), attempt('refused')],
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
      const url = typeof input === 'string' ? input : input.toString();
      if (!url.endsWith('/status')) {
        return queue.fetchImpl(input, init);
      }
      queue.calls.push({ url, method: 'GET', headers: {}, body: undefined });
      poll += 1;
      const entry = script[Math.min(poll, script.length - 1)] as ScriptedStatus;
      return new Response(JSON.stringify(entry.body), {
        status: entry.httpStatus ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    sleep: async () => {},
    pollIntervalMs: 0,
  });
}

describe('a failure after the generation has been billed', () => {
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
   * Contract §9 admits no exception: once a submit is accepted and a
   * `request_id` is returned, nothing in the status or result phase may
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
    [
      'a content-policy refusal',
      {
        status: 'COMPLETED',
        error: 'The content was flagged by a content checker.',
        error_type: 'content_policy_violation',
      },
      'refused' as const,
    ],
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
      // One poll: the failure terminates the cell rather than polling on.
      expect(statusPolls(queue)).toHaveLength(1);
    });
  });

  it('leaves refusalExhausted false for a refusal carried in a terminal body', async () => {
    // One recorded refusal is short of the ceiling of 3, so the key is not
    // marked exhausted and a later run retries it normally.
    const result = await withStatusBodies(fakeQueue(['ok']), [
      {
        body: {
          status: 'COMPLETED',
          error: 'The content was flagged by a content checker.',
          error_type: 'content_policy_violation',
        },
      },
    ]).submit(request(), budgetOf(99));

    expect(result.attempts).toHaveLength(1);
    expect(isRefusalExhausted(result)).toBe(false);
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
    const uploader = vi.fn(async () => 'https://v3b.fal.media/files/b/aaa/one.png');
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
