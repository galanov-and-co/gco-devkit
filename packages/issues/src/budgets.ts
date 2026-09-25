// The per-verb, per-pool call budget, and the ledger that records what a run spent.
//
// THREE POOLS, and they are not interchangeable (proposal §8):
//
// - `graphql` — 5 000 points an hour, shared by every PAT-backed caller of the token.
// - `search`  — 30 requests a minute, separate. A GraphQL `search()` draws on it exactly as
//   `gh search issues` does, so `capture`'s dedupe keeps its pool accounting (D6).
// - `cli`     — any `gh` invocation that is not `gh api graphql`: `gh project …`, `gh issue …`,
//   `gh search …`. Its cost is invisible to `rateLimit`, so every verb's budget for it is
//   ZERO unless a measurement recorded beside the call shows that subcommand is the cheaper
//   path for that verb (D6, proposal §13 row 8). None survives the port: see MEASUREMENTS.
//
// THE BUDGET IS THE ARBITER, not the tool's name. `tests/budgets.unit.test.ts` counts what
// the injected `gh` receives, per pool, on every verb's most expensive path, and fails the
// verb that exceeds what is declared here. A future board read therefore fails CI instead
// of surfacing as a rate-limit incident.

export const POOLS = ['graphql', 'search', 'cli'] as const;
export type Pool = (typeof POOLS)[number];

/**
 * Which pool one `gh` argument vector draws on.
 *
 * `search(` is matched on the request's own query document, never on a variable: the
 * dedupe search's text is user-supplied and could contain anything.
 */
