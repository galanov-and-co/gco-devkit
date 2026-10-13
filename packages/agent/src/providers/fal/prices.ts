// The prices of the models reached through fal's text endpoint, in USD per million tokens: what an attempt is
// estimated at when fal's stream states no figure for it (decision 22, D17 R1). An attempt fal states a figure for
// carries that figure, and this file is not read for it.
//
// fal's text endpoint is a proxy to OpenRouter, and fal publishes no price per model: its pages for the endpoint
// (https://fal.ai/models/openrouter/router) and https://fal.ai/pricing name none, read 2026-10-13. So each entry
// holds the rates OpenRouter publishes for the model: `listed`, with `source`, the model's page on openrouter.ai,
// and `read`, the day they were read. The same figures are in the public list at
// https://openrouter.ai/api/v1/models, under the model's `pricing`, in USD per token: `prompt`, `completion`,
// `input_cache_read` and `input_cache_write`. A rate OpenRouter does not list is left out, and an attempt that
// needs it is `unknown`.
//
// A listed rate may be a discounted one that fal does not pass on. Where the `usage.cost` fal states for a model
// differs from the listed rates, the entry carries a `correction`: the `factor` fal's figures are of the listed
// rates, the day those figures were read, and the calls that show it, with their token counts and figures. The
// comment on the entry says why, where that is known. A correction is one model's: fal bills some other models
// whose listing is discounted at the listed rate, so a discount alone does not mean a correction. An attempt is
// estimated at the listed rate times the factor: `PRICES`.
//
// OpenRouter lists a second set of rates for some models on a prompt over a size it names (272,000 tokens for
// `openai/gpt-5.6-sol`). That set is not modelled: a prompt that large is estimated at the rates here, which is not
// that set's price, and the estimate may be under what fal charges for it. No call shows what fal charges there.
//
// Upkeep: a `reported` cost that the listed rate times the factor no longer reproduces means the entry, or its
// correction, is stale, or that the listed rate is a discounted one fal does not pass on: read the model's rates
// again at its `source`, and solve the factor again from fal's figures. To add a model, enter its listed rates with
// the page and the day, then compare them with the `usage.cost` of fal's replies to calls of it, and add a
// correction where they differ. Image jobs are not priced here: `pricing.ts`.
import type { TokenPrice } from '../../contracts.js';

/** What fal's figures for a model are of the rates OpenRouter lists for it. */
export interface Correction {
  /** fal's rate over the listed rate, the same for every rate of the model. */
  readonly factor: number;
  /** The day fal's figures were read, ISO 8601. */
  readonly read: string;
  /** The calls that show the factor, with their token counts and the figures fal stated. */
  readonly evidence: string;
}

/** A model's listed price with where it was read, and its correction where fal charges otherwise. */
export interface SourcedPrice {
  /** The rates OpenRouter lists for the model. */
  readonly listed: TokenPrice;
  /** The page on openrouter.ai that lists them. */
  readonly source: string;
  /** The day they were read, ISO 8601. */
  readonly read: string;
  readonly correction?: Correction;
}

export const LISTED: Readonly<Record<string, SourcedPrice>> = {
  // No correction: the 35 replies of 2026-10-05 kept in packages/agent-pi/tests/contract/recordings/pi/*.json each
  // state a figure equal to 0.05 × input + 0.4 × output per million. None of them read a cache, so the cache-read
  // rate is OpenRouter's listed one, which fal's figures neither confirm nor contradict. OpenRouter lists no
  // cache-write rate for the model.
  'openai/gpt-5-nano': {
    listed: { input: 0.05, output: 0.4, cacheRead: 0.005 },
    source: 'https://openrouter.ai/openai/gpt-5-nano',
    read: '2026-10-13',
  },
  // The listed rates are a discounted price: OpenRouter's listing of the model's endpoints
  // (https://openrouter.ai/api/v1/models/openai/gpt-5.6-sol/endpoints, read 2026-10-13) gives the OpenAI route
  // `discount: 0.5`. fal bills the price before the discount: its replies of 2026-10-13, served by OpenAI on the
  // default service tier, state 941 input and 5 output tokens at 0.003864 USD and 23 input and 83 output tokens at
  // 0.001752 USD, which is 4 and 20.
  'openai/gpt-5.6-sol': {
    listed: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
    source: 'https://openrouter.ai/openai/gpt-5.6-sol',
    read: '2026-10-13',
    correction: {
      factor: 2,
      read: '2026-10-12',
      evidence:
        'six replies to one question about one picture, kept nowhere in this repository: 532 input and 33 output ' +
        'tokens at 0.002788 USD, and 3 input, 3,865 cache-write and 33 output tokens at 0.019997 USD, give 4, 20 ' +
        'and 5; 3 input, 3,865 cache-read and 1,069 output tokens at 0.022938 USD give 0.4',
    },
  },
};

/** What an attempt is estimated at: each model's listed rates times its correction's factor. */
function charged({ listed, correction }: SourcedPrice): TokenPrice {
  const factor = correction?.factor ?? 1;
  return {
    input: listed.input * factor,
    output: listed.output * factor,
    ...(listed.cacheRead !== undefined && { cacheRead: listed.cacheRead * factor }),
    ...(listed.cacheWrite !== undefined && { cacheWrite: listed.cacheWrite * factor }),
  };
}

export const PRICES: Readonly<Record<string, TokenPrice>> = Object.fromEntries(
  Object.entries(LISTED).map(([model, entry]) => [model, charged(entry)]),
);
