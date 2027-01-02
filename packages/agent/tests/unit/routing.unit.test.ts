import { afterEach, describe, expect, it } from 'vitest';

import { resetBreaker } from '../../src/breaker.js';
import type { RoutingTable } from '../../src/contracts.js';
import { routingTable } from '../../src/declarations/routing.js';
import { ERROR_KINDS, type ErrorKind } from '../../src/errors.js';
import type { RunStreamEvent } from '../../src/events.js';
import { serverRegistry } from '../../src/registry.server.js';
import { categoryKind, filterTable, movesOn, orderCells, resolve } from '../../src/routing.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import { failsBeforeAck, oneShot, type FakeAttempt } from '../../src/testing/script.js';
import { collect, fakeSetup, final } from '../fake/agent.js';

afterEach(() => resetBreaker());

const MOVES_ON_SUBSCRIPTION: ErrorKind[] = ['limit', 'transient', 'auth', 'unknown'];

const attempted = (events: RunStreamEvent[]) =>
  events.flatMap((e) => (e.type === 'model.attempted' ? [`${e.harness}:${e.outcome}`] : []));

function subscriptionCells(first: FakeAttempt) {
  return fakeSetup({
    harnesses: [
      { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: [first] },
      { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: [oneShot('second')] },
    ],
  });
}

const paidTable: RoutingTable = {
  paid: {
    kind: 'text',
    cells: [
      { harness: 'fake-k1', model: 'm1', effort: 'low', priority: 0 },
      { harness: 'fake-k2', model: 'm2', effort: 'low', priority: 1 },
    ],
  },
};

function apiKeyCells(first: FakeAttempt) {
  const keyed = (id: string) =>
    fakeDeclaration({ id, auth: ['apiKey'], textProtocols: ['openai-chat'] });
  const auth = { provider: 'test', apiKey: 'test-key' };
  return fakeSetup({
    harnesses: [
      { declaration: keyed('fake-k1'), attempts: [first], auth },
      { declaration: keyed('fake-k2'), attempts: [oneShot('second')], auth },
    ],
    table: paidTable,
  });
}

