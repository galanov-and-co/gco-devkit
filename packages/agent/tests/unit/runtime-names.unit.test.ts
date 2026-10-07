// The names the edge build gives `workerd`'s `node:fs` (src/runtime-names.ts), held to how `workerd` reads a name:
// `stores`, which the `workerd` tier holds to the runtime, and the record of that reading
// (tests/workers/runtime-names.workerd.json). The mapping is one to one in both directions: no two spelled names
// reach one entry, and every name the runtime can list is the stored form of exactly one spelled name.
import { describe, expect, it } from 'vitest';

import { runtimePath, spelledName, spelledPath, storedName } from '../../src/runtime-names.js';
import { drawnNames, stores, tableNames } from '../workers/runtime-names.table.js';
import recorded from '../workers/runtime-names.workerd.json' with { type: 'json' };

const RECORD: Readonly<Record<string, string>> = recorded;

/** The name the runtime is given for a spelled one. */
const given = (name: string): string => runtimePath(`/${name}`).slice(1);

// A name is any string but `.` and `..`, without `/` or NUL; a lone surrogate is U+FFFD to Node too.
const isName = (name: string): boolean =>
  name !== '.' && name !== '..' && !/[/\0]/.test(name) && !/[\ud800-\udfff]/.test(name);
const SPELLED = [
  ...tableNames(),
  ...drawnNames(20_000),
  ...drawnNames(5000, [...'%%%25eE.', '\\', ' ']),
  ...drawnNames(5000, [...'%%CcEeFf023489ABab', 'ü', '日', '😀']),
].filter(isName);

/** A dot and a separator in a longer form than UTF-8 allows, which a careless reader takes for the character. */
const OVERLONG = ['%E0%80%AE', '%E0%80%AF', '%C0%AE', '%C0%AF', '%F0%80%80%AE'];
/** A surrogate as UTF-8 would spell it, were it a character. */
const SURROGATES = ['%ED%A0%80', '%ED%BF%BF', '%ED%A0%BD%ED%B8%80'];
const KEPT_ESCAPES = [...OVERLONG, ...SURROGATES, '%00', '%80', '%2F'];

// What the runtime can list: any string of the characters it keeps as they are, but a dot segment.
const STORED = [
  ...drawnNames(20_000, [...'%%%%2255eE0C3BbAaFf89.~!']),
  ...drawnNames(5000, [...'%%%25eE.']),
  ...drawnNames(5000, [...'%%CcEeFf023489ABab']),
  // Escapes the runtime keeps and that spell no character, and an escape of a percent sign before one.
  ...drawnNames(5000, [...KEPT_ESCAPES, '%25', '%', '25', '00', 'e', '.']),
].filter((stored) => !/^(?:\.|%2[eE]){1,2}$/.test(stored));

describe('how workerd reads a name, as a function', () => {
  it('`stores` answers as the record for every name measured', () => {
    expect(Object.keys(RECORD).sort()).toEqual([...new Set(tableNames())].sort());
    expect(Object.fromEntries(tableNames().map((name) => [name, stores(name)]))).toEqual(RECORD);
  });

  it('the runtime alone reads two spellings as one entry', () => {
    expect(stores('my notes.txt')).toBe(stores('my%20notes.txt'));
    expect(stores('a')).toBe(stores('%61'));
    expect(stores('a\tb')).toBe(stores('ab'));
    expect(stores('a%2520b')).toBe(stores('a b'));
  });
});

