// The edge entry (dist/edge.js, RFC §6): what it exports, what its registry carries, and where its run folder is.
// On Node here. What it does with a harness is tests/unit/harnesses-passed.unit.test.ts's, and a run through it in
// `workerd` is `@galanov-and-co/agent-pi`'s (its tests/workers/).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { routingTable } from '../../src/declarations/routing.js';
import * as edge from '../../src/edge.js';
import { EDGE_TMP_ROOT, edgeRegistry } from '../../src/registry.edge.js';

interface PackageJson {
  readonly exports: Readonly<Record<string, unknown>>;
}

describe('the edge entry’s exports', () => {
  it('are builtin, createAgent, defineTool, imageTools, models, onEvent, sessionTools and taskTools, and no eventLogDir', () => {
    expect(Object.keys(edge).sort()).toEqual([
      'builtin',
      'createAgent',
      'defineTool',
      'imageTools',
      'models',
      'onEvent',
      'sessionTools',
      'taskTools',
    ]);
  });

  it('package.json resolves the package to the edge build under workerd, and names it as ./edge', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as PackageJson;
    expect(pkg.exports).toEqual({
      '.': {
        types: './dist/server.d.ts',
        workerd: { types: './dist/edge.d.ts', default: './dist/edge.js' },
        default: './dist/server.js',
      },
      './edge': { types: './dist/edge.d.ts', default: './dist/edge.js' },
      // G2: the fakes and an agent on them, on the server build.
      './testing': { types: './dist/testing.server.d.ts', default: './dist/testing.server.js' },
      // D17 R2: what a harness package is written on, and what one for the edge build adds to it.
      './harness': { types: './dist/harnesses/kit.d.ts', default: './dist/harnesses/kit.js' },
      './harness/edge': {
        types: './dist/harnesses/kit.edge.d.ts',
        default: './dist/harnesses/kit.edge.js',
      },
    });
    // The first condition that matches wins, so `workerd` comes before the server's `types`: TypeScript under that
    // condition is given the edge build's types (tests/workers/types.integration.test.ts).
    expect(Object.keys(pkg.exports['.'] as object)).toEqual(['workerd', 'types', 'default']);
  });
});

describe('the edge entry’s models()', () => {
  it('holds every category of the table module, with cells only under image-high', () => {
    const all = edge.models();
    expect(Object.keys(all)).toEqual(Object.keys(routingTable));
    for (const [name, row] of Object.entries(all)) {
      expect(row.kind, name).toBe(routingTable[name as keyof typeof routingTable].kind);
      expect(row.cells.length > 0, name).toBe(name === 'image-high');
    }
    expect(all['image-high'].cells).toEqual([
      { harness: 'pi', id: 'openai/gpt-image-2.5/sunburst/edit', effort: 'high', priority: 0 },
    ]);
    expect(Object.isFrozen(all.review.cells)).toBe(true);
  });
});

describe('the edge registry', () => {
  it('is the edge build with no adapter of its own and one provider', () => {
    expect(edgeRegistry.build).toBe('edge');
    expect(Object.keys(edgeRegistry.adapters)).toEqual([]);
    expect(edgeRegistry.providers.map((provider) => provider.id)).toEqual(['fal']);
  });

  it('routes no text category: every row is left with no cell', () => {
    const rows = Object.values(edgeRegistry.routes);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row.kind === 'text').flatMap((row) => row.cells)).toEqual([]);
  });

  it('keeps its run folders under /tmp', () => {
    expect(EDGE_TMP_ROOT).toBe('/tmp');
  });
});
