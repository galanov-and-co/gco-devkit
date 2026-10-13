import { describe, expect, it } from 'vitest';

import type { AgentCell } from '../../src/translate/agent.js';
import type { Provider } from '../../src/translate/client.js';
import { DEFAULT_ROW, partnerRow, RETRY_ROW, route, rowCells } from '../../src/translate/route.js';

const cell = (row: string, provider: string, model: string) => ({
  row,
  provider,
  model,
  effort: 'high',
});
const partner = async (row: string) => ({ row, cells: await rowCells(row) });

/** `rowCells` over a table the test writes: the agent's own `models` gives a row's cells in priority order. */
const from = (cells: readonly (readonly [harness: string, id: string, priority?: number])[]) =>
  rowCells('synthetic', () =>
    Promise.resolve({
      models: () => ({
        synthetic: {
          cells: cells.map(([harness, id, priority = 0]): AgentCell & { priority: number } => ({
            harness,
            id,
            effort: 'high',
            priority,
          })),
        },
      }),
    }),
  );

describe("route (D14 option C; the reviewer on the other provider's cell of the row)", () => {
  it("the rows are the agent package's high and max", () => {
    expect([DEFAULT_ROW, RETRY_ROW]).toEqual(['high', 'max']);
  });

  it('both logged in: the default row translates on claude opus and reviews on codex gpt-6.1-sol', async () => {
    expect(route(DEFAULT_ROW, await rowCells(DEFAULT_ROW), ['claude', 'codex'])).toEqual({
      translator: cell(DEFAULT_ROW, 'claude', 'opus'),
      reviewer: cell(DEFAULT_ROW, 'codex', 'gpt-6.1-sol'),
    });
  });

  it("on the retry row, astra reviews fable's translation, and fable reviews astra's when the row lists codex first", async () => {
    expect(route(RETRY_ROW, await rowCells(RETRY_ROW), ['claude', 'codex'])).toEqual({
      translator: cell(RETRY_ROW, 'claude', 'fable'),
      reviewer: cell(RETRY_ROW, 'codex', 'gpt-6-astra'),
    });
    const reversed = [...(await rowCells(RETRY_ROW))].reverse();
    expect(route(RETRY_ROW, reversed, ['codex', 'claude'])).toEqual({
      translator: cell(RETRY_ROW, 'codex', 'gpt-6-astra'),
      reviewer: cell(RETRY_ROW, 'claude', 'fable'),
    });
  });

  it("translates on the first logged-in cell in the row's order", async () => {
    expect(route(DEFAULT_ROW, await rowCells(DEFAULT_ROW), ['codex'])?.translator).toEqual(
      cell(DEFAULT_ROW, 'codex', 'gpt-6.1-sol'),
    );
  });

  it('one provider logged in: review on the same cell, marked single-provider (PD-18)', async () => {
    expect(route(DEFAULT_ROW, await rowCells(DEFAULT_ROW), ['claude'])).toEqual({
      translator: cell(DEFAULT_ROW, 'claude', 'opus'),
      reviewer: cell(DEFAULT_ROW, 'claude', 'opus'),
      singleProvider: true,
    });
  });

  it("one provider and the partner row given: the reviewer is that provider's partner cell with another model (PD-129)", async () => {
    expect(
      route(DEFAULT_ROW, await rowCells(DEFAULT_ROW), ['claude'], await partner(RETRY_ROW)),
    ).toEqual({
      translator: cell(DEFAULT_ROW, 'claude', 'opus'),
      reviewer: cell(RETRY_ROW, 'claude', 'fable'),
      singleProvider: true,
    });
    expect(
      route(RETRY_ROW, await rowCells(RETRY_ROW), ['claude'], await partner(DEFAULT_ROW))?.reviewer,
    ).toEqual(cell(DEFAULT_ROW, 'claude', 'opus'));
    expect(
      route(DEFAULT_ROW, await rowCells(DEFAULT_ROW), ['claude'], await partner(DEFAULT_ROW))
        ?.reviewer,
    ).toEqual(cell(DEFAULT_ROW, 'claude', 'opus'));
    expect(
      route(DEFAULT_ROW, await rowCells(DEFAULT_ROW), ['claude', 'codex'], await partner(RETRY_ROW))
        ?.reviewer,
    ).toEqual(cell(DEFAULT_ROW, 'codex', 'gpt-6.1-sol'));
  });

  it('under PD-129 the reviewer is a cell the routing table has: its row lists that provider and model', async () => {
    for (const row of [DEFAULT_ROW, RETRY_ROW]) {
      const reviewer = route(
        row,
        await rowCells(row),
        ['claude'],
        await partner(partnerRow(row) as string),
      )?.reviewer;
      expect(reviewer?.row).toBe(partnerRow(row));
      expect(
        (await rowCells(reviewer?.row as string)).some(
          (c) => c.provider === reviewer?.provider && c.model === reviewer.model,
        ),
      ).toBe(true);
    }
  });

  it('partners only the default and retry rows', () => {
    expect([
      partnerRow(DEFAULT_ROW),
      partnerRow(RETRY_ROW),
      partnerRow('medium'),
      partnerRow('basic'),
    ]).toEqual([RETRY_ROW, DEFAULT_ROW, undefined, undefined]);
  });

  it('none logged in: no route', async () => {
    expect(route(DEFAULT_ROW, await rowCells(DEFAULT_ROW), [])).toBeUndefined();
  });
});

