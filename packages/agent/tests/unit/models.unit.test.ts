// `models(categories?)`: the read of the routing table a host picks a model from itself, at the server entry, and the
// generic function under both entries on a fake registry.
import { describe, expect, it } from 'vitest';

import { routingTable } from '../../src/declarations/routing.js';
import { AgentError } from '../../src/errors.js';
import { modelsOf } from '../../src/routing.js';
import {
  models,
  type Category,
  type CategoryModel,
  type CategoryModels,
} from '../../src/server.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import { oneShot } from '../../src/testing/script.js';
import { collect, fakeSetup, final, ofType } from '../fake/agent.js';
import { fakeRegistry } from '../fake/registry.js';

type Writable = Record<string, unknown>;

const NAMES = Object.keys(routingTable);
const CATEGORIES = NAMES.join(', ');
const REVIEW = [
  { harness: 'claude', id: 'opus', effort: 'high', priority: 0 },
  { harness: 'codex', id: 'gpt-5.6-sol', effort: 'high', priority: 0 },
];
const IMAGE = [
  { harness: 'pi', id: 'openai/gpt-image-2.5/sunburst/edit', effort: 'high', priority: 0 },
];

function thrownBy(read: () => unknown): unknown {
  try {
    read();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('models() at the server entry', () => {
  it('with no argument holds every category of the table module, each with its kind and the table’s cells', () => {
    const all = models();
    expect(Object.keys(all)).toEqual(NAMES);
    expect(CATEGORIES).toBe(
      'orchestration, planning, implementation, review, max, high, medium, basic, retrieval, image-high',
    );
    for (const [name, row] of Object.entries(routingTable)) {
      const read = all[name as keyof typeof all];
      expect(read.kind, name).toBe(row.kind);
      expect(read.cells.length, name).toBeGreaterThan(0);
      // The same cells, `model` as `id`: priority order is checked on the rows below.
      const cells = row.cells.map((cell) => ({
        harness: cell.harness,
        id: cell.model,
        effort: cell.effort,
        priority: cell.priority,
      }));
      expect(read.cells, name).toHaveLength(cells.length);
      expect(read.cells, name).toEqual(expect.arrayContaining(cells));
      expect(
        read.cells.map((cell) => cell.priority),
        name,
      ).toEqual(cells.map((cell) => cell.priority).sort((a, b) => a - b));
    }
    expect(
      Object.keys(all).filter((name) => all[name as keyof typeof all].kind === 'media'),
    ).toEqual(['image-high']);
  });

  it('gives a row’s cells at one priority in the table’s order, each as an exact model with its priority', () => {
    expect(models().review).toEqual({ kind: 'text', cells: REVIEW });
  });

  it('gives a row of unequal priorities in priority order from 0, whatever the table’s order', () => {
    expect(routingTable.implementation.cells.map((cell) => cell.priority)).toEqual([1, 0]);
    expect(models(['implementation']).implementation.cells).toEqual([
      { harness: 'codex', id: 'gpt-5.6-luna', effort: 'max', priority: 0 },
      { harness: 'claude', id: 'opus', effort: 'medium', priority: 1 },
    ]);
  });

  it('with names holds exactly those categories, in the order named, a media one like any other', () => {
    const some = models(['image-high', 'review']);
    expect(Object.keys(some)).toEqual(['image-high', 'review']);
    expect(some).toEqual({
      'image-high': { kind: 'media', cells: IMAGE },
      review: { kind: 'text', cells: REVIEW },
    });
    expect(some).toEqual({ 'image-high': models()['image-high'], review: models().review });
  });

  it('gives an empty record for an empty list, and one key for a name given twice', () => {
    expect(models([])).toEqual({});
    expect(Object.isFrozen(models([]))).toBe(true);
    const twice = models(['review', 'high', 'review']);
    expect(Object.keys(twice)).toEqual(['review', 'high']);
    expect(twice.review).toEqual({ kind: 'text', cells: REVIEW });
  });

  it('is typed by the category: a name the table lacks does not type-check', () => {
    const all = models();
    const named: Category = 'high';
    expect(all[named].kind).toBe('text');
    // @ts-expect-error -- `hihg` is no category
    expect(all.hihg).toBeUndefined();
    // @ts-expect-error -- a list read holds only the names it was given
    expect(models(['review']).high).toBeUndefined();
  });

  it('is typed by what it is given: no list or undefined, a list of categories, any other list', () => {
    const whole: Readonly<Record<Category, CategoryModels>> = models(undefined);
    expect(Object.keys(whole)).toEqual(NAMES);
    // A list a caller forwards, which may be absent: any key, each possibly missing.
    const forward = (list?: readonly string[]): Readonly<Record<string, CategoryModels>> =>
      models(list);
    expect(Object.keys(forward())).toEqual(NAMES);
    expect(Object.keys(forward(['high']))).toEqual(['high']);
    const loose = forward(['review']);
    // @ts-expect-error -- a key of a list of plain strings may be missing
    expect(loose['review'].kind).toBe('text');
    expect(loose['review']?.cells).toEqual(REVIEW);
    // A list of category literals: exactly those keys, each present.
    const cells: readonly CategoryModel[] = models(['review', 'high']).review.cells;
    expect(cells).toEqual(REVIEW);
    // @ts-expect-error -- `reveiw` is no category, so its key may be missing: this compiles nowhere, and throws here
    expect(() => models(['reveiw']).reveiw.cells).toThrow('reveiw is not a category');
  });

  it.each([
    ['the record', (all: Writable): unknown => all],
    ['a row', (all: Writable): unknown => all['review']],
    ['a row’s cells', (all: Writable): unknown => (all['review'] as Writable)['cells']],
    ['a cell', (all: Writable): unknown => ((all['review'] as Writable)['cells'] as unknown[])[0]],
  ])('is frozen: a write to %s throws and changes nothing', (_, pick) => {
    const before = JSON.stringify(routingTable);
    for (const all of [models(), models(['review'])]) {
      const target = pick(all) as Writable;
      const held = Object.keys(target)[0]!;
      expect(Object.isFrozen(target)).toBe(true);
      expect(() => {
        target[held] = 'changed';
      }).toThrow(TypeError);
      expect(() => {
        target['added'] = 1;
      }).toThrow(TypeError);
      expect(() => {
        delete target[held];
      }).toThrow(TypeError);
    }
    expect(() => {
      (models().review.cells as unknown as unknown[]).push({});
    }).toThrow(TypeError);
    expect(models().review).toEqual({ kind: 'text', cells: REVIEW });
    expect(JSON.stringify(routingTable)).toBe(before);
  });

  it('makes the structure anew at each call, sharing nothing with the table', () => {
    const [first, second] = [models(), models()];
    expect(first).not.toBe(second);
    expect(first.review).not.toBe(second.review);
    expect(first.review.cells).not.toBe(second.review.cells);
    expect(first.review.cells[0]).not.toBe(second.review.cells[0]);
    expect(first.review).not.toBe(routingTable.review);
    expect(Object.isFrozen(routingTable)).toBe(false);
  });

  it('throws on an unknown category, naming it and the categories that exist', () => {
    const thrown = thrownBy(() => models(['nope']));
    expect(thrown).toBeInstanceOf(AgentError);
    expect(thrown).toMatchObject({
      kind: 'invalid',
      message: `nope is not a category: the categories are ${CATEGORIES}`,
    });
  });

  it('throws on an unknown name wherever it stands in the list, the known ones beside it returned by no read', () => {
    for (const list of [
      ['nope', 'review'],
      ['review', 'nope'],
      ['review', 'nope', 'high'],
    ])
      expect(() => models(list), list.join()).toThrow(
        `nope is not a category: the categories are ${CATEGORIES}`,
      );
  });

  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty', ''])(
    'refuses %j, a name the table holds only by inheritance or not at all',
    (name) => {
      expect(() => models([name])).toThrow(
        `${name} is not a category: the categories are ${CATEGORIES}`,
      );
      expect(() => models(['review', name])).toThrow(`${name} is not a category`);
    },
  );
});

describe('modelsOf(registry, categories), on a fake registry', () => {
  const harnesses = [fakeDeclaration({ id: 'fake-a' }), fakeDeclaration({ id: 'fake-b' })];
  const table = {
    pair: {
      kind: 'text',
      cells: [
        { harness: 'fake-b', model: 'model-late', effort: 'low', priority: 2 },
        { harness: 'fake-a', model: 'model-1', effort: 'high', priority: 0 },
        { harness: 'fake-b', model: 'model-2', effort: 'medium', priority: 0 },
        { harness: 'fake-gone', model: 'model-3', effort: 'low', priority: 0 },
      ],
    },
    gone: {
      kind: 'media',
      cells: [{ harness: 'fake-gone', model: 'model-3', effort: 'low', priority: 0 }],
    },
  } as const;
  const PAIR = [
    { harness: 'fake-a', id: 'model-1', effort: 'high', priority: 0 },
    { harness: 'fake-b', id: 'model-2', effort: 'medium', priority: 0 },
    { harness: 'fake-b', id: 'model-late', effort: 'low', priority: 2 },
  ];

  it('reads the build’s filtered routes: a cell of a harness the build lacks is left out', () => {
    const registry = fakeRegistry({ harnesses, table });
    expect(modelsOf(registry, ['pair'])).toEqual({ pair: { kind: 'text', cells: PAIR } });
  });

  it('keeps a category with no cell in this build as a key, with its kind and no cell', () => {
    const registry = fakeRegistry({ harnesses, table });
    const all = modelsOf(registry);
    expect(Object.keys(all)).toEqual(['pair', 'gone']);
    expect(all).toEqual({
      pair: { kind: 'text', cells: PAIR },
      gone: { kind: 'media', cells: [] },
    });
    expect(modelsOf(registry, ['gone'])).toEqual({ gone: { kind: 'media', cells: [] } });
    expect(Object.isFrozen(all['gone']!.cells)).toBe(true);
  });

  it('keeps a category the routes lack altogether, and throws on one the table lacks', () => {
    const registry = fakeRegistry({ harnesses, table });
    expect(modelsOf({ table: registry.table, routes: {} })).toEqual({
      pair: { kind: 'text', cells: [] },
      gone: { kind: 'media', cells: [] },
    });
    expect(() => modelsOf(registry, ['pair', 'review'])).toThrow(
      'review is not a category: the categories are pair, gone',
    );
  });

  it('a returned cell runs as an exact model, its priority neither refused nor logged', async () => {
    const registry = fakeRegistry({ harnesses, table });
    const cell = modelsOf(registry, ['pair'])['pair']!.cells[1]!;
    expect(cell).toEqual({ harness: 'fake-b', id: 'model-2', effort: 'medium', priority: 0 });
    const { agent, fakes, logged } = fakeSetup({
      harnesses: [
        { declaration: harnesses[0]!, attempts: [oneShot('a')] },
        { declaration: harnesses[1]!, attempts: [oneShot('b')] },
      ],
      table,
    });
    const events = await collect(agent.run({ input: 'x', model: cell }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'b' });
    expect(fakes[0]!.callsOf('start')).toHaveLength(0);
    expect(fakes[1]!.callsOf('start')[0]).toMatchObject({
      spec: { model: 'model-2', effort: 'medium' },
    });
    const created = ofType(events, 'session.created');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ harness: 'fake-b', model: 'model-2', effort: 'medium' });
    expect(created[0]).not.toHaveProperty('category');
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify([...logged, ...events])).not.toContain('priority');
  });
});
