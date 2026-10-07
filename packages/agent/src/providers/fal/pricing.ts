// An image job's cost (D17): the units its ending reply bills, `x-fal-billable-units`, times the endpoint's unit
// price from fal's pricing API, `GET https://api.fal.ai/v1/models/pricing?endpoint_id=<endpoint>`, which an
// ordinary key may read (probes/fal-live-report.md A6). The price is read once per endpoint and kept on the provider
// instance, which one agent makes for its one key; a read that gives no USD price is not kept, so the next job asks
// again.
import type { Cost } from '../../contracts.js';

const PRICING_URL = 'https://api.fal.ai/v1/models/pricing';

/**
 * One keyed `GET`, answering the reply's parsed JSON body, or `undefined` for any reply that is not 2xx JSON. It
 * ends with `signal`.
 */
export type PricingGet = (url: string, signal: AbortSignal) => Promise<unknown>;

/** What a job's ending reply bills: the endpoint and the header's text, `null` when the reply had none. */
export interface Billed {
  readonly endpoint: string;
  readonly units: string | null;
}

export interface Pricing {
  /**
   * The cost of a job on `endpoint` that billed `units` (the header's text, or `null` when the reply had none). An
   * abort of `signal` rejects with its reason; the read it waited on goes on for any other job waiting on it.
   */
  cost(billed: Billed, get: PricingGet, signal?: AbortSignal): Promise<Cost>;
}

const UNKNOWN: Cost = { source: 'unknown' };

const amount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

/** The endpoint's unit price in USD from a pricing reply, `{ prices: [{ endpoint_id, unit_price, currency }] }`. */
function priceIn(body: unknown, endpoint: string): number | undefined {
  const prices = (body as { prices?: unknown } | null | undefined)?.prices;
  if (!Array.isArray(prices)) return undefined;
  for (const price of prices as (Record<string, unknown> | null)[]) {
    if (price?.['endpoint_id'] !== endpoint || price['currency'] !== 'USD') continue;
    return amount(price['unit_price']);
  }
  return undefined;
}

/** A price read in flight, with the jobs waiting on it. */
interface Reading {
  readonly price: Promise<number | undefined>;
  readonly ender: AbortController;
  waiting: number;
}

/** `work`, or a rejection with the reason of `signal` when that aborts first. */
function orAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work;
  return new Promise<T>((resolve, reject) => {
    const aborted = (): void => reject(signal.reason as Error);
    if (signal.aborted) {
      aborted();
      return;
    }
    signal.addEventListener('abort', aborted, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
  });
}

export function createPricing(): Pricing {
  /** Each endpoint's price, once read. */
  const prices = new Map<string, number>();
  /** Each endpoint's read in flight, so two jobs read at once share one request. */
  const readings = new Map<string, Reading>();

  const begin = (endpoint: string, get: PricingGet): Reading => {
    const ender = new AbortController();
    const price = get(`${PRICING_URL}?endpoint_id=${encodeURIComponent(endpoint)}`, ender.signal)
      .then(
        (body) => priceIn(body, endpoint),
        () => undefined,
      )
      .then((read) => {
        if (readings.get(endpoint) === reading) readings.delete(endpoint);
        // A read its last job left is not kept, whatever it answered.
        if (read !== undefined && !ender.signal.aborted) prices.set(endpoint, read);
        return read;
      });
    const reading: Reading = { price, ender, waiting: 0 };
    readings.set(endpoint, reading);
    return reading;
  };

  return {
    async cost({ endpoint, units }, get, signal) {
      const billed = units === null || units.trim() === '' ? undefined : amount(Number(units));
      if (billed === undefined) return UNKNOWN;
      // Nothing billed costs nothing at any price: none is read for it.
      if (billed === 0) return { usd: 0, source: 'estimated' };
      signal?.throwIfAborted();
      let price = prices.get(endpoint);
      if (price === undefined) {
        const reading = readings.get(endpoint) ?? begin(endpoint, get);
        reading.waiting += 1;
        try {
          price = await orAborted(reading.price, signal);
        } finally {
          reading.waiting -= 1;
          // The last job to leave a read still in flight ends it: no request outlives every job that wanted it.
          if (reading.waiting === 0 && readings.get(endpoint) === reading) {
            readings.delete(endpoint);
            reading.ender.abort(signal?.reason);
          }
        }
      }
      return price === undefined ? UNKNOWN : { usd: billed * price, source: 'estimated' };
    },
  };
}