export function poolOf(args: readonly string[]): Pool {
  if (args[0] !== 'api' || args[1] !== 'graphql') return 'cli';
  const query = args.find((arg) => arg.startsWith('query=')) ?? '';
  return /\bsearch\(/.test(query) ? 'search' : 'graphql';
}

/**
 * A verb's declared ceiling.
 *
 * `fixed` covers every call the verb makes regardless of board size, on its most expensive
 * path. Two verbs also read the board, and a board read is sized by the board, not the
 * verb — so those two are declared PER PAGE and PER BATCH, and the test sizes the fixture:
 *
 * - `scanPages` — `true` when the verb pages the board (100 items a page). The measured
 *   board is 8 pages (762 live items, 2026-09-16). This budget counts CALLS, so a page is one
 *   whatever it costs; the 2 points a page now costs are the scan floor's business, not this
 *   ceiling's.
 * - `perBatch`  — `true` when the verb issues aliased requests of up to 50 (a rationale
 *   read, a promotion batch): ⌈N/50⌉ of them. `perBatchCalls` is how many requests each batch
 *   costs — 1 unless the verb also reads something per batch, as the migration copy does.
 * - `searchPages` — `true` when the verb PAGES a search (100 results a page), which draws on
 *   the `search` pool rather than the GraphQL one. `set --priority`'s band print does: the
 *   measured bands run to 212 items (P2, 2026-09-15), so a band is not one request.
 */
export interface VerbBudget {
  fixed: Record<Pool, number>;
  scanPages: boolean;
  perBatch: boolean;
  perBatchCalls: number;
  searchPages: boolean;
}

function budget(
  fixed: Partial<Record<Pool, number>>,
  shape: { scanPages?: boolean; perBatch?: boolean; perBatchCalls?: number; searchPages?: boolean } = {},
): VerbBudget {
  return {
    fixed: { graphql: fixed.graphql ?? 0, search: fixed.search ?? 0, cli: fixed.cli ?? 0 },
    scanPages: shape.scanPages ?? false,
    perBatch: shape.perBatch ?? false,
    perBatchCalls: shape.perBatchCalls ?? 1,
    searchPages: shape.searchPages ?? false,
  };
}

/**
 * The declared budgets. Each `graphql` figure is the worst path, counted call by call:
 *
 * - `capture` — repository + resolver lookup, `createIssue`, `addProjectV2ItemById`, the
 *   `Status` write, and the `Priority` write that only `--priority … --incident` makes;
 *   plus the one dedupe `search`.
 * - `set` — the item + resolver read (or it and the pull-request probe on the refusal
 *   path), `Effort`, `Priority`, `Groomed`, the label removal and the rationale comment;
 *   plus the batched rationale reads. **NO BOARD SCAN since plan step 4.5**: with the
 *   ordering field on the issue the band is read by one `field.priority:"…"` Search, paged,
 *   which is why `set` is the one interactive verb carrying a `search` figure besides
 *   `capture` — ~1 point where the whole-board scan it replaced measured 16 (2026-09-16,
 *   proposal §8 rule 4).
 * - `park` / `reject` — the item read, `Groomed`, the label removal, the comment, and the
 *   `Watch` write or the close.
 * - `start` — the item read and the `Status` write.
 * - `ready` — `--issue`: the item read and the write. `--all`: the resolver read that
 *   also answers the scan floor, the board pages, and ⌈N/50⌉ aliased promotions.
 * - `log` — the issue-id read and the comment.
 * - `add` — the item read (or it and the pull-request probe), the add, and the `Status` seed.
 * - `link` — the one query that reads both ends, their board membership and the resolver;
 *   an add and a seed for each end that is off the board; `addSubIssue`.
 * - `list` — whichever read `query()` chooses: the board pages, or up to ten search pages
 *   (search answers at most 1 000 results, 100 a page), never both.
 * - `migrate` — the one-off value copy (plan step 4.9). No fixed cost and no board read: it
 *   is ⌈N/20⌉ batches (`COPY_BATCH_SIZE`), each one mutation plus the `rateLimit` read that
 *   paces it from the second batch on — so at most TWO requests a batch, which is what
 *   `perBatchCalls` records. 1 319 writes is 66 batches, 131 requests under a ceiling of 132.
 *   It is budgeted like every other path so that adding a per-write read here fails CI rather
 *   than quietly doubling a run that has no undo — `migrate.unit.test.ts` holds that assertion.
 * - `install-scripts` — no `gh` call at all.
 * - `schema` — the organization read, the project's fields read and its workflows read (two
 *   requests, galanov-and-co/gco-devkit#577), the repositories read and the Renovate presets
 *   read; plus, for `apply --apply`, ⌈N/50⌉ aliased creations, and for `verify`, a page per
 *   100 project items (`scanPages`) and ⌈D/50⌉ aliased timeline reads for D drifted items
 *   (`batches`).
 */
export const BUDGETS = {
  capture: budget({ graphql: 5, search: 1 }),
  set: budget({ graphql: 6 }, { perBatch: true, searchPages: true }),
  park: budget({ graphql: 5 }),
  reject: budget({ graphql: 5 }),
  start: budget({ graphql: 2 }),
  ready: budget({ graphql: 2 }, { scanPages: true, perBatch: true }),
  log: budget({ graphql: 2 }),
  add: budget({ graphql: 3 }),
  link: budget({ graphql: 6 }),
  list: budget({ search: 10 }, { scanPages: true }),
  migrate: budget({}, { perBatch: true, perBatchCalls: 2 }),
  'install-scripts': budget({}),
  schema: budget({ graphql: 5 }, { scanPages: true, perBatch: true }),
} as const satisfies Record<string, VerbBudget>;

export type BudgetedVerb = keyof typeof BUDGETS;

/** The ceiling for one pool, given how large the board, the batch and the search are. */
export function allowance({
  verb,
  pool,
  boardPages = 0,
  batches = 0,
  searchPages = 0,
}: {
  verb: BudgetedVerb;
  pool: Pool;
  boardPages?: number;
  batches?: number;
  /** Pages of 100 the verb's own search returns. */
  searchPages?: number;
}): number {
  const declared = BUDGETS[verb];
  const variable =
    pool === 'graphql'
      ? (declared.scanPages ? boardPages : 0) + (declared.perBatch ? batches * declared.perBatchCalls : 0)
      : pool === 'search'
        ? declared.searchPages
          ? searchPages
          : 0
        : 0;
  return declared.fixed[pool] + variable;
}

/**
 * The GraphQL points a board scan must have in hand before it starts.
 *
 * A scan page costs **2 points** since plan step 4.4 put `issueFieldValues` in the content
 * selection — measured 2026-09-16 on the same page with that selection as the only variable,
 * 1 point without and 2 with — and a scan is capped at `SCAN_PAGE_LIMIT` (50) pages. So the
 * worst case a scan can cost is 100 points, and THE FLOOR NO LONGER CARRIES HEADROOM: it is
 * now exactly the worst case rather than twice it.
 *
 * 100 still holds, and deliberately. The cap is a runaway-cursor guard, not a board size:
 * measured 2026-09-16, `issues list --role startable --verbose` reported **16 points over 8
 * requests** against a board of 762 items, so a real scan costs 16 points and a floor of 100
 * leaves it 84 in hand. Raising the floor to 200 would refuse scans that cost 16 whenever the
 * shared pool — the one PAT-backed CI jobs draw on too — dipped below 200, which trades a
 * rare bad outcome for a frequent one. What changed is the margin, and it is recorded here so
 * the next person to add a selection knows the headroom is already spent. Re-measure with
 * `--verbose`: the run prints its own cost and what the pool had left.
 */
export const SCAN_FLOOR_POINTS = 100;

/**
 * Why no `gh project` subcommand survives, measured 2026-09-15 by bracketing each call with
 * `rateLimit { remaining }` reads (a bare `rateLimit` read measured a delta of 0):
 *
 * | Call | Points |
 * |---|---|
 * | `gh project view 6 --format json` | 2 |
 * | `gh project field-list 6 --format json --limit 100` | 102 |
 * | `gh api graphql` resolver: project fields + organization issue fields + issue types, one request | 1 |
 *
 * `gh project item-add` and `gh project item-edit` are writes and were not measured — a
 * measurement that mutates the board is not one this port may take — so they carry no
 * measurement and therefore no exemption: both are `gh api graphql` mutations.
 */
export const MEASUREMENTS = [
  { call: 'gh project view', points: 2, date: '2026-09-15' },
  { call: 'gh project field-list --limit 100', points: 102, date: '2026-09-15' },
  { call: 'gh api graphql (resolver)', points: 1, date: '2026-09-15' },
] as const;

/** What one GraphQL request reported about its own cost. */
export interface CostEntry {
  pool: Pool;
  /** `null` for a mutation: `rateLimit` is a `Query` field, so a mutation cannot select it. */
  cost: number | null;
  remaining: number | null;
}

/**
 * The run's spend, request by request.
 *
 * `remaining` is the most recent reading any query returned; it is what the scan floor is
 * checked against. A MUTATION REPORTS NOTHING: `rateLimit` lives on the `Query` type (the
 * `Mutation` type carries no such field — confirmed by introspection 2026-09-15), so a
 * mutation's cost is counted as a call in the budget and shown as unreported by `--verbose`.
 */
export class CostLedger {
  readonly entries: CostEntry[] = [];

  record(entry: CostEntry): void {
    this.entries.push(entry);
  }

  get remaining(): number | null {
    for (let index = this.entries.length - 1; index >= 0; index -= 1) {
      const reading = this.entries[index]?.remaining;
      if (reading !== null && reading !== undefined) return reading;
    }
    return null;
  }

  /** The `--verbose` summary lines. */
  summary(): string[] {
    const reported = this.entries.filter((entry) => entry.cost !== null);
    const points = reported.reduce((sum, entry) => sum + (entry.cost ?? 0), 0);
    const unreported = this.entries.length - reported.length;
    const perPool = POOLS.map(
      (pool) => `${pool}: ${this.entries.filter((entry) => entry.pool === pool).length}`,
    ).join(', ');
    return [
      `cost: ${points} GraphQL point(s) reported over ${this.entries.length} request(s) (${perPool})` +
        (unreported > 0
          ? `; ${unreported} mutation(s) not reported — a mutation cannot select rateLimit`
          : ''),
      `remaining: ${this.remaining ?? 'unknown'} GraphQL point(s) this hour`,
    ];
  }
}
