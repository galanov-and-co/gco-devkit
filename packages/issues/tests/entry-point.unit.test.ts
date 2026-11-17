// The library surface, exercised the only way a consumer can reach it: through the package's
// own name, resolved by its `exports` map to the BUILT entry point. Nothing here imports from
// `src/` at runtime — a verb a consumer cannot construct the context for is not a library
// function (plan step 1.4, "as library functions").
//
// The specifier is held in a variable so the type-check that runs before `pnpm build` does
// not need `dist/` to exist; the types come from the source the entry point is built from.

import { describe, expect, it } from 'vitest';

import type * as Index from '../src/index.js';
import { makeGh, makeNode } from './helpers.js';

type Entry = typeof Index;

const SPECIFIER = '@galanov-and-co/issues';

async function entry(): Promise<Entry> {
  return (await import(SPECIFIER)) as Entry;
}

describe('the package entry point', () => {
  it('resolves to the built dist/index.js, not to the source', () => {
    const resolved = import.meta.resolve(SPECIFIER);
    expect(resolved).toMatch(/\/packages\/issues\/dist\/index\.js$/);
  });

  it('lets a consumer build a context and call one verb with an injected gh', async () => {
    const { createVerbContext, start, EXIT_OK } = await entry();
    const { gh, calls } = makeGh({ item: [makeNode({ fields: { Status: 'Ready', Groomed: '2026-08-14' } })] });
    const lines: string[] = [];

    const context = createVerbContext({
      flags: { issue: 'gco-portfolio#3' },
      gh,
      log: (line = '') => lines.push(line),
    });
    const code = await start(context);

    expect(code).toBe(EXIT_OK);
    expect(lines).toContain('gco-portfolio#3: Status = In Progress. Re-verify it still reproduces before planning.');
    expect(calls.map((call) => call.args.slice(0, 2))).toEqual([
      ['api', 'graphql'],
      ['api', 'graphql'],
    ]);
    // What the context carries is readable afterwards: the ledger a caller budgets against.
    expect(context.ledger.entries).toHaveLength(2);
  });

  it('builds the context from a command line too, through parseArgs', async () => {
    const { createVerbContext, parseArgs, set, EXIT_REFUSED } = await entry();
    const { gh, calls } = makeGh();
    const { flags } = parseArgs(['set', '--issue', 'gco-portfolio#3', '--effort', 'XXL']);
    expect(await set(createVerbContext({ flags, gh, log: () => undefined }))).toBe(EXIT_REFUSED);
    expect(calls).toEqual([]);
  });

  it('exports every verb the CLI dispatches, and the context builder', async () => {
    const surface = await entry();
    for (const verb of ['capture', 'set', 'park', 'reject', 'ready', 'start', 'log', 'add', 'link', 'installScripts']) {
      expect(typeof (surface as unknown as Record<string, unknown>)[verb]).toBe('function');
    }
    expect(typeof surface.createVerbContext).toBe('function');
    expect(typeof surface.Resolver).toBe('function');
    expect(typeof surface.CostLedger).toBe('function');
  });
});