describe('the name the runtime is given', () => {
  it('is stored as `storedName` says, for every measured name and 30,000 drawn ones', () => {
    expect(SPELLED.length).toBeGreaterThan(25_000);
    expect(SPELLED.filter((name) => stores(given(name)) !== storedName(name))).toEqual([]);
  });

  it('is stored under a name no other spelling is stored under', () => {
    const distinct = [...new Set(SPELLED)];
    expect(new Set(distinct.map(storedName)).size).toBe(distinct.length);
    expect(distinct.filter((name) => spelledName(storedName(name)) !== name)).toEqual([]);
  });

  it('every name the runtime can list is the stored form of the name it is read back as', () => {
    expect(STORED.length).toBeGreaterThan(25_000);
    expect(STORED.filter((stored) => storedName(spelledName(stored)) !== stored)).toEqual([]);
    expect(STORED.filter((stored) => stores(given(spelledName(stored))) !== stored)).toEqual([]);
  });

  it('a name without a percent sign or a backslash is the entry the Worker’s own code reaches', () => {
    // What `node:fs` is given directly: the runtime drops a tab or a line break, and a space at the end.
    const plain = SPELLED.filter((name) => !/[%\\\t\n\r]/.test(name) && !/[\0- ]$/.test(name));
    expect(plain.length).toBeGreaterThan(100);
    expect(plain.filter((name) => stores(name) !== storedName(name))).toEqual([]);
  });

  it.each([
    ['my notes.txt', 'my%20notes.txt', 'my%20notes.txt'],
    ['my%20notes.txt', 'my%2520notes.txt', 'my%252520notes.txt'],
    ['ü.txt', '%C3%BC.txt', '%C3%BC.txt'],
    ['%C3%BC.txt', '%25C3%BC.txt', '%2525C3%BC.txt'],
    ['%61', '%61', '%2561'],
    ['%zz', '%zz', '%zz'],
    ['100%', '100%', '100%'],
    ['a\\b', 'a%5Cb', 'a%255Cb'],
    ['a\tb', 'a%09b', 'a%09b'],
    ['q?x#y', 'q%3Fx%23y', 'q%3Fx%23y'],
    ['%2e%2e', '%252e%2e', '%25252e%252e'],
    ['%2E', '%252E', '%25252E'],
    ['.%2e', '.%252e', '.%25252e'],
    ['%252e', '%25252e', '%2525252e'],
    ['%2e%2e%2e', '%2e%2e%2e', '%252e%252e%252e'],
    ['%2f', '%2f', '%252f'],
    ['%2F', '%2F', '%2F'],
  ])('%j is stored as %j, and given as %j', (name, stored, asGiven) => {
    expect(storedName(name)).toBe(stored);
    expect(given(name)).toBe(asGiven);
    expect(stores(asGiven)).toBe(stored);
    expect(spelledName(stored)).toBe(name);
  });

  it('a lone surrogate is U+FFFD, as it is to Node', () => {
    expect(storedName('a\ud800b')).toBe(storedName('a�b'));
  });
});

describe('an entry the runtime lists under an escape it keeps', () => {
  /** A stored name is the stored form of the name it is read back as, and the runtime lists that name under it. */
  const itsOwn = (stored: string): void => {
    expect(storedName(spelledName(stored))).toBe(stored);
    expect(stores(given(spelledName(stored)))).toBe(stored);
  };

  it.each(OVERLONG)('%s is read back as itself, never as a dot or a separator', (stored) => {
    expect(spelledName(stored)).toBe(stored);
    itsOwn(stored);
  });

  it.each(SURROGATES)('%s is read back as itself: a surrogate is no character', (stored) => {
    expect(spelledName(stored)).toBe(stored);
    itsOwn(stored);
  });

  it.each([
    ['%00', '%2500'],
    ['%2500', '%252500'],
    ['%80', '%2580'],
    ['%2F', '%252F'],
    ['%E0%80%AE', '%25E0%80%AE'],
  ])('%s and %s are two entries, each read back under its own name', (one, other) => {
    expect(spelledName(one)).not.toBe(spelledName(other));
    itsOwn(one);
    itsOwn(other);
  });

  it.each([
    ['%00', '%00', '%00'],
    ['%80', '%80', '%80'],
    ['%2500', '%2500', '%252500'],
    ['%E0%80%AE', '%E0%80%AE', '%E0%80%AE'],
  ])('%j is stored as %j, and given as %j', (name, stored, asGiven) => {
    expect(storedName(name)).toBe(stored);
    expect(given(name)).toBe(asGiven);
    expect(stores(asGiven)).toBe(stored);
  });

  it('a name whose only escapes are of NUL, of the separator or of a byte that is part of no character is the entry the Worker’s own code reaches', () => {
    // The runtime keeps these as they are written, in upper hex, and stores no character as one of them.
    const kept = drawnNames(3000, ['%00', '%2F', '%80', '%FF', '%C0%AE', 'a', '.', '-', 'ü']);
    const names = kept.filter(isName);
    expect(names.length).toBeGreaterThan(2500);
    expect(names.filter((name) => stores(name) !== storedName(name))).toEqual([]);
    // Any other escape is not: the runtime reads it as the character, or stores a character as it.
    for (const other of ['%41', '%20', '%2f', '%ff', '%C3%BC', '%25'])
      expect(stores(other)).not.toBe(storedName(other));
  });
});

describe('a whole path', () => {
  it('is mapped name by name, its separators and dot segments kept', () => {
    expect(runtimePath('/tmp/a b/%41/ü')).toBe('/tmp/a%20b/%2541/%C3%BC');
    expect(runtimePath('/tmp//x/./../y/')).toBe('/tmp//x/./../y/');
    expect(runtimePath('rel/a b')).toBe('rel/a%20b');
    expect(runtimePath('/')).toBe('/');
    // What the runtime returns, a link's target for one, is in stored names.
    expect(spelledPath('/tmp/a%20b/%41/%C3%BC')).toBe('/tmp/a b/%41/ü');
    expect(spelledPath('/tmp/100%/%252e%2e/a%5Cb')).toBe('/tmp/100%/%2e%2e/a\\b');
  });

  it('leaves a NUL in the path, which `workerd` refuses as Node does (the matrix row of that name)', () => {
    expect(runtimePath('/tmp/a\0b')).toBe('/tmp/a\0b');
  });
});
