// What every verb receives, and the plumbing every verb shares: one GraphQL request, the
// fail-loud and refusal contracts, and resolution on demand.

import type { Flags } from './args.js';
import { RATE_LIMIT_SELECTION } from './board.js';
import { CostLedger, poolOf } from './budgets.js';
import {
  EXIT_CANNOT_RUN,
  EXIT_REFUSED,
  ghSaid,
  runGh,
  graphqlArgs,
  parseJson,
  type ExitCode,
  type GhResult,
  type GhRunner,
} from './gh.js';
import { Resolver } from './resolve.js';
import { loadSchema } from './schema/load.js';
import type { IssueSchema } from './schema/types.js';

export type Logger = (line?: string) => void;

export interface VerbContext {
  flags: Flags;
  /** Positional words after the verb — `schema`'s subcommand. Every other verb refuses them. */
  positionals: string[];
  /** The issue schema every vocabulary is read from; the organization and project come from it. */
  schema: IssueSchema;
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

/** What a caller may supply to build a `VerbContext`; everything has a working default. */
export interface VerbContextOptions {
  /** The verb's flags — `parseArgs(argv).flags`, or built directly. */
  flags?: Flags;
  positionals?: string[];
  /** The schema. Defaults to `loadSchema()` — the bundled `issue-schema.yaml`. */
  schema?: IssueSchema;
  /** The `gh` runner. Defaults to spawning the real `gh`. */
  gh?: GhRunner;
  log?: Logger;
  today?: () => string;
  cwd?: string;
}

/**
 * Build the context a verb function takes — the way a library consumer calls a verb.
 *
 * Every verb is `(context) => Promise<ExitCode>`. The resolver and the cost ledger are
 * created fresh here, one per context: resolution is once per context, and the ledger is the
 * spend of the calls made through it, readable afterwards (`context.ledger`).
 *
 * The organization and the project number are the SCHEMA's, not constants. Loading the
 * bundled schema throws `SchemaError` when it is invalid — a context built on a vocabulary
 * that did not load would act on nothing.
 */
export function createVerbContext(options: VerbContextOptions = {}): VerbContext {
  const schema = options.schema ?? loadSchema();
  const owner = schema.organization;
  const projectNumber = schema.project.number;
  return {
    flags: options.flags ?? {},
    positionals: options.positionals ?? [],
    schema,
    gh: options.gh ?? runGh,
    log: options.log ?? ((line = '') => console.log(line)),
    owner,
    projectNumber,
    today: options.today ?? (() => new Date().toISOString().slice(0, 10)),
    resolver: new Resolver(owner, projectNumber),
    ledger: new CostLedger(),
    cwd: options.cwd ?? process.cwd(),
  };
}

/** One entry of a GraphQL reply's `errors` array, reduced to what a report reads. */
export interface GraphqlError {
  message: string;
  /** The first `path` element: the root field or alias the error belongs to. */
  field: string | null;
  /** The whole `path` of the refused field, when GitHub gave one. */
  path?: (string | number)[];
  /** GitHub's error `type` — `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMITED`, … — when it gave one. */
  type?: string;
}

/**
 * One GraphQL request's outcome.
 *
 * `cause` is present on BOTH arms, and that is the point of it. GitHub refuses a mutation with
 * exit 1 and a reply that still parses — `data` with the refused field nulled, beside an
 * `errors` array — so a write that failed usually arrives as `ok: true`. `cause` carries
 * GitHub's messages and `gh`'s exit status whatever the arm, and is empty for a clean reply.
 */
export type GraphqlReply =
  | { ok: true; data: Record<string, unknown>; errors: GraphqlError[]; cause: string[] }
  | { ok: false; message: string[]; errors: GraphqlError[]; cause: string[] };

interface RateLimitReading {
  cost?: unknown;
  remaining?: unknown;
}

function readErrors(parsed: unknown): GraphqlError[] {
  const errors = (parsed as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errors)) return [];
  return errors.flatMap((entry: unknown) => {
    const message = (entry as { message?: unknown } | null)?.message;
    if (typeof message !== 'string') return [];
    const path = (entry as { path?: unknown }).path;
    const first = Array.isArray(path) ? (path as unknown[])[0] : undefined;
    const type = (entry as { type?: unknown }).type;
    return [
      {
        message,
        field: typeof first === 'string' ? first : null,
        ...(Array.isArray(path) ? { path: path as (string | number)[] } : {}),
        ...(typeof type === 'string' ? { type } : {}),
      },
    ];
  });
}

