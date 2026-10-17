// How `workerd` reads a file name, measured here against the record (tests/workers/runtime-names.workerd.json) and
// against `stores`, the same reading as a function, which the unit tier holds `src/runtime-names.ts` to. A runtime
// that reads a name another way fails here first. `AGENT_RUNTIME_NAMES_PRINT=1` prints the record anew, as the one
// line `RUNTIME_NAMES <json>`.
import * as raw from 'node:fs';
import { describe, expect, it } from 'vitest';

import { readdirSync, readFileSync } from '../../../agent/src/runtime-fs.js';
import {
  drawnNames,
  measured,
  stores,
  tableNames,
} from '../../../agent/tests/workers/runtime-names.table.js';
import recorded from '../../../agent/tests/workers/runtime-names.workerd.json' with { type: 'json' };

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

describe('an entry the runtime lists under an escape it keeps', () => {
  // The name the runtime lists, and what it is given to make that entry (the record has each reading). They spell a
  // dot or a separator in a longer form than UTF-8 allows, a surrogate, and a byte behind an escaped percent sign.
  const KEPT: readonly (readonly [stored: string, given: string])[] = [
    ['%E0%80%AE', '%E0%80%AE'],
    ['%E0%80%AF', '%E0%80%AF'],
    ['%C0%AE', '%C0%AE'],
    ['%ED%A0%80', '%ED%A0%80'],
    ['%ED%BF%BF', '%ED%BF%BF'],
    ['%00', '%00'],
    ['%2500', '%252500'],
    ['%252500', '%25252500'],
    ['%80', '%80'],
    ['%2580', '%252580'],
  ];

  it('is listed by src/runtime-fs.ts under a name of its own, which reads that entry', () => {
    const dir = `${ROOT}/kept`;
    raw.mkdirSync(dir, { recursive: true });
    for (const [stored, given] of KEPT)
      raw.writeFileSync(`${dir}/${given}`, `content of ${stored}`);
    const stored = raw.readdirSync(dir);
    expect([...stored].sort()).toEqual(KEPT.map(([name]) => name).sort());
    const names = readdirSync(dir);
    expect(new Set(names).size).toBe(KEPT.length);
    expect(names.filter((name) => name === '.' || name === '..' || name.includes('/'))).toEqual([]);
    // The two listings are in one order.
    expect(names.map((name) => readFileSync(`${dir}/${name}`, 'utf8'))).toEqual(
      stored.map((name) => `content of ${name}`),
    );
  });
});