describe('fallback before output', () => {
  for (const kind of ERROR_KINDS) {
    const next = MOVES_ON_SUBSCRIPTION.includes(kind);
    it(`${kind} before output on a subscription cell: ${next ? 'next cell' : 'stop'}`, async () => {
      const { agent } = subscriptionCells(failsBeforeAck(kind));
      const events = await collect(agent.run({ input: 'x', model: 'review' }));
      if (next) {
        expect(attempted(events)).toEqual(['fake-a:error', 'fake-b:ok']);
        expect(final(events)).toMatchObject({ type: 'done', text: 'second' });
      } else {
        expect(attempted(events)).toEqual(['fake-a:error']);
        expect(final(events)).toMatchObject({ type: 'error', kind });
      }
      expect(events.find((e) => e.type === 'model.attempted')).toMatchObject({
        outcome: 'error',
        error: { kind },
        category: 'review',
        effort: 'high',
      });
    });

    // A transient failure after the acknowledgement is retried on its own cell: retry.unit.test.ts.
    if (kind === 'transient') continue;
    it(`${kind} after output on a subscription cell ends the session, no second cell`, async () => {
      const { agent } = subscriptionCells({
        turns: [
          [
            { type: 'text', delta: 'out' },
            { type: 'error', kind },
          ],
        ],
      });
      const events = await collect(agent.run({ input: 'x', model: 'review' }));
      expect(attempted(events)).toEqual(['fake-a:ok']);
      expect(final(events)).toMatchObject({ type: 'error', kind });
    });
  }

  it('unknown before output on an API-key cell stops; limit, transient and auth move on', async () => {
    const unknown = apiKeyCells(failsBeforeAck('unknown'));
    const stopped = await collect(unknown.agent.run({ input: 'x', model: 'paid' }));
    expect(attempted(stopped)).toEqual(['fake-k1:error']);
    expect(final(stopped)).toMatchObject({ type: 'error', kind: 'unknown' });
    for (const kind of ['limit', 'transient', 'auth'] as const) {
      const moving = apiKeyCells(failsBeforeAck(kind));
      const events = await collect(moving.agent.run({ input: 'x', model: 'paid' }));
      expect(attempted(events)).toEqual(['fake-k1:error', 'fake-k2:ok']);
    }
    for (const kind of ['refusal', 'invalid', 'invalid_output', 'aborted', 'max_steps'] as const) {
      const stopping = apiKeyCells(failsBeforeAck(kind));
      expect(attempted(await collect(stopping.agent.run({ input: 'x', model: 'paid' })))).toEqual([
        'fake-k1:error',
      ]);
    }
  });

  it('an error’s reason is on the event of its attempt and on the run’s final error', async () => {
    const reason = 'account_needs_top_up';
    const { agent } = subscriptionCells({
      turns: [
        [
          { type: 'text', delta: 'out' },
          { type: 'error', kind: 'auth', reason },
        ],
      ],
    });
    const events = await collect(agent.run({ input: 'x', model: 'review' }));
    expect(final(events)).toMatchObject({ type: 'error', kind: 'auth', reason });
    expect(events.find((event) => event.type === 'turn.finished')).toMatchObject({
      error: { kind: 'auth', reason },
    });
  });

  it('movesOn moves on the listed kinds only, for both accesses', () => {
    for (const kind of ERROR_KINDS) {
      expect(movesOn(kind, 'subscription')).toBe(MOVES_ON_SUBSCRIPTION.includes(kind));
      expect(movesOn(kind, 'apiKey')).toBe(['limit', 'transient', 'auth'].includes(kind));
    }
  });

  it('a limit before output gives model.attempted error limit, then the next cell ok', async () => {
    const { agent } = subscriptionCells(failsBeforeAck('limit'));
    const events = await collect(agent.run({ input: 'x', model: 'review' }));
    const attempts = events.filter((e) => e.type === 'model.attempted');
    expect(attempts).toEqual([
      expect.objectContaining({
        harness: 'fake-a',
        outcome: 'error',
        error: expect.objectContaining({ kind: 'limit' }) as unknown,
      }),
      expect.objectContaining({ harness: 'fake-b', outcome: 'ok' }),
    ]);
  });

  it('a limit after a text delta, or after a vendor built-in tool call, ends with error limit and no second attempt', async () => {
    for (const before of [
      { type: 'text', delta: 'out' } as const,
      { type: 'builtinToolCall' } as const,
    ]) {
      // The first pass's limit trips fake-a for its cooldown: each pass starts clear.
      resetBreaker();
      const { agent, fakes } = subscriptionCells({
        turns: [[before, { type: 'error', kind: 'limit' }]],
      });
      const events = await collect(agent.run({ input: 'x', model: 'review' }));
      expect(events.filter((e) => e.type === 'model.attempted')).toHaveLength(1);
      expect(final(events)).toMatchObject({ type: 'error', kind: 'limit' });
      expect(fakes[1]?.callsOf('start')).toHaveLength(0);
    }
  });

  it('the final error lists every attempt', async () => {
    const { agent } = fakeSetup({
      harnesses: [
        {
          declaration: fakeDeclaration({ id: 'fake-a' }),
          attempts: [failsBeforeAck('transient')],
        },
        { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: [failsBeforeAck('auth')] },
      ],
    });
    const events = await collect(agent.run({ input: 'x', model: 'review' }));
    expect(final(events)).toEqual({
      type: 'error',
      kind: 'auth',
      message: 'auth before the acknowledgement',
      attempts: [
        {
          harness: 'fake-a',
          model: 'fake-model-1',
          effort: 'high',
          error: { kind: 'transient', message: 'transient before the acknowledgement' },
        },
        {
          harness: 'fake-b',
          model: 'fake-model-2',
          effort: 'high',
          error: { kind: 'auth', message: 'auth before the acknowledgement' },
        },
      ],
    });
  });
});

