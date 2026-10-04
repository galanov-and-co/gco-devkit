/**
 * The D14 routing (decisions.md PD-27, option C): translation on `high-intelligence` by default, and one retry on
 * `max-intelligence` for a key still disputed, a passage still mislabelled or a `cannot` batch before it counts.
 * The tool, not `@galanov-and-co/llm`, picks the cells (the owner's reviewer ruling, second review of 2026-09-27):
 * both cells of a row come from `models(row)`, the translator is the first logged-in one, and the reviewer is the
 * other provider's cell of the same row. With one provider logged in, review runs on the translator's cell in a new
 * session, a logged exception (PD-18): the route says `singleProvider`, the lockfile marks the review and the run
 * summary names it.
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

/** `row`'s translator and reviewer from its cells in `models` order; undefined when no provider is logged in. */
export function route(row: string, cells: readonly RowCell[], loggedIn: readonly Provider[]): Cells | undefined {
  const usable = cells.filter((c) => loggedIn.includes(c.provider)).map((c): Cell => ({ row, provider: c.provider, model: c.model, effort: c.effort }));
  const [translator] = usable;
  if (translator === undefined) return undefined;
  const reviewer = usable.find((c) => c.provider !== translator.provider);
  return reviewer === undefined ? { translator, reviewer: translator, singleProvider: true } : { translator, reviewer };
}
