import { describe, expect, it } from 'vitest';
import { formatUnboundNotice, resolveComponentDatabases } from './add.js';
import type { DatabaseResource } from './manifest/read.js';

const d1Main: DatabaseResource = { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['public'] };
const pgMain: DatabaseResource = { type: 'postgres', name: 'main', path: 'server/postgres/main', schemas: ['main'] };
const d1Cache: DatabaseResource = { type: 'd1', name: 'cache', path: 'edge/d1/cache', schemas: ['public'] };
const all = [d1Main, pgMain, d1Cache];

describe('resolveComponentDatabases', () => {
  it('resolves each name to the database of the type the component binds', () => {
    expect(resolveComponentDatabases({ type: 'go', name: 'api', path: 'server/api', databases: ['main'] }, all)).toEqual([pgMain]);
    expect(
      resolveComponentDatabases({ type: 'worker', name: 'edge', path: 'edge/workers/edge', bindings: [{ kind: 'd1', to: 'main' }, { kind: 'd1', to: 'cache' }] }, all),
    ).toEqual([d1Main, d1Cache]);
    expect(resolveComponentDatabases({ type: 'go', name: 'api', path: 'server/api' }, all)).toEqual([]);
  });

  it('throws on a name it cannot resolve, rather than dropping it', () => {
    for (const [type, name] of [['go', 'cache'], ['worker', 'nope'], ['website', 'main']] as const) {
      const bound = type === 'worker' ? { bindings: [{ kind: 'd1' as const, to: name }] } : { databases: [name] };
      expect(() => resolveComponentDatabases({ type, name: 'c', path: 'x/c', ...bound }, all)).toThrow(
        `Component "${type}/c" binds "${name}", which resolves to no database it can bind. ` +
          'readManifest and add refuse such a binding before this point: this is a create-gco-app bug.',
      );
    }
  });
});

describe('formatUnboundNotice', () => {
  it('gives a worker the kind form of add binding, and a Go service the two-argument form', () => {
    const lines = formatUnboundNotice([
      { component: { type: 'worker', name: 'api', path: 'edge/workers/api', bindings: [] }, dbType: 'd1', candidateDbNames: ['main', 'cache'] },
      { component: { type: 'go', name: 'svc', path: 'server/svc' }, dbType: 'postgres', candidateDbNames: ['main', 'core'] },
    ]);
    expect(lines).toContain('    Wire it up: create-gco-app add binding api d1 <d1-name>');
    expect(lines).toContain('    Wire it up: create-gco-app add binding svc <postgres-name>');
  });
});
