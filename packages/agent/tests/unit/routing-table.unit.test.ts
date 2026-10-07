// The media row of the one routing table, and what each build's registry is left with after filtering by the
// declarations' `builds`: the kind check reads the table module, resolution reads the filtered table.
import { describe, expect, it } from 'vitest';

import { routingTable } from '../../src/declarations/routing.js';
import { edgeRegistry } from '../../src/registry.edge.js';
import { serverRegistry } from '../../src/registry.server.js';
import { categoryKind } from '../../src/routing.js';

const IMAGE_HIGH = [
  { harness: 'pi', model: 'openai/gpt-image-2.5/sunburst/edit', effort: 'high', priority: 0 },
];

/** The names of the rows that kept a cell. */
const routed = (routes: Readonly<Record<string, { readonly cells: readonly unknown[] }>>) =>
  Object.entries(routes)
    .filter(([, row]) => row.cells.length > 0)
    .map(([name]) => name);

describe('image-high in the routing table', () => {
  it('is the table’s one media row: Pi’s key on fal’s sunburst/edit endpoint', () => {
    expect(routingTable['image-high']).toEqual({ kind: 'media', cells: IMAGE_HIGH });
    expect(
      Object.entries(routingTable)
        .filter(([, row]) => row.kind === 'media')
        .map(([name]) => name),
    ).toEqual(['image-high']);
  });

  it('is the only row the edge registry’s filtered table routes', () => {
    expect(routed(edgeRegistry.routes)).toEqual(['image-high']);
    expect(edgeRegistry.routes['image-high']).toEqual({ kind: 'media', cells: IMAGE_HIGH });
  });

  it('is in the server registry’s filtered table too, beside every text row', () => {
    expect(serverRegistry.routes['image-high']).toEqual({ kind: 'media', cells: IMAGE_HIGH });
    expect(routed(serverRegistry.routes)).toEqual(Object.keys(routingTable));
  });

  it('has its kind read from each registry’s unfiltered table', () => {
    for (const registry of [serverRegistry, edgeRegistry]) {
      expect(registry.table).toBe(routingTable);
      expect(categoryKind(registry.table, 'image-high')).toBe('media');
      expect(categoryKind(registry.table, 'review')).toBe('text');
      expect(categoryKind(registry.table, 'no-such-row')).toBeUndefined();
    }
  });
});