/**
 * Why a request did not do what it was sent to: GitHub's own messages, then `gh`'s exit status
 * and whatever of its stderr does not merely repeat them. Empty when the request succeeded.
 */
function causeOf(result: GhResult, errors: readonly GraphqlError[]): string[] {
  const reported = errors.map((error) => `  GitHub: ${error.message}`);
  if (result.code === 0 && result.spawnError === null) return reported;
  const said = ghSaid(result).filter(
    (line, index) => index === 0 || !errors.some((error) => line.includes(error.message)),
  );
  return [...reported, ...said];
}

/** GitHub's messages for one root field or alias of a reply. */
export function errorsFor(reply: GraphqlReply, field: string): string[] {
  return reply.errors.filter((error) => error.field === field).map((error) => error.message);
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
  const errors = readErrors(parsed);
  const cause = causeOf(result, errors);
  if (data === null || data === undefined || typeof data !== 'object') {
    return {
      ok: false,
      message: ['issues: the GitHub GraphQL API returned no data.', ...cause],
      errors,
      cause,
    };
  }
  return { ok: true, data: data as Record<string, unknown>, errors, cause };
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
  if (!answered.ok) return { ok: false, message: [...context.resolver.unreadable(), ...answered.cause] };
  context.resolver.absorb(answered.data);
  return context.resolver.loaded ? { ok: true } : { ok: false, message: context.resolver.unreadable() };
}

/**
 * The two footers `failLoud` can print, keyed by what `item` holds. `item` names the caller's
 * work in full so the human can finish it by hand — an issue's text, or an apply plan's
 * creations — and the wording must fit which one it is.
 */
const FAIL_LOUD_FOOTERS = {
  item: {
    none: ['Nothing was written, and nothing was saved locally. The item text follows so you', 'can file it by hand:'],
    partialIntro: 'Some of this WAS written, and nothing was saved locally:',
    partialOutro: [
      'Do not file or capture this item again — that duplicates what landed above. Finish',
      'only what is missing. The item text follows for reference:',
    ],
  },
  creation: {
    none: ['Nothing was created, and nothing was saved locally. The creations below did not land —', 'make them by hand:'],
    partialIntro: 'Some of this WAS written, and nothing was saved locally:',
    partialOutro: [
      'Do not repeat what already landed above — that duplicates it. Finish only what is',
      'missing. The creations below follow for reference:',
    ],
  },
} as const;

/**
 * The fail-loud contract: say what could not be done, then echo the item text in full so
 * the human can finish it by hand. NOTHING is written to disk on this path — a local fallback
 * is how a second backlog gets recreated.
 *
 * `written` names the writes that LANDED before the failure, one line each. A site that has
 * written anything must pass them: "nothing was written, file it by hand" after `capture` has
 * created the issue is an instruction to file it twice. With `written` empty the footer is the
 * original one, because there it is true.
 *
 * `subject` picks the footer's wording: `'item'` (default) for an issue's text, `'creation'`
 * for `schema apply`'s labels and fields, which are made by hand, not filed or captured.
 */
export function failLoud({
  log,
  message,
  item,
  written = [],
  subject = 'item',
}: {
  log: Logger;
  message: readonly string[];
  item: readonly string[];
  written?: readonly string[];
  subject?: keyof typeof FAIL_LOUD_FOOTERS;
}): ExitCode {
  for (const line of message) log(line);
  log('');
  const footer = FAIL_LOUD_FOOTERS[subject];
  if (written.length === 0) {
    for (const line of footer.none) log(line);
  } else {
    log(footer.partialIntro);
    for (const line of written) log(`  - ${line}`);
    for (const line of footer.partialOutro) log(line);
  }
  log('');
  for (const line of item) log(`  ${line}`);
  return EXIT_CANNOT_RUN;
}

export function refuse({ log, lines }: { log: Logger; lines: readonly string[] }): ExitCode {
  for (const line of lines) log(line);
  return EXIT_REFUSED;
}