describe('resolution', () => {
  const cells = [
    { harness: 'x', model: 'x1', effort: 'high', priority: 0 },
    { harness: 'y', model: 'y1', effort: 'high', priority: 0 },
    { harness: 'z', model: 'z1', effort: 'low', priority: 1 },
  ] as const;

  it('orders by priority from 0 and draws ties both ways with a seeded source', () => {
    expect(orderCells(cells, () => 0).map((c) => c.harness)).toEqual(['y', 'x', 'z']);
    expect(orderCells(cells, () => 0.99).map((c) => c.harness)).toEqual(['x', 'y', 'z']);
  });

  it('draws the run tie through the injectable random source', async () => {
    const table: RoutingTable = {
      tie: {
        kind: 'text',
        cells: [
          { harness: 'fake-a', model: 'a', effort: 'low', priority: 0 },
          { harness: 'fake-b', model: 'b', effort: 'low', priority: 0 },
        ],
      },
    };
    for (const [random, first] of [
      [() => 0, 'fake-b'],
      [() => 0.99, 'fake-a'],
    ] as const) {
      const { agent } = fakeSetup({
        harnesses: [
          { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: [oneShot('a')] },
          { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: [oneShot('b')] },
        ],
        table,
        internals: { random },
      });
      const events = await collect(agent.run({ input: 'x', model: 'tie' }));
      expect(attempted(events)).toEqual([`${first}:ok`]);
    }
  });

  it('skips undeclared harnesses and fails at once when none is left', () => {
    const routes: RoutingTable = { review: { kind: 'text', cells: [...cells] } };
    expect(resolve({ routes, declared: new Set(['z']), model: 'review', random: () => 0 })).toEqual(
      [{ harness: 'z', model: 'z1', effort: 'low', category: 'review' }],
    );
    expect(() =>
      resolve({ routes, declared: new Set(['q']), model: 'review', random: () => 0 }),
    ).toThrow("review has no model for this agent's harnesses");
    expect(() =>
      resolve({ routes, declared: new Set(['x']), model: 'toString', random: () => 0 }),
    ).toThrow("toString has no model for this agent's harnesses");
  });

  it('takes an exact model as is, its harness declared', () => {
    const routes: RoutingTable = {};
    expect(
      resolve({
        routes,
        declared: new Set(['x']),
        model: { harness: 'x', id: 'any-id', effort: 'low' },
        random: () => 0,
      }),
    ).toEqual([{ harness: 'x', model: 'any-id', effort: 'low' }]);
    expect(
      resolve({
        routes,
        declared: new Set(['x']),
        model: { harness: 'x', id: 'any-id' },
        random: () => 0,
      }),
    ).toEqual([{ harness: 'x', model: 'any-id' }]);
    expect(() =>
      resolve({ routes, declared: new Set(), model: { harness: 'x', id: 'i' }, random: () => 0 }),
    ).toThrow("x is not among this agent's harnesses: none");
  });

  it("reads a category's kind from the table module", () => {
    expect(categoryKind({ 'image-high': { kind: 'media', cells: [] } }, 'image-high')).toBe(
      'media',
    );
    expect(categoryKind(routingTable, 'review')).toBe('text');
    expect(categoryKind(routingTable, 'nope')).toBeUndefined();
    expect(categoryKind(routingTable, 'constructor')).toBeUndefined();
  });
});