describe('rowCells: a row of the agent as route takes it', () => {
  it('keeps the claude and codex cells in the order the agent gives, each with its model and effort', async () => {
    expect(await rowCells('implementation')).toEqual([
      { provider: 'codex', model: 'gpt-6-luna', effort: 'max' },
      { provider: 'claude', model: 'opus', effort: 'medium' },
    ]);
  });

  it('drops a cell of a harness the tool does not declare, so no call is routed to it', async () => {
    expect(
      await from([
        ['pi', 'x'],
        ['claude', 'a'],
        ['fal', 'y'],
        ['codex', 'c'],
      ]),
    ).toEqual([
      { provider: 'claude', model: 'a', effort: 'high' },
      { provider: 'codex', model: 'c', effort: 'high' },
    ]);
  });

  it('throws on a row the agent does not have, and on one with no claude or codex model', async () => {
    await expect(rowCells('high-intelligence')).rejects.toThrow(
      /^high-intelligence is not a category: the categories are /,
    );
    await expect(rowCells('image-high')).rejects.toThrow(
      /^image-high has no claude or codex model$/,
    );
    await expect(from([['pi', 'x']])).rejects.toThrow(/^synthetic has no claude or codex model$/);
  });
});

describe('route over rows with several cells per harness', () => {
  const BOTH: Provider[] = ['claude', 'codex'];
  const at = (provider: string, model: string) => cell('synthetic', provider, model);

  it('two Claude cells then Codex: the first Claude cell translates and the Codex cell reviews, not the second Claude cell', async () => {
    const cells = await from([
      ['claude', 'a'],
      ['claude', 'b'],
      ['codex', 'c'],
    ]);
    expect(route('synthetic', cells, BOTH)).toEqual({
      translator: at('claude', 'a'),
      reviewer: at('codex', 'c'),
    });
    expect(route('synthetic', cells, ['codex'])).toEqual({
      translator: at('codex', 'c'),
      reviewer: at('codex', 'c'),
      singleProvider: true,
    });
  });

  it("priority order: the translator is the first cell of the agent's order, whichever harness it is", async () => {
    const cells = await from([
      ['codex', 'c', 0],
      ['claude', 'a', 1],
      ['claude', 'b', 2],
    ]);
    expect(route('synthetic', cells, BOTH)).toEqual({
      translator: at('codex', 'c'),
      reviewer: at('claude', 'a'),
    });
    expect(route('synthetic', cells, ['claude'])?.translator).toEqual(at('claude', 'a'));
  });

  it("one harness without a partner reviews on the translator's cell; with one, on its cell of another model", async () => {
    const cells = await from([
      ['claude', 'a'],
      ['claude', 'b'],
    ]);
    expect(route('synthetic', cells, BOTH)).toEqual({
      translator: at('claude', 'a'),
      reviewer: at('claude', 'a'),
      singleProvider: true,
    });
    const other = {
      row: 'other',
      cells: [
        { provider: 'codex' as const, model: 'c', effort: 'high' },
        { provider: 'claude' as const, model: 'a', effort: 'high' },
        { provider: 'claude' as const, model: 'z', effort: 'low' },
      ],
    };
    expect(route('synthetic', cells, ['claude'], other)).toEqual({
      translator: at('claude', 'a'),
      reviewer: { row: 'other', provider: 'claude', model: 'z', effort: 'low' },
      singleProvider: true,
    });
  });

  it('an undeclared harness first: the first claude or codex cell translates', async () => {
    const cells = await from([
      ['pi', 'x', 0],
      ['codex', 'c', 1],
      ['claude', 'a', 2],
    ]);
    expect(route('synthetic', cells, BOTH)).toEqual({
      translator: at('codex', 'c'),
      reviewer: at('claude', 'a'),
    });
  });

  it('equal priorities: the order the agent lists the cells in decides', async () => {
    expect(
      route(
        'synthetic',
        await from([
          ['claude', 'a', 0],
          ['codex', 'c', 0],
        ]),
        BOTH,
      )?.translator,
    ).toEqual(at('claude', 'a'));
    expect(
      route(
        'synthetic',
        await from([
          ['codex', 'c', 0],
          ['claude', 'a', 0],
        ]),
        BOTH,
      )?.translator,
    ).toEqual(at('codex', 'c'));
  });

  it("the reviewer is never on the translator's harness while another harness is usable", async () => {
    const tables: (readonly [string, string])[][] = [
      [
        ['claude', 'a'],
        ['claude', 'b'],
        ['codex', 'c'],
      ],
      [
        ['codex', 'c'],
        ['codex', 'd'],
        ['claude', 'a'],
      ],
      [
        ['claude', 'a'],
        ['codex', 'c'],
        ['claude', 'b'],
        ['codex', 'd'],
      ],
      [
        ['pi', 'x'],
        ['claude', 'a'],
        ['claude', 'b'],
        ['codex', 'c'],
      ],
    ];
    let checked = 0;
    for (const table of tables) {
      const cells = await from(table);
      for (const loggedIn of [BOTH, ['codex', 'claude'], ['claude'], ['codex']] as Provider[][]) {
        for (const other of [undefined, { row: 'other', cells }]) {
          const routed = route('synthetic', cells, loggedIn, other);
          const usable = new Set(
            cells.filter((c) => loggedIn.includes(c.provider)).map((c) => c.provider),
          );
          expect(routed?.translator).toEqual({
            row: 'synthetic',
            ...cells.find((c) => loggedIn.includes(c.provider)),
          });
          if (usable.size > 1) {
            expect(routed?.reviewer.provider, JSON.stringify([table, loggedIn])).not.toBe(
              routed?.translator.provider,
            );
            expect(routed?.singleProvider).toBeUndefined();
            checked += 1;
          } else expect(routed?.singleProvider).toBe(true);
        }
      }
    }
    expect(checked).toBe(16);
  });
});
