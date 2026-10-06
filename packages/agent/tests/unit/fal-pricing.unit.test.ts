// An image job's cost (src/providers/fal/pricing.ts): the units the result bills, `x-fal-billable-units`, times the
// endpoint's unit price from fal's pricing API, read once per endpoint on a provider instance. The pricing replies
// are the two the live probe captured (tests/fixtures/fal/probe.json, from A5-account-1.json).
import { describe, expect, it } from 'vitest';

import type { Cost, MediaJob } from '../../src/contracts.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import {
  ENDPOINT,
  JOB,
  bare,
  falDouble,
  probe,
  resultAt,
  type Frame,
  type Script,
} from '../fake/fal-queue.js';

const OPENROUTER = 'openrouter/router/openai/v1/chat/completions';
const PRICING = 'https://api.fal.ai/v1/models/pricing?endpoint_id=';

async function costOn(
  provider: ReturnType<typeof createFalMedia>,
  job: MediaJob = JOB,
  apiKey = 'key-one',
): Promise<Cost> {
  const result = await provider.result({ apiKey }, job);
  if (!result.read) throw new Error('the result was not read');
  return result.cost;
}

const costOf = (script: Script, job?: MediaJob): Promise<Cost> =>
  costOn(createFalMedia({ fetch: falDouble(script).fetch }), job);

const priced = (price: Record<string, unknown>): Frame => ({
  ...probe.pricingSunburstEdit,
  body: { prices: [{ endpoint_id: ENDPOINT, unit: 'units', ...price }], has_more: false },
});
const withUnits = (units: string | undefined): Frame => {
  const headers = Object.fromEntries(
    Object.entries(resultAt().headers).filter(([name]) => name !== 'x-fal-billable-units'),
  );
  return {
    ...resultAt(),
    headers: units === undefined ? headers : { ...headers, 'x-fal-billable-units': units },
  };
};

describe('an image job’s cost', () => {
  it('is the billed units times the unit price: 0.0053 units at 1 USD', async () => {
    expect(await costOf({})).toEqual({ usd: 0.0053, source: 'estimated' });
  });

  it('is not the units themselves: 0.0053 units at the captured 0.01 USD are 0.000053 USD', async () => {
    const cost = await costOf(
      { pricing: [probe.pricingOpenrouter] },
      { ...JOB, endpoint: OPENROUTER },
    );
    expect(cost.source).toBe('estimated');
    expect(cost.usd).toBeCloseTo(0.000053, 9);
  });

  it('asks for the job’s endpoint, with the key', async () => {
    const double = falDouble();
    await costOn(createFalMedia({ fetch: double.fetch }));
    expect(double.of('pricing').map((request) => [request.method, request.url])).toEqual([
      ['GET', `${PRICING}openai%2Fgpt-image-2.5%2Fsunburst%2Fedit`],
    ]);
    expect(double.of('pricing')[0]?.headers).toEqual({
      accept: 'application/json',
      authorization: 'Key key-one',
    });
  });

  it('two jobs on one endpoint on one provider make one pricing GET', async () => {
    const double = falDouble();
    const provider = createFalMedia({ fetch: double.fetch });
    expect(await costOn(provider)).toEqual({ usd: 0.0053, source: 'estimated' });
    expect(await costOn(provider)).toEqual({ usd: 0.0053, source: 'estimated' });
    expect(double.of('result')).toHaveLength(2);
    expect(double.of('pricing')).toHaveLength(1);
  });

  it('two jobs read at once on one endpoint make one pricing GET', async () => {
    const double = falDouble();
    const provider = createFalMedia({ fetch: double.fetch });
    await Promise.all([costOn(provider), costOn(provider)]);
    expect(double.of('pricing')).toHaveLength(1);
  });

  it('a second endpoint on the same provider has its own price', async () => {
    const double = falDouble({ pricing: [probe.pricingSunburstEdit, probe.pricingOpenrouter] });
    const provider = createFalMedia({ fetch: double.fetch });
    await costOn(provider);
    const other = await costOn(provider, { ...JOB, endpoint: OPENROUTER });
    expect(other.usd).toBeCloseTo(0.000053, 9);
    expect(double.of('pricing')).toHaveLength(2);
  });

  it('two providers, the second made after the first has a price, make two GETs, each with its own key', async () => {
    const double = falDouble();
    await costOn(createFalMedia({ fetch: double.fetch }), JOB, 'key-one');
    await costOn(createFalMedia({ fetch: double.fetch }), JOB, 'key-two');
    expect(double.of('pricing').map((request) => request.headers['authorization'])).toEqual([
      'Key key-one',
      'Key key-two',
    ]);
  });

  it.each([
    ['no billable-units header', { result: [withUnits(undefined)] }],
    ['a billable-units header that is no number', { result: [withUnits('many')] }],
    ['a negative billable-units header', { result: [withUnits('-1')] }],
    ['a pricing call answered 503', { pricing: [bare(503)] }],
    [
      'a pricing call answered 403',
      { pricing: [{ status: 403, headers: {}, body: { error: {} } }] },
    ],
    ['a pricing call that fails at the connection', { pricing: ['throw'] }],
    ['a price in another currency', { pricing: [priced({ unit_price: 1, currency: 'EUR' })] }],
    ['a price with no currency', { pricing: [priced({ unit_price: 1 })] }],
    ['a price that is no number', { pricing: [priced({ unit_price: '1', currency: 'USD' })] }],
    ['a negative price', { pricing: [priced({ unit_price: -1, currency: 'USD' })] }],
    ['a price for another endpoint only', { pricing: [probe.pricingOpenrouter] }],
    ['a pricing reply with no prices', { pricing: [{ ...probe.pricingSunburstEdit, body: {} }] }],
  ] as [string, Script][])('%s gives unknown, never 0', async (_, script) => {
    expect(await costOf(script)).toEqual({ source: 'unknown' });
  });

  it('with no billable units, no pricing call is made', async () => {
    const double = falDouble({ result: [withUnits(undefined)] });
    await costOn(createFalMedia({ fetch: double.fetch }));
    expect(double.of('pricing')).toEqual([]);
  });

  it.each([
    ['fails', bare(503)],
    ['names another currency', priced({ unit_price: 1, currency: 'EUR' })],
  ] as [string, Frame][])(
    'a pricing call that %s is not cached: the next job asks again and is estimated',
    async (_, first) => {
      const double = falDouble({ pricing: [first, probe.pricingSunburstEdit] });
      const provider = createFalMedia({ fetch: double.fetch });
      expect(await costOn(provider)).toEqual({ source: 'unknown' });
      expect(await costOn(provider)).toEqual({ usd: 0.0053, source: 'estimated' });
      expect(await costOn(provider)).toEqual({ usd: 0.0053, source: 'estimated' });
      expect(double.of('pricing')).toHaveLength(2);
    },
  );
});
