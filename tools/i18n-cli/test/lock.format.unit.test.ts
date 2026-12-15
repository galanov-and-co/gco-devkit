import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { emptyLock, parseLock, serializeLock, writeLock } from '../src/lock/format.js';
import type { Lock } from '../src/lock/format.js';
import { catalogHash, sourceHash, valueHash } from '../src/lock/hash.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const cell = { model: 'm', provider: 'p', row: 'balanced' };

function sample(): Lock {
  const lock = emptyLock();
  lock.entries['ru'] = {
    'b.key': { source: 's2', value: 'v2', kind: 'model', translator: cell, review: { ...cell, result: 'pass' } },
    'a.key': { source: 's1', value: 'v1', kind: 'manual' },
  };
  lock.entries['fr'] = { 'a.key': { source: 's1', value: 'v3', kind: 'copy', future: { z: 1, a: 2 } } };
  lock.files['i18n/fr.json'] = 'h1';
  lock.files['website/src/i18n/locales.ts'] = 'h0';
  lock.languages['ru'] = { keys: 2, failing: 0, verdict: { ...cell, value: 'native' } };
  lock.ledger['go-ahead-1'] = { calls: 3, outputTokens: 1200 };
  return lock;
}

describe('translate.lock format', () => {
  it('sorts every key and writes one entry per line', () => {
    const text = serializeLock(sample());
    expect(text).toBe(
      [
        '{',
        '  "entries": {',
        '    "fr": {',
        '      "a.key": {"future":{"a":2,"z":1},"kind":"copy","source":"s1","value":"v3"}',
        '    },',
        '    "ru": {',
        '      "a.key": {"kind":"manual","source":"s1","value":"v1"},',
        '      "b.key": {"kind":"model","review":{"model":"m","provider":"p","result":"pass","row":"balanced"},"source":"s2","translator":{"model":"m","provider":"p","row":"balanced"},"value":"v2"}',
        '    }',
        '  },',
        '  "files": {',
        '    "i18n/fr.json": "h1",',
        '    "website/src/i18n/locales.ts": "h0"',
        '  },',
        '  "languages": {',
        '    "ru": {"failing":0,"keys":2,"verdict":{"model":"m","provider":"p","row":"balanced","value":"native"}}',
        '  },',
        '  "ledger": {',
        '    "go-ahead-1": {"calls":3,"outputTokens":1200}',
        '  },',
        '  "version": 1',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('round-trips, keeping fields this version does not name (how a later version extends it)', () => {
    const text = serializeLock(sample());
    expect(serializeLock(parseLock(text, 'x'))).toBe(text);
    expect(parseLock(text, 'x').entries['fr']?.['a.key']?.['future']).toEqual({ a: 2, z: 1 });
  });

  it('refuses a malformed lock, naming the file', () => {
    expect(() => parseLock('{', 'i18n/translate.lock')).toThrow(/^i18n\/translate\.lock: not JSON/);
    expect(() => parseLock('{"version":2}', 'i18n/translate.lock')).toThrow('i18n/translate.lock: not a translate.lock of version 1');
    expect(() => parseLock('{"version":1,"files":[]}', 'l')).toThrow('l: "files" must be an object');
  });

  it('writes nothing when the bytes are unchanged', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-lock-'));
    dirs.push(dir);
    const file = path.join(dir, 'translate.lock');
    expect(writeLock(file, sample())).toBe(true);
    writeFileSync(file, readFileSync(file, 'utf8'));
    const before = statSync(file).mtimeMs;
    expect(writeLock(file, sample())).toBe(false);
    expect(statSync(file).mtimeMs).toBe(before);
  });

  it('hashes the source over English, context, placeholders, maxLength and tone only', () => {
    const base = { message: 'Hi', context: 'c' };
    const hashes = [
      base,
      { ...base, message: 'Hello' },
      { ...base, context: 'd' },
      { ...base, placeholders: { a: 'b' } },
      { ...base, maxLength: 3 },
      { ...base, tone: 'warm' },
    ].map(sourceHash);
    expect(new Set(hashes).size).toBe(6);
    expect(sourceHash({ ...base, translate: false, owner: 'x' })).toBe(sourceHash(base));
  });

  it('hashes a catalog without its manual values, except those the lock recorded as translate wrote them', () => {
    const written = { a: 'x', b: 'y' };
    const hash = catalogHash(written);
    expect(catalogHash({ b: 'y', a: 'x' })).toBe(hash);
    expect(catalogHash({ a: 'x', b: 'z' })).not.toBe(hash);
    // A value marked manual after translate wrote it: counted as the lock recorded it.
    const recorded = { b: { source: 's', value: valueHash('y'), kind: 'model' as const } };
    expect(catalogHash({ a: 'x', b: { message: 'z', manual: true } }, recorded)).toBe(hash);
    // A new manual value is not counted.
    expect(catalogHash({ a: 'x', b: 'y', c: { message: 'n', manual: true } })).toBe(hash);
  });
});
