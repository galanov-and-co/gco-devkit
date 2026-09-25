// The per-verb, per-pool call budget (plan step 1.9, D6). Each verb runs its MOST EXPENSIVE
// path against the double, and every argument vector the injected `gh` received is counted
// by pool. The test asserts the budget, not the absence of a tool name: a `gh project` call
// lands in the `cli` pool, whose budget is zero for every verb.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ItemNode } from '../src/board.js';
import { allowance, BUDGETS, CostLedger, MEASUREMENTS, poolOf, POOLS, type BudgetedVerb } from '../src/budgets.js';
import { createVerbContext } from '../src/context.js';
import { EXIT_OK, EXIT_REFUSED } from '../src/gh.js';
import { query } from '../src/query.js';
import { decode, issueNode, makeGh, makeNode, run, scanPage, type Board, type Call } from './helpers.js';
import { cleanStore, runSchema } from './schema-double.js';
import { mutatedSchema } from './schema-fixtures.js';

/** Every pool a run exceeded its declared ceiling in, as readable lines. */
function overBudget({
  verb,
  calls,
  boardPages = 0,
  batches = 0,
  searchPages = 0,
}: {
  verb: BudgetedVerb;
  calls: readonly Call[];
  boardPages?: number;
  batches?: number;
  searchPages?: number;
}): string[] {
  return POOLS.flatMap((pool) => {
    const spent = calls.filter((call) => poolOf(call.args) === pool).length;
    const ceiling = allowance({ verb, pool, boardPages, batches, searchPages });
    return spent > ceiling ? [`${verb}: ${spent} ${pool} call(s), budget ${ceiling}`] : [];
  });
}

let sandbox: string;

beforeEach(() => {
  sandbox = mkdtempSync(path.join(tmpdir(), 'gco-issues-budget-'));
});

afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

const groomed = (count: number, fields: Record<string, string> = {}): ItemNode[] =>
  Array.from({ length: count }, (_, index) =>
    issueNode('gco-wiki', index + 1, { id: `PVTI_${index}`, fields: { Groomed: '2026-08-01', ...fields } }),
  );

interface Case {
  verb: BudgetedVerb;
  argv: string[];
  board: Board;
  boardPages?: number;
  batches?: number;
  /** Pages of 100 the verb's own search returns, which the `search` pool is sized against. */
  searchPages?: number;
  /** The exact call count the worst path makes, so a cheaper regression is noticed too. */
  expected: Partial<Record<(typeof POOLS)[number], number>>;
}

const CASES: Case[] = [
  {
    verb: 'capture',
    argv: ['capture', '--repo', 'gco-wiki', '--title', 'A finding', '--priority', 'P0', '--incident'],
    board: {},
    expected: { search: 1, graphql: 5 },
  },
  {
    // The worst path since plan step 4.5: two field writes, the Groomed stamp, the label
    // removal and the rationale comment, over an item read and a batched rationale read —
    // and the band read is a paged SEARCH, not a board scan. 212 is the measured P2 band
    // (2026-09-15): three search requests, ⌈212/50⌉ batched rationale reads, and NOT ONE
    // board page — which is the whole of what step 4.5 bought.
    verb: 'set',
    argv: ['set', '--issue', 'gco-portfolio#3', '--effort', 'M', '--priority', 'P0', '--rationale', 'below gco-wiki#1'],
    board: { item: [makeNode()], band: groomed(212, { Priority: 'P0', Status: 'Ready' }) },
    batches: 5,
    searchPages: 3,
    expected: { graphql: 11, search: 3 },
  },
  {
    verb: 'park',
    argv: ['park', '--issue', 'gco-portfolio#3', '--rationale', 'later'],
    board: {},
    expected: { graphql: 5 },
  },
  {
    verb: 'reject',
    argv: ['reject', '--issue', 'gco-portfolio#3', '--rationale', 'dead'],
    board: {},
    expected: { graphql: 5 },
  },
  {
    verb: 'start',
    argv: ['start', '--issue', 'gco-portfolio#3'],
    board: { item: [makeNode({ fields: { Status: 'Ready', Groomed: '2026-08-14' } })] },
    expected: { graphql: 2 },
  },
  {
    verb: 'ready',
    argv: ['ready', '--issue', 'gco-portfolio#3'],
    board: { item: [makeNode({ fields: { Groomed: '2026-08-14' } })] },
    expected: { graphql: 2 },
  },
  {
    verb: 'ready',
    argv: ['ready', '--all', '--limit', '120'],
    board: {
      scan: (call) => {
        const nodes = groomed(120);
        return call.query.includes('after:') ? scanPage(nodes.slice(100)) : scanPage(nodes.slice(0, 100), 'C1');
      },
    },
    boardPages: 2,
    batches: 3,
    expected: { graphql: 6 },
  },
  {
    verb: 'list',
    argv: ['list', '--role', 'startable', '--not', 'human-gated', '--limit', '500'],
    board: {
      scan: (call) => {
        const nodes = groomed(150, { Status: 'Ready' });
        return call.query.includes('after:') ? scanPage(nodes.slice(100)) : scanPage(nodes.slice(0, 100), 'C1');
      },
    },
    boardPages: 2,
    expected: { graphql: 2 },
  },
  {
    verb: 'log',
    argv: ['log', '--issue', 'gco-portfolio#3', '--message', 'Phase 1/2'],
    board: {},
    expected: { graphql: 2 },
  },
  {
    verb: 'add',
    argv: ['add', '--issue', 'gco-wiki#99'],
    board: {},
    expected: { graphql: 3 },
  },
  {
    verb: 'link',
    argv: ['link', '--issue', 'gco-wiki#1', '--parent', 'gco-wiki#2'],
    board: { nodes: [] },
    expected: { graphql: 6 },
  },
];

