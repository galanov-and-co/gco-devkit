// An image job's cost (D17): the units its result bills, `x-fal-billable-units`, times the endpoint's unit price
// from fal's pricing API, `GET https://api.fal.ai/v1/models/pricing?endpoint_id=<endpoint>`, which an ordinary key
// may read (probes/fal-live-report.md A6). The price is read once per endpoint and kept on the provider instance,
// which one agent makes for its one key; a read that gives no USD price is not kept, so the next job asks again.
import type { Cost } from '../../contracts.js';

const PRICING_URL = 'https://api.fal.ai/v1/models/pricing';

/** One keyed `GET`, answering the reply's parsed JSON body, or `undefined` for any reply that is not 2xx JSON. */
export type PricingGet = (url: string) => Promise<unknown>;

export interface Pricing {
  /** The cost of a job on `endpoint` that billed `units` (the header's text, or `null` when the reply had none). */
  cost(endpoint: string, units: string | null, get: PricingGet): Promise<Cost>;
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

export function createPricing(): Pricing {
  /** Each endpoint's price, or the read of it in flight, so two jobs read at once share one request. */
  const prices = new Map<string, Promise<number | undefined>>();
  const priceOf = (endpoint: string, get: PricingGet): Promise<number | undefined> => {
    const known = prices.get(endpoint);
    if (known !== undefined) return known;
    const read = get(`${PRICING_URL}?endpoint_id=${encodeURIComponent(endpoint)}`)
      .then(
        (body) => priceIn(body, endpoint),
        () => undefined,
      )
      .then((price) => {
        if (price === undefined) prices.delete(endpoint);
        return price;
      });
    prices.set(endpoint, read);
    return read;
  };
  return {
    async cost(endpoint, units, get) {
      const billed = units === null || units.trim() === '' ? undefined : amount(Number(units));
      if (billed === undefined) return UNKNOWN;
      const price = await priceOf(endpoint, get);
      return price === undefined ? UNKNOWN : { usd: billed * price, source: 'estimated' };
    },
  };
}
