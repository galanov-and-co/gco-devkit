// How `workerd` reads a file name, measured here against the record (tests/workers/runtime-names.workerd.json) and
// against `stores`, the same reading as a function, which the unit tier holds `src/runtime-names.ts` to. A runtime
// that reads a name another way fails here first. `AGENT_RUNTIME_NAMES_PRINT=1` prints the record anew, as the one
// line `RUNTIME_NAMES <json>`.
import { describe, expect, it } from 'vitest';

import { drawnNames, measured, stores, tableNames } from './runtime-names.table.js';
import recorded from './runtime-names.workerd.json' with { type: 'json' };

const ROOT = '/tmp/agent-runtime-names-test';
const RECORD: Readonly<Record<string, string>> = recorded;

describe('how workerd reads a file name', () => {
  it('lists a file written under each name of the table as the record says', () => {
    const now = Object.fromEntries(
      tableNames().map((name, index) => [name, measured(`${ROOT}/t${String(index)}`, name)]),
    );
    if (process.env['AGENT_RUNTIME_NAMES_PRINT'] === '1')
      console.log(`RUNTIME_NAMES ${JSON.stringify(now)}`);
    expect(now).toEqual(RECORD);
  });

  it('reads every name of the table, and 3,000 drawn ones, as `stores` says', () => {
    const names = [...tableNames(), ...drawnNames(3000)];
    const differing = names.flatMap((name, index) => {
      const listed = measured(`${ROOT}/s${String(index)}`, name);
      return listed === stores(name) ? [] : [{ name, listed, stores: stores(name) }];
    });
    expect(differing).toEqual([]);
  });
});
