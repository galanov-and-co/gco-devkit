// A registry over fake declarations, for `createAgentFrom` (D2). Test-only.
import { imageOnlyProvider, mediaProvider, testProvider } from './provider.js';
import type {
  Build,
  HarnessDeclaration,
  HarnessFactory,
  MediaProvider,
  ProviderDeclaration,
  Registry,
  RoutingTable,
} from '../../src/contracts.js';
import { filterTable } from '../../src/routing.js';

export interface FakeRegistryOptions<H extends readonly HarnessDeclaration[]> {
  harnesses: H;
  adapters?: Record<string, HarnessFactory>;
  providers?: readonly ProviderDeclaration[];
  /** The media providers the registry carries, by provider id. */
  media?: Record<string, () => MediaProvider>;
  table?: RoutingTable;
  build?: Build;
}

/** The default table: one text category over both fake ids, a fallback cell, and a media row. */
export const fakeTable: RoutingTable = {
  review: {
    kind: 'text',
    cells: [
      { harness: 'fake-a', model: 'fake-model-1', effort: 'high', priority: 0 },
      { harness: 'fake-b', model: 'fake-model-2', effort: 'high', priority: 1 },
    ],
  },
  'image-high': {
    kind: 'media',
    cells: [{ harness: 'fake-k', model: 'fake-image', effort: 'high', priority: 0 }],
  },
};

export function fakeRegistry<const H extends readonly HarnessDeclaration[]>(
  options: FakeRegistryOptions<H>,
): Registry & { harnesses: H } {
  const build = options.build ?? 'server';
  const table = options.table ?? fakeTable;
  return {
    build,
    harnesses: options.harnesses,
    providers: options.providers ?? [testProvider, mediaProvider, imageOnlyProvider],
    adapters: options.adapters ?? {},
    ...(options.media === undefined ? {} : { media: options.media }),
    table,
    routes: filterTable(table, options.harnesses, build),
  };
}
