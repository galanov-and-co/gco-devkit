/**
 * The functions that may use another module's tables, where one query across modules is worth the exception: a hot
 * path, a large list, fewer round trips. Everything else calls the other module's function (portfolio
 * rules/edge/modulith.md §6). ESLint's `local/schema-ownership` and the architecture test refuse any other use of
 * another module's table, and an entry whose function is gone.
 */

/** One listed function: `{ file: 'orders/repository.ts', function: 'ordersWithBuyers', tables: ['users__profile'], … }`. */
export interface CrossModuleQuery {
  /** The module's file, under `src/`. */
  readonly file: string;
  /** The function, declared at the top level of that file. */
  readonly function: string;
  /** The other modules' tables it uses, by their names in SQL. */
  readonly tables: readonly string[];
  /** One line on why it is worth the exception. */
  readonly reason: string;
}

export const crossModuleQueries: readonly CrossModuleQuery[] = [];
