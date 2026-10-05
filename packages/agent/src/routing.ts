// Resolution (RFC §10), fallback before output (D5, D6) and exact models.
import type {
  AuthMethod,
  Build,
  Effort,
  HarnessDeclaration,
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
