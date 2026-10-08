// Resolution (RFC §10), fallback before output (D5, D6) and exact models.
import type {
  AuthMethod,
  Build,
  Effort,
  HarnessDeclaration,
  Registry,
  RoutingCell,
  RoutingTable,
} from './contracts.js';
import { AgentError, type ErrorKind } from './errors.js';
import type { ModelChoice } from './events.js';

/** One cell to try, in order. */
export interface Attempt {
  readonly harness: string;
  readonly model: string;
  readonly effort?: Effort;
  readonly category?: string;
}

/** The table with only the cells of harnesses whose declaration carries `build`, as a registry sees it (D18). */
export function filterTable(
  table: RoutingTable,
  declarations: readonly HarnessDeclaration[],
  build: Build,
): RoutingTable {
  const carried = new Set(declarations.filter((d) => d.builds.includes(build)).map((d) => d.id));
  return Object.fromEntries(
    Object.entries(table).map(([name, row]) => [
      name,
      { kind: row.kind, cells: row.cells.filter((cell) => carried.has(cell.harness)) },
    ]),
  );
}

/** A category's kind, read from the table module whatever an agent's filtered table holds (D18). */
export function categoryKind(table: RoutingTable, name: string): 'text' | 'media' | undefined {
  return Object.hasOwn(table, name) ? table[name]?.kind : undefined;
}

/** One cell of a category, as an exact model a call can name, with the cell's priority. */
export interface CategoryModel {
  readonly harness: string;
  readonly id: string;
  readonly effort: Effort;
  /** 0 is tried first. */
  readonly priority: number;
}

/** One category as a host reads it: its kind, and its cells in one build. */
export interface CategoryModels {
  readonly kind: 'text' | 'media';
  /** In priority order from 0, and in the table's order within one priority. */
  readonly cells: readonly CategoryModel[];
}

/**
 * The routing table as one build has it, by category: every category of the table module, or the ones named, each
 * with its kind and the cells the registry's filtered routes hold for it, so a category this build carries no cell
 * of has none. A name the table lacks throws `invalid` before anything is returned; a name given twice is one key.
 * Each call makes the whole structure anew and freezes it, so nothing reached through it is the table's.
 */
export function modelsOf(
  registry: Pick<Registry, 'table' | 'routes'>,
  categories?: readonly string[],
): Readonly<Record<string, CategoryModels>> {
  const known = Object.keys(registry.table);
  const names = categories === undefined ? known : [...new Set(categories)];
  const unknown = names.find((name) => !Object.hasOwn(registry.table, name));
  if (unknown !== undefined) {
    throw new AgentError(
      'invalid',
      `${unknown} is not a category: the categories are ${known.join(', ')}`,
    );
  }
  const read = (name: string): CategoryModels => {
    const cells = Object.hasOwn(registry.routes, name) ? (registry.routes[name]?.cells ?? []) : [];
    return Object.freeze({
      kind: registry.table[name]!.kind,
      cells: Object.freeze(
        cells
          .map((cell) =>
            Object.freeze({
              harness: cell.harness,
              id: cell.model,
              effort: cell.effort,
              priority: cell.priority,
            }),
          )
          .sort((a, b) => a.priority - b.priority),
      ),
    });
  };
  return Object.freeze(Object.fromEntries(names.map((name) => [name, read(name)])));
}

/** Cells in priority order from 0, a random pick among equal priorities (RFC §10). */
export function orderCells(cells: readonly RoutingCell[], random: () => number): RoutingCell[] {
  const priorities = [...new Set(cells.map((cell) => cell.priority))].sort((a, b) => a - b);
  return priorities.flatMap((priority) =>
    shuffle(
      cells.filter((cell) => cell.priority === priority),
      random,
    ),
  );
}

function shuffle<T>(items: T[], random: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const held = items[i] as T;
    items[i] = items[j] as T;
    items[j] = held;
  }
  return items;
}

export interface ResolveOptions {
  readonly routes: RoutingTable;
  readonly declared: ReadonlySet<string>;
  readonly model: ModelChoice;
  readonly random: () => number;
}

/**
 * The cells a text call tries, in order. An exact model skips the table, its harness declared; a category keeps the
 * cells of declared harnesses, and none left fails at once.
 */
export function resolve(options: ResolveOptions): Attempt[] {
  const { model, declared } = options;
  if (typeof model === 'object') {
    if (!declared.has(model.harness)) {
      throw new AgentError(
        'invalid',
        `${model.harness} is not among this agent's harnesses: ${[...declared].join(', ') || 'none'}`,
      );
    }
    return [
      {
        harness: model.harness,
        model: model.id,
        ...(model.effort ? { effort: model.effort } : {}),
      },
    ];
  }
  const row = Object.hasOwn(options.routes, model) ? options.routes[model] : undefined;
  const cells = (row?.cells ?? []).filter((cell) => declared.has(cell.harness));
  if (cells.length === 0)
    throw new AgentError('invalid', `${model} has no model for this agent's harnesses`);
  return orderCells(cells, options.random).map((cell) => ({
    harness: cell.harness,
    model: cell.model,
    effort: cell.effort,
    category: model,
  }));
}

/** Whether an attempt that failed with `kind` before output moves to the next cell (D6). */
export function movesOn(kind: ErrorKind, access: AuthMethod): boolean {
  if (kind === 'limit' || kind === 'transient' || kind === 'auth') return true;
  return kind === 'unknown' && access === 'subscription';
}
