// What every verb receives, and the plumbing every verb shares: one GraphQL request, the
// fail-loud and refusal contracts, and resolution on demand.

import type { Flags } from './args.js';
import { CostLedger, poolOf } from './budgets.js';
import {
  EXIT_CANNOT_RUN,
  EXIT_REFUSED,
  ghSaid,
  graphqlArgs,
  parseJson,
  type ExitCode,
  type GhRunner,
} from './gh.js';
import { RATE_LIMIT_SELECTION } from './board.js';
import { Resolver } from './resolve.js';

export type Logger = (line?: string) => void;

export interface VerbContext {
  flags: Flags;
  gh: GhRunner;
  log: Logger;
  owner: string;
  projectNumber: number;
  /** Today's date, `YYYY-MM-DD` — injected so a test pins the `Groomed` stamp. */
  today: () => string;
  resolver: Resolver;
  ledger: CostLedger;
  /** The directory whose `package.json` `install-scripts` reads and writes. */
  cwd: string;
}

export type GraphqlReply = { ok: true; data: Record<string, unknown> } | { ok: false; message: string[] };

interface RateLimitReading {
  cost?: unknown;
  remaining?: unknown;
}

/**
 * Run one GraphQL request and hand back its `data`, TOLERATING PARTIAL FAILURE.
 *
 * `gh api graphql` exits non-zero whenever the response carries an `errors` array, even when
 * `data` alongside it is populated — verified against a live `pullRequest(number:)` probe on
 * an issue number, which returns `{ data: {...}, errors: [...] }` and exit 1. So the exit
 * code alone is not the signal: stdout is parsed either way, and a reply is a failure only
 * when there is no usable `data` in it. Callers decide what a null branch of that data means.
 *
 * Every request is recorded in the ledger with whatever `rateLimit` it carried. A mutation
 * carries none — `rateLimit` is a `Query` field — and is recorded with an unreported cost.
 */
export async function runGraphql({
  context,
  query,
  variables,
}: {
  context: VerbContext;
  query: string;
  variables?: Record<string, string>;
}): Promise<GraphqlReply> {
  const args = graphqlArgs({ query, ...(variables === undefined ? {} : { variables }) });
  const result = await context.gh({ args });
  const parsed = parseJson(result.stdout) as { data?: unknown } | null;
  const data = parsed?.data;
  const reading = (data as { rateLimit?: RateLimitReading } | null | undefined)?.rateLimit;
  context.ledger.record({
    pool: poolOf(args),
    cost: typeof reading?.cost === 'number' ? reading.cost : null,
    remaining: typeof reading?.remaining === 'number' ? reading.remaining : null,
  });
  if (data === null || data === undefined || typeof data !== 'object') {
    return {
      ok: false,
      message: ['issues: the GitHub GraphQL API returned no data.', ...ghSaid(result)],
    };
  }
  return { ok: true, data: data as Record<string, unknown> };
}

/**
 * Make sure the resolver has its snapshot, issuing the resolution request on its own only
 * when no earlier request of this process carried it.
 */
export async function ensureResolved(
  context: VerbContext,
): Promise<{ ok: true } | { ok: false; message: string[] }> {
  if (context.resolver.loaded) return { ok: true };
  const answered = await runGraphql({
    context,
    query: `query { ${context.resolver.selection()} ${RATE_LIMIT_SELECTION} }`,
  });
  if (!answered.ok) return { ok: false, message: [...context.resolver.unreadable(), ...answered.message.slice(1)] };
  context.resolver.absorb(answered.data);
  return context.resolver.loaded ? { ok: true } : { ok: false, message: context.resolver.unreadable() };
}

/**
 * The fail-loud contract: say what could not be done, then echo the item text in full so
 * the human can file it by hand. NOTHING is written to disk on this path — a local fallback
 * is how a second backlog gets recreated.
 */
export function failLoud({
  log,
  message,
  item,
}: {
  log: Logger;
  message: readonly string[];
  item: readonly string[];
}): ExitCode {
  for (const line of message) log(line);
  log('');
  log('Nothing was written, and nothing was saved locally. The item text follows so you');
  log('can file it by hand:');
  log('');
  for (const line of item) log(`  ${line}`);
  return EXIT_CANNOT_RUN;
}

export function refuse({ log, lines }: { log: Logger; lines: readonly string[] }): ExitCode {
  for (const line of lines) log(line);
  return EXIT_REFUSED;
}