describe('the routing table', () => {
  it('has the nine text rows and no default, each with a claude and a codex cell', () => {
    const text = Object.entries(routingTable).filter(([, row]) => row.kind === 'text');
    expect(text.map(([name]) => name)).toEqual([
      'orchestration',
      'planning',
      'implementation',
      'review',
      'max',
      'high',
      'medium',
      'basic',
      'retrieval',
    ]);
    expect(routingTable).not.toHaveProperty('default');
    for (const [, row] of text)
      expect(row.cells.map((c) => c.harness)).toEqual(['claude', 'codex']);
  });

  it('tries Claude first in every text row: the claude cell at priority 0, the codex cell at 1', () => {
    for (const [name, row] of Object.entries(routingTable).filter(([, r]) => r.kind === 'text'))
      expect(
        row.cells.map((c) => [c.harness, c.priority]),
        name,
      ).toEqual([
        ['claude', 0],
        ['codex', 1],
      ]);
  });

  it('names an exact model id in every cell, each the newest of its line, with each row’s efforts', () => {
    type Cell = readonly [model: string, effort: string];
    const cells = ([claude, claudeEffort]: Cell, [codex, codexEffort]: Cell) => [
      { harness: 'claude', model: claude, effort: claudeEffort, priority: 0 },
      { harness: 'codex', model: codex, effort: codexEffort, priority: 1 },
    ];
    const opus = 'claude-opus-5-5';
    expect(
      Object.fromEntries(
        Object.entries(routingTable)
          .filter(([, row]) => row.kind === 'text')
          .map(([name, row]) => [name, row.cells]),
      ),
    ).toEqual({
      orchestration: cells([opus, 'high'], ['gpt-6.2-astra', 'high']),
      planning: cells([opus, 'high'], ['gpt-6.2-astra', 'high']),
      implementation: cells([opus, 'medium'], ['gpt-6-luna', 'max']),
      review: cells([opus, 'high'], ['gpt-6.2-sol', 'high']),
      max: cells([opus, 'xhigh'], ['gpt-6.2-astra', 'xhigh']),
      high: cells([opus, 'high'], ['gpt-6.2-sol', 'high']),
      medium: cells([opus, 'medium'], ['gpt-6.2-sol', 'medium']),
      basic: cells(['claude-sonnet-5-5', 'high'], ['gpt-6-luna', 'max']),
      retrieval: cells(['claude-haiku-5-5', 'high'], ['gpt-6-luna', 'medium']),
    });
  });

  it('keeps the media row as it was', () => {
    expect(routingTable['image-high']).toEqual({
      kind: 'media',
      cells: [
        { harness: 'pi', model: 'openai/gpt-image-2.5/sunburst/edit', effort: 'high', priority: 0 },
      ],
    });
  });

  it('a registry sees only the cells of harnesses its build carries', () => {
    const table: RoutingTable = {
      review: {
        kind: 'text',
        cells: [
          { harness: 'srv', model: 's', effort: 'high', priority: 0 },
          { harness: 'both', model: 'b', effort: 'high', priority: 0 },
          { harness: 'gone', model: 'g', effort: 'high', priority: 0 },
        ],
      },
    };
    const declarations = [
      fakeDeclaration({ id: 'srv', builds: ['server'] }),
      fakeDeclaration({ id: 'both', builds: ['server', 'edge'] }),
    ];
    expect(
      filterTable(table, declarations, 'server')['review']?.cells.map((c) => c.harness),
    ).toEqual(['srv', 'both']);
    expect(filterTable(table, declarations, 'edge')['review']?.cells.map((c) => c.harness)).toEqual(
      ['both'],
    );
    // The server registry carries every declared harness: its text rows keep claude's and codex's cells, and its
    // media row Pi's.
    const seen = (kind: 'text' | 'media'): Set<string> =>
      new Set(
        Object.values(serverRegistry.routes)
          .filter((row) => row.kind === kind)
          .flatMap((row) => row.cells.map((cell) => cell.harness)),
      );
    expect(seen('text')).toEqual(new Set(['claude', 'codex']));
    expect(seen('media')).toEqual(new Set(['pi']));
    expect(Object.keys(serverRegistry.routes)).toEqual(Object.keys(routingTable));
  });
});
