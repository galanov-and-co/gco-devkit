import type { Category, Effort, Provider } from './types.js';

/** One vendor's cell in a routing row: which model, at what effort, and its priority (lower runs first). */
export interface Cell {
  model: string;
  effort: Effort;
  priority: number;
}

/** A `Cell` with the vendor it belongs to attached, as `models()` returns it. */
export interface RoutedCell extends Cell {
  provider: Provider;
}

interface Row {
  claude: Cell;
  codex: Cell;
}

/**
 * The runtime RFC §16 category table, verbatim. The `retrieval` row was
 * repointed by owner decision on 2026-09-20, measured in gco-wiki's ask
 * calibration (galanov-and-co/gco-wiki#350), to luna · medium · 0 (codex) and
 * haiku · high · 1 (claude); the RFC row changed with it. The RFC's codex
 * `astra` is written `gpt-6-astra`, the id codex accepts: with a ChatGPT
 * login, codex answers `astra` with HTTP 400 (galanov-and-co/gco-devkit#658).
 * Every codex id here is pinned to a recorded codex model listing by
 * `tests/routing.unit.test.ts`.
 * `satisfies Record<Category, Row>` makes the table total at compile time: a
 * `Category` with no row here is a type error, not a runtime gap.
 */
export const TABLE = {
  orchestration: {
    claude: { model: 'fable', effort: 'high', priority: 0 },
    codex: { model: 'gpt-6-astra', effort: 'high', priority: 0 },
  },
  planning: {
    claude: { model: 'fable', effort: 'high', priority: 0 },
    codex: { model: 'gpt-6-astra', effort: 'high', priority: 0 },
  },
  implementation: {
    claude: { model: 'opus', effort: 'medium', priority: 1 },
    codex: { model: 'gpt-5.6-luna', effort: 'max', priority: 0 },
  },
  review: {
    claude: { model: 'opus', effort: 'high', priority: 0 },
    codex: { model: 'gpt-5.6-sol', effort: 'high', priority: 0 },
  },
  'max-intelligence': {
    claude: { model: 'fable', effort: 'high', priority: 0 },
    codex: { model: 'gpt-6-astra', effort: 'high', priority: 0 },
  },
  'high-intelligence': {
    claude: { model: 'opus', effort: 'high', priority: 0 },
    codex: { model: 'gpt-5.6-sol', effort: 'high', priority: 0 },
  },
  'medium-intelligence': {
    claude: { model: 'opus', effort: 'medium', priority: 0 },
    codex: { model: 'gpt-5.6-sol', effort: 'medium', priority: 0 },
  },
  'basic-intelligence': {
    claude: { model: 'opus', effort: 'low', priority: 1 },
    codex: { model: 'gpt-5.6-luna', effort: 'max', priority: 0 },
  },
  retrieval: {
    claude: { model: 'haiku', effort: 'high', priority: 1 },
    codex: { model: 'gpt-5.6-luna', effort: 'medium', priority: 0 },
  },
} satisfies Record<Category, Row>;

/**
 * The cells of `category`'s row, sorted by priority ascending (lowest runs
 * first). Ties are returned in table order — claude's cell before codex's —
 * because `Array#sort` is stable and the array is built claude-then-codex;
 * which tied cell actually runs is the runtime's random pick, never this
 * package's.
 *
 * `models('nope')` is a type error at the call site (`Category` is a closed
 * union) and, for a caller that bypasses the type — a `string` read from
 * config, a bad cast — a runtime refusal: the table is total, so an unknown
 * category is never silently dropped.
 */
export function models(category: Category): RoutedCell[] {
  // `Object.hasOwn` (not `TABLE[category]` truthiness) so a key that only
  // exists on `Object.prototype` — `'toString'`, `'constructor'`,
  // `'hasOwnProperty'` — is refused like any other non-row instead of
  // resolving to that prototype method and slipping past the check.
  if (!Object.hasOwn(TABLE, category)) {
    throw new Error(`models(): "${String(category)}" is not a row of the routing table`);
  }
  const row: Row = TABLE[category];
  const cells: RoutedCell[] = [
    { ...row.claude, provider: 'claude' },
    { ...row.codex, provider: 'codex' },
  ];
  return cells.sort((a, b) => a.priority - b.priority);
}
