// Writer completeness (plan step 2.5a, D16): every writer the schema names is something this
// package implements — an exported verb with flags it accepts, `hand`, or `github`.

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { VERBS } from '../src/cli.js';
import { JSON_SCHEMA_PATH, loadSchema, SchemaError, writerProblem } from '../src/schema/load.js';
import { ITEM_VERBS, VERB_FLAGS, WRITER_VERBS } from '../src/usage.js';
import { mutatedSchema, rawStatus } from './schema-fixtures.js';

/** Every writer entry in the loaded schema. */
function allWriters(): string[] {
  const schema = loadSchema();
  return [
    ...schema.fields.flatMap((field) => [...field.writtenBy, ...(field.options ?? []).flatMap((option) => option.writtenBy)]),
    ...schema.issueTypes.flatMap((type) => type.writtenBy),
    ...schema.labels.flatMap((label) => [...label.appliedBy, ...label.removedBy]),
  ];
}

describe('writer completeness', () => {
  it('resolves every writer in the shipped schema to an exported verb and its flags, hand or github', () => {
    const writers = allWriters();
    expect(writers.length).toBeGreaterThan(0);
    for (const writer of writers) {
      if (writer === 'hand' || writer === 'github') continue;
      const [verb = '', ...flags] = writer.split(' ');
      expect(Object.keys(VERBS), writer).toContain(verb);
      for (const flag of flags) expect(VERB_FLAGS[verb as keyof typeof VERB_FLAGS], writer).toContain(flag.slice(2));
    }
  });

  it('checks against the surface the CLI dispatches, not a copy of it', () => {
    expect(Object.keys(VERB_FLAGS).sort()).toEqual(Object.keys(VERBS).sort());
  });

  it('names every writer verb in the JSON Schema writer pattern, and nothing else a writer could be', () => {
    const json = JSON.parse(readFileSync(JSON_SCHEMA_PATH, 'utf8')) as {
      definitions: { writers: { items: { pattern: string } } };
    };
    const pattern = json.definitions.writers.items.pattern;
    const verbs = /\|\(([^)]*)\)/.exec(pattern)?.[1]?.split('|') ?? [];
    expect(verbs.sort()).toEqual([...WRITER_VERBS].sort());
  });

  it('takes every item verb but list as a writer', () => {
    expect(ITEM_VERBS.filter((verb) => !(WRITER_VERBS as readonly string[]).includes(verb))).toEqual(['list']);
  });

  it.each([['list'], ['list --role'], ['schema'], ['schema --apply'], ['install-scripts']])(
    'refuses `%s` as a writer: it writes nothing to the store',
    (writer) => {
      const verb = writer.split(' ')[0];
      expect(writerProblem(writer)).toBe(`names \`${verb}\`, which writes nothing to the store`);
    },
  );

  it('refuses a schema naming list as a writer, at the JSON Schema', () => {
    expect(() =>
      mutatedSchema((raw) => {
        raw.labels[0]!['applied_by'] = ['list'];
      }),
    ).toThrow(/\/labels\/0\/applied_by\/0 must match pattern/);
  });

  it('refuses a schema naming a verb flag nobody implements', () => {
    const load = (): unknown =>
      mutatedSchema((raw) => {
        rawStatus(raw).options[4]!['written_by'] = ['park --snooze'];
      });
    expect(load).toThrow(SchemaError);
    expect(load).toThrow('/fields/0/options/4/written_by `park --snooze` names --snooze, which `park` does not accept');
  });

  it.each([
    ['/fields/1/written_by', (raw: Parameters<Parameters<typeof mutatedSchema>[0]>[0]) => (raw.fields[1]!['written_by'] = ['set --snooze'])],
    ['/issue_types/0/written_by', (raw: Parameters<Parameters<typeof mutatedSchema>[0]>[0]) => (raw.issue_types[0]!['written_by'] = ['set --snooze'])],
    ['/labels/0/applied_by', (raw: Parameters<Parameters<typeof mutatedSchema>[0]>[0]) => (raw.labels[0]!['applied_by'] = ['set --snooze'])],
    ['/labels/0/removed_by', (raw: Parameters<Parameters<typeof mutatedSchema>[0]>[0]) => (raw.labels[0]!['removed_by'] = ['set --snooze'])],
  ])('checks the writers at %s', (where, mutate) => {
    expect(() => mutatedSchema(mutate)).toThrow(`${where} \`set --snooze\` names --snooze, which \`set\` does not accept`);
  });

  it('refuses a writer naming a verb the pattern admits but the package does not dispatch', () => {
    // The pattern is the vocabulary; the dispatch table is the implementation. A verb in the
    // first and not the second is exactly the gap this check exists to close.
    expect(writerProblem('start')).toBeNull();
    expect(writerProblem('link --force')).toBe('names --force, which `link` does not accept');
    expect(writerProblem('hub')).toBe('names `hub`, which is not a verb this package exports');
    expect(writerProblem('set --escalate')).toBe('names --escalate, which `set` does not accept');
  });
});
