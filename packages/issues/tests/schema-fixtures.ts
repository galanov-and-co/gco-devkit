// Schema fixtures: the real `issue-schema.yaml`, parsed to plain data, mutated by a test, and
// serialised back — so every negative fixture differs from the shipped file by exactly the
// one thing the test names.

import { readFileSync } from 'node:fs';

import { parse, stringify } from 'yaml';

import { parseSchema, SCHEMA_PATH } from '../src/schema/load.js';
import type { IssueSchema } from '../src/schema/types.js';

/** The shipped schema as raw YAML data, freshly parsed so a test may mutate it. */
export function rawSchema(): Record<string, unknown> & {
  fields: Array<Record<string, unknown> & { options?: Array<Record<string, unknown>> }>;
  issue_types: Array<Record<string, unknown>>;
  labels: Array<Record<string, unknown>>;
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

/** The raw `Status` field of a raw schema. */
export function rawStatus(raw: ReturnType<typeof rawSchema>): Record<string, unknown> & { options: Array<Record<string, unknown>> } {
  const status = raw.fields.find((field) => field['key'] === 'status');
  if (status?.options === undefined) throw new Error('fixture: the shipped schema has no Status options');
  return status as ReturnType<typeof rawStatus>;
}