describe('the call budget', () => {
  // Every dispatched verb, plus the named paths that spend the pool without being verbs. The
  // extra list is explicit so a new verb still cannot slip past by looking like one of these.
  const NON_VERB_PATHS = ['migrate'];

  it('declares a budget for every verb the CLI dispatches, and for the non-verb paths', async () => {
    const { VERBS } = await import('../src/cli.js');
    expect(Object.keys(BUDGETS).sort()).toEqual([...Object.keys(VERBS), ...NON_VERB_PATHS].sort());
    expect(NON_VERB_PATHS.filter((path) => path in VERBS)).toEqual([]);
  });

  it.each(CASES.map((entry) => [entry.argv.slice(0, 2).join(' '), entry] as const))(
    '%s stays inside its declared budget on its most expensive path',
    async (_name, entry) => {
      const { code, calls } = await run(entry.argv, entry.board);
      expect(code).toBe(EXIT_OK);
      expect(
        overBudget({
          verb: entry.verb,
          calls,
          boardPages: entry.boardPages ?? 0,
          batches: entry.batches ?? 0,
          searchPages: entry.searchPages ?? 0,
        }),
      ).toEqual([]);
      for (const pool of POOLS) {
        expect(calls.filter((call) => call.pool === pool)).toHaveLength(entry.expected[pool] ?? 0);
      }
    },
  );

  // Plan step 4.5 removed `set`'s board scan, and a budget that merely FITS would still fit
  // if the scan came back on a smaller board. So the absence is asserted directly, and from
  // the argument vectors the injected `gh` received — the bytes that would reach GitHub —
  // rather than from any query text the verb happens to build.
  it('set --priority reads the band by search and pages no board at all', async () => {
    const { code, calls } = await run(
      ['set', '--issue', 'gco-portfolio#3', '--priority', 'P0', '--rationale', 'below gco-wiki#1'],
      { item: [makeNode()], band: groomed(212, { Priority: 'P0', Status: 'Ready' }) },
    );
    expect(code).toBe(EXIT_OK);
    const documents = calls.map((call) => call.args.find((arg) => arg.startsWith('query=')) ?? '');
    expect(documents.filter((document) => document.includes('items(first:'))).toEqual([]);
    expect(documents.filter((document) => document.includes('search(type: ISSUE_ADVANCED'))).toHaveLength(3);
    expect(calls.filter((call) => poolOf(call.args) === 'search')).toHaveLength(3);
    // And the band the search asked for is the value band, not the whole board.
    const [first] = calls.filter((call) => poolOf(call.args) === 'search');
    expect(first?.variables['q']).toBe('project:galanov-and-co/6 field.priority:"P0"');
  });

  it('install-scripts makes no gh call at all', async () => {
    writeFileSync(path.join(sandbox, 'package.json'), '{\n  "name": "x"\n}\n');
    const { code, calls } = await run(['install-scripts'], {}, { cwd: sandbox });
    expect(code).toBe(EXIT_OK);
    expect(overBudget({ verb: 'install-scripts', calls })).toEqual([]);
    expect(calls).toEqual([]);
    expect(readFileSync(path.join(sandbox, 'package.json'), 'utf8')).toContain('issues:capture');
  });

  it('schema apply --apply stays inside its budget: five reads and ⌈N/50⌉ creations', async () => {
    const store = cleanStore();
    store.repositories = Array.from({ length: 24 }, (_, index) => ({
      name: `repo-${index}`,
      labels: [],
      files: { renovate: '{ "extends": ["local>galanov-and-co/gco-devkit//configs/renovate/default"] }' },
    }));
    store.presets['galanov-and-co/gco-devkit/configs/renovate/default.json'] = '{ "labels": ["bot"] }';
    const { code, calls } = await runSchema(['schema', 'apply', '--apply'], store);
    // Every creation landed; the preset's `bot` label was reported from the pre-apply read, and
    // a reported finding is never a clean exit.
    expect(code).toBe(EXIT_REFUSED);
    // 24 repositories × the seven labels = 168 creations, batched at 50: four mutations
    // beside the five reads.
    expect(overBudget({ verb: 'schema', calls, batches: 4 })).toEqual([]);
    expect(calls.filter((call) => call.pool === 'graphql')).toHaveLength(9);
    expect(calls.filter((call) => call.pool !== 'graphql')).toEqual([]);
  });

  it('schema verify stays inside its budget: five reads, a page per 100 items and ⌈D/50⌉ history reads', async () => {
    const store = cleanStore();
    store.repositories[0]!.files = { renovate: '{ "extends": ["local>galanov-and-co/gco-devkit//configs/renovate/default"] }' };
    store.presets['galanov-and-co/gco-devkit/configs/renovate/default.json'] = '{ "labels": [] }';
    // 60 drifted items among 152: two item pages, and two history reads of up to 50.
    for (let number = 300; number < 360; number += 1) {
      store.items.push({ id: `PVTI_${number}`, type: 'ISSUE', repo: 'gco-portfolio', number, state: 'CLOSED', closedAt: '2026-09-23T15:23:13Z', status: 'Ready' });
    }
    for (let number = 400; number < 490; number += 1) {
      store.items.push({ id: `PVTI_${number}`, type: 'ISSUE', repo: 'gco-portfolio', number, state: 'OPEN', closedAt: null, status: 'Ready' });
    }
    const { code, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(overBudget({ verb: 'schema', calls, boardPages: 2, batches: 2 })).toEqual([]);
    expect(calls.filter((call) => call.pool === 'graphql')).toHaveLength(9);
    expect(calls.filter((call) => call.pool !== 'graphql')).toEqual([]);
  });

  it('list on the search read stays inside its search budget and spends no graphql call', async () => {
    const schema = mutatedSchema((raw) => {
      raw.fields.push({ name: 'Approved', key: 'approved', location: 'issue_field', type: 'date', verify: 'exists', roles: ['human-gated'], written_by: [] });
    });
    const pages = Array.from({ length: 10 }, (_, page) => page);
    const { gh, calls } = makeGh({
      fail: (call) => {
        if (!call.query.includes('search(')) return undefined;
        const page = call.variables['after'] === undefined ? 0 : Number(call.variables['after']);
        const nodes = Array.from({ length: 100 }, (_, index) => ({ __typename: 'Issue', number: page * 100 + index + 1, title: 't', url: 'u', repository: { nameWithOwner: 'galanov-and-co/gco-wiki' } }));
        const next = page + 1 < pages.length ? String(page + 1) : null;
        return { code: 0, stdout: JSON.stringify({ data: { search: { issueCount: 1_000, pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes }, rateLimit: { cost: 1, remaining: 4_000 } } }) };
      },
    });
    const context = createVerbContext({ gh, schema, log: () => undefined });
    // An unsorted query: `list` sorts canonically, which reads the board, so the search path is `query()` itself.
    const selected = await query({ context, role: 'human-gated' });
    expect(selected.ok && selected.read).toBe('search');
    expect(overBudget({ verb: 'list', calls })).toEqual([]);
    expect(calls.filter((call) => call.pool === 'search')).toHaveLength(10);
    expect(calls.filter((call) => call.pool !== 'search')).toEqual([]);
  });

  it('fails on excess — one call over the ceiling is named', async () => {
    const { calls } = await run(['start', '--issue', 'gco-portfolio#3'], {
      item: [makeNode({ fields: { Status: 'Ready', Groomed: '2026-08-14' } })],
    });
    const extra = decode(['api', 'graphql', '-f', 'query=query { viewer { login } }']);
    expect(overBudget({ verb: 'start', calls: [...calls, extra] })).toEqual(['start: 3 graphql call(s), budget 2']);
  });

  it('fails on a gh project subcommand, whose pool no verb budgets for', () => {
    const projectCall = decode(['project', 'item-list', '6', '--owner', 'galanov-and-co', '--format', 'json']);
    expect(projectCall.pool).toBe('cli');
    expect(overBudget({ verb: 'set', calls: [projectCall] })).toEqual(['set: 1 cli call(s), budget 0']);
  });

  it('carries a recorded measurement for every gh project call it would allow', () => {
    // No verb budgets the cli pool, so no `gh project` subcommand needs an exemption; the
    // measurements that justified that are recorded beside the budgets.
    for (const verb of Object.keys(BUDGETS) as BudgetedVerb[]) expect(BUDGETS[verb].fixed.cli).toBe(0);
    expect(MEASUREMENTS.map((measurement) => measurement.call)).toEqual([
      'gh project view',
      'gh project field-list --limit 100',
      'gh api graphql (resolver)',
    ]);
  });

  it('counts a GraphQL search in the search pool, matched on the document and never on a variable', () => {
    expect(poolOf(['api', 'graphql', '-f', 'query=query($q: String!) { search(type: ISSUE, query: $q) { nodes { id } } }'])).toBe('search');
    expect(poolOf(['api', 'graphql', '-f', 'query=query { viewer { login } }', '-f', 'q=search(everything)'])).toBe('graphql');
  });
});

describe('the cost ledger and --verbose', () => {
  it('prints the points spent and what is left, and says mutations report nothing', async () => {
    const { code, lines } = await run(['start', '--issue', 'gco-portfolio#3', '--verbose'], {
      item: [makeNode({ fields: { Status: 'Ready', Groomed: '2026-08-14' } })],
      remaining: 4_321,
    });
    expect(code).toBe(EXIT_OK);
    expect(lines.at(-2)).toBe(
      'cost: 1 GraphQL point(s) reported over 2 request(s) (graphql: 2, search: 0, cli: 0); ' +
        '1 mutation(s) not reported — a mutation cannot select rateLimit',
    );
    expect(lines.at(-1)).toBe('remaining: 4321 GraphQL point(s) this hour');
  });

  it('prints nothing about cost without --verbose', async () => {
    const { text } = await run(['start', '--issue', 'gco-portfolio#3'], {
      item: [makeNode({ fields: { Status: 'Ready', Groomed: '2026-08-14' } })],
    });
    expect(text).not.toContain('GraphQL point(s)');
  });

  it('prints the ledger after a refusal too', async () => {
    const { code, text } = await run(['start', '--issue', 'gco-portfolio#3', '--verbose']);
    expect(code).toBe(1);
    expect(text).toContain('remaining: 4000 GraphQL point(s) this hour');
  });

  it('keeps the most recent reading, skipping requests that reported none', () => {
    const ledger = new CostLedger();
    expect(ledger.remaining).toBeNull();
    ledger.record({ pool: 'graphql', cost: 1, remaining: 900 });
    ledger.record({ pool: 'graphql', cost: null, remaining: null });
    expect(ledger.remaining).toBe(900);
    expect(ledger.summary()[1]).toBe('remaining: 900 GraphQL point(s) this hour');
  });
});
