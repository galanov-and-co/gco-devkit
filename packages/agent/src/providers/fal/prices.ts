// fal's prices for the models reached through its text endpoint, in USD per million tokens: what an attempt is
// estimated at when fal's stream states no figure for it (decision 22, D17 R1). An attempt fal states a figure for
// carries that figure, and this file is not read for it.
//
// fal publishes no price per model. Its pages for the endpoint say only "You will be charged based on the number of
// input and output tokens" (https://fal.ai/models/openrouter/router/openai/v1/chat/completions and
// https://fal.ai/models/openrouter/router), https://fal.ai/pricing lists no text model, and the pricing API answers
// one unit price for the whole endpoint (0.01 USD a unit); all four read 2026-10-13. So each rate here is solved from
// fal's own figures: the `usage.cost` beside the token counts in fal's replies to calls of that model. `source` is
// the endpoint whose replies stated them, `read` the day of those calls, and `evidence` the calls: the repository
// path that keeps them, or else what they were, with their counts and figures in the comment on the entry. A rate no
// call isolated is left out, and an attempt that needs it is `unknown`.
//
// Upkeep: a price fal changes shows as a `reported` cost that the rates here no longer reproduce. Add a model, or
// correct one, from fal's figures for it, with the day they were read. Image jobs are not priced here: `pricing.ts`.
import type { TokenPrice } from '../../contracts.js';

/** A model's price with where it was read. */
export interface SourcedPrice extends TokenPrice {
  /** Where fal stated the figures the rates are solved from. */
  readonly source: string;
  /** The day those figures were read, ISO 8601. */
  readonly read: string;
  /** The calls that hold them: a path from the repository root, or a description of calls kept nowhere in it. */
  readonly evidence: string;
}

const CHAT = 'https://fal.run/openrouter/router/openai/v1/chat/completions';

export const PRICES: Readonly<Record<string, SourcedPrice>> = {
  // 35 replies of 2026-10-05, each figure equal to 0.05 × input + 0.4 × output per million; none read or wrote a
  // cache, so neither cache rate is known.
  'openai/gpt-5-nano': {
    input: 0.05,
    output: 0.4,
    source: CHAT,
    read: '2026-10-05',
    evidence: 'the usage chunks of packages/agent-pi/tests/contract/recordings/pi/*.json',
  },
  // Six replies of 2026-10-12 to one question about one picture: 532 input and 33 output tokens at 0.002788 USD and
  // 3 input, 3,865 cache-write and 33 output tokens at 0.019997 USD give 4, 20 and 5; 3 input, 3,865 cache-read and
  // 1,069 output tokens at 0.022938 USD give 0.4. Twice Pi's catalog, which holds 2, 10, 2.5 and 0.2.
  'openai/gpt-5.6-sol': {
    input: 4,
    output: 20,
    cacheRead: 0.4,
    cacheWrite: 5,
    source: CHAT,
    read: '2026-10-12',
    evidence:
      'six calls of one question about one picture, their counts and figures above; kept nowhere in this repository',
  },
};
