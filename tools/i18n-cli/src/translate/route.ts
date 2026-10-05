/**
 * The D14 routing (decisions.md PD-27, option C): translation on `high-intelligence` by default, and one retry on
 * `max-intelligence` for a key still disputed, a passage still mislabelled or a `cannot` batch before it counts.
 * The tool, not `@galanov-and-co/llm`, picks the cells (the owner's reviewer ruling, second review of 2026-09-27):
 * both cells of a row come from `models(row)`, the translator is the first logged-in one, and the reviewer is the
 * other provider's cell of the same row. With one provider logged in, review runs on the translator's cell in a new
 * session, a logged exception (PD-18): the route says `singleProvider`, the lockfile marks the review and the run
 * summary names it. Given the partner row's cells (`--providers`, PD-129), that review runs instead on the
 * translator's provider's cell of the partner row when its model differs, so no model reviews its own first-pass
 * translation (round 2 re-reviews the reviewer's own correction on the same cell).
 */
import type { Cell, Provider } from './client.js';

export const DEFAULT_ROW = 'high-intelligence';
export const RETRY_ROW = 'max-intelligence';

/** One cell of a row as `models(row)` returns it. */
export interface RowCell {
  readonly provider: Provider;
  readonly model: string;
  readonly effort: string;
}

/** The cells one batch runs on. */
export interface Cells {
  readonly translator: Cell;
  readonly reviewer: Cell;
  /** Review on the translator's provider: only one was logged in. */
  readonly singleProvider?: boolean;
}

/** The row whose cells review a single-provider row under `--providers` (PD-129): the default and retry rows partner each other; any other row has none. */
export const partnerRow = (row: string): string | undefined => (row === RETRY_ROW ? DEFAULT_ROW : row === DEFAULT_ROW ? RETRY_ROW : undefined);

/** A partner row's name and its cells in `models` order. */
export interface Partner {
  readonly row: string;
  readonly cells: readonly RowCell[];
}

/**
 * `row`'s translator and reviewer from its cells in `models` order; undefined when no provider is logged in. With one
 * provider usable and `partner` given, the reviewer is that provider's partner cell when its model differs, labelled
 * with the partner's row: the cell it runs on.
 */
export function route(row: string, cells: readonly RowCell[], loggedIn: readonly Provider[], partner?: Partner): Cells | undefined {
  const usable = cells.filter((c) => loggedIn.includes(c.provider)).map((c): Cell => ({ row, provider: c.provider, model: c.model, effort: c.effort }));
  const [translator] = usable;
  if (translator === undefined) return undefined;
  const reviewer = usable.find((c) => c.provider !== translator.provider);
  if (reviewer !== undefined) return { translator, reviewer };
  const other = partner?.cells.find((c) => c.provider === translator.provider && c.model !== translator.model);
  return {
    translator,
    reviewer: partner === undefined || other === undefined ? translator : { row: partner.row, provider: other.provider, model: other.model, effort: other.effort },
    singleProvider: true,
  };
}
