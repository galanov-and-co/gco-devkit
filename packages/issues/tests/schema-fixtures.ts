// Schema fixtures: the real `issue-schema.yaml`, parsed to plain data, mutated by a test, and
// serialised back — so every negative fixture differs from the shipped file by exactly the
// one thing the test names.

import { readFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';

import { parseSchema, SCHEMA_PATH } from '../src/schema/load.js';
import type { IssueSchema } from '../src/schema/types.js';

/** The shipped schema as raw YAML data, freshly parsed so a test may mutate it. */
export function rawSchema(): Record<string, unknown> & {
  fields: (Record<string, unknown> & { options?: Record<string, unknown>[] })[];
  issue_types: Record<string, unknown>[];
  labels: Record<string, unknown>[];
} {
  return parse(readFileSync(SCHEMA_PATH, 'utf8')) as ReturnType<typeof rawSchema>;
}

/** The shipped schema's text after `mutate` has edited its raw data. */
export function schemaText(mutate: (raw: ReturnType<typeof rawSchema>) => void = () => undefined): string {
  const raw = rawSchema();
  mutate(raw);
  return stringify(raw);
}

/** The shipped schema, loaded after `mutate` has edited it. */
export function mutatedSchema(mutate: (raw: ReturnType<typeof rawSchema>) => void): IssueSchema {
  return parseSchema({ text: schemaText(mutate), source: 'fixture' });
}

/** The shipped schema's raw shape, named so a fixture may take one as a parameter. */
export type RawSchema = ReturnType<typeof rawSchema>;

/**
 * Strip a role from every entry of a raw schema that declares it.
 *
 * What a test gets back is a schema in which NOTHING carries that role — an absence the
 * fixture OWNS, rather than one it borrows from whichever role the shipped file happens to
 * leave spare. The shipped schema gives `needs-human` the last uncarried role
 * (`human-gated`), so a borrowed one is no longer available; that is the same coupling
 * that took sixteen tests with it when `Start date` was deleted, and this is the cure for
 * it on the role axis.
 */
export function withoutRole(raw: RawSchema, role: string): void {
  const drop = (entry: Record<string, unknown>): void => {
    const roles = entry['roles'];
    if (Array.isArray(roles)) entry['roles'] = roles.filter((name) => name !== role);
  };
  for (const field of raw.fields) {
    drop(field);
    for (const option of field.options ?? []) drop(option);
  }
  for (const label of raw.labels) drop(label);
}

/** The raw `Status` field of a raw schema. */
export function rawStatus(raw: ReturnType<typeof rawSchema>): Record<string, unknown> & { options: Record<string, unknown>[] } {
  const status = raw.fields.find((field) => field['key'] === 'status');
  if (status?.options === undefined) throw new Error('fixture: the shipped schema has no Status options');
  return status as ReturnType<typeof rawStatus>;
}
