// `loadSchema()`: parse `issue-schema.yaml`, validate it against `issue-schema.schema.json`,
// derive every absent `key`, and refuse a schema that code cannot act on.
//
// A CONTRACT, NOT A HELPER. The agent hub imports this function, `diffSchema` and `query`
// (agent-runtime RFC §2, §13), so the loaded shape is what every consumer of the package
// reads. It is synchronous and pure apart from reading the file.
//
// FOUR CHECKS, in order, each reporting every problem it finds rather than the first:
//
// 1. The JSON Schema — the vocabulary: locations, types, the nine roles, the writer shape,
//    `verify`, the key pattern, and explicit keys unique within each list.
// 2. Keys AFTER DERIVATION: a derived key must match the key pattern too (`2FA` derives `2fa`,
//    `🚀` derives nothing), and must be unique, so an explicit `key` colliding with a derived
//    one fails here rather than at the first lookup that picked the wrong entry.
// 3. Writer completeness (plan step 2.5a, D16): every `written_by` / `applied_by` /
//    `removed_by` entry is `hand`, `github`, or a verb this package dispatches, with flags that
//    verb accepts. A writer nobody implements is a schema error.
// 4. References: every `pinned_to` names a declared issue type, and every key code names
//    (`CODE_KEYS`) resolves.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { Ajv, type ErrorObject } from 'ajv';
import addFormatsModule from 'ajv-formats';
import { parse as parseYaml } from 'yaml';

import { VERB_FLAGS, WRITER_VERBS } from '../usage.js';
import { KEY_PATTERN, keyOf } from './key.js';
import { CODE_STATUS_PICKS, describePick, statusPickCandidates } from './vocabulary.js';
import {
  CODE_KEYS,
  NON_VERB_WRITERS,
  type IssueSchema,
  type Role,
  type SchemaField,
  type SchemaIssueType,
  type SchemaLabel,
  type SchemaOption,
} from './types.js';

/**
 * The bundled schema, resolved from the PACKAGE ROOT. This module is `src/schema/load.ts`
 * in the source tree and `dist/schema/load.js` in a published install; both sit two levels
 * below the root, where `package.json`'s `files` puts the YAML.
 */
export const SCHEMA_PATH = fileURLToPath(new URL('../../issue-schema.yaml', import.meta.url));

/** The JSON Schema, beside the YAML. */
export const JSON_SCHEMA_PATH = fileURLToPath(new URL('../../issue-schema.schema.json', import.meta.url));

/** A schema that did not load, with every problem found. */
export class SchemaError extends Error {
  readonly problems: string[];

  constructor({ source, problems }: { source: string; problems: string[] }) {
    super([`issues: ${source} is not a valid issue schema:`, ...problems.map((problem) => `  ${problem}`)].join('\n'));
    this.name = 'SchemaError';
    this.problems = problems;
  }
}

// `ajv-formats` is CommonJS whose default export is the plugin function; under `nodenext`
// the namespace arrives either way round depending on the loader, so both are handled.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ??
  addFormatsModule) as unknown as (ajv: Ajv) => Ajv;

let compiled: ReturnType<Ajv['compile']> | null = null;

function validator(): ReturnType<Ajv['compile']> {
  if (compiled !== null) return compiled;
  const ajv = new Ajv({ allErrors: true, strict: true, strictRequired: false });
  addFormats(ajv);
  ajv.addKeyword({
    keyword: 'uniqueKeys',
    type: 'array',
    schemaType: 'boolean',
    error: { message: 'has two entries sharing a key' },
    validate: (enabled: boolean, data: unknown[]) => {
      if (!enabled) return true;
      const keys = data.flatMap((entry) => {
        const key = (entry as { key?: unknown } | null)?.key;
        return typeof key === 'string' ? [key] : [];
      });
      return new Set(keys).size === keys.length;
    },
  });
  compiled = ajv.compile(JSON.parse(readFileSync(JSON_SCHEMA_PATH, 'utf8')) as object);
  return compiled;
}

/** One ajv error as a line naming the offending path. */
function describeError(error: ErrorObject): string {
  const where = error.instancePath.length > 0 ? error.instancePath : '/';
  const params = error.params as Record<string, unknown>;
  const detail =
    typeof params['additionalProperty'] === 'string'
      ? ` (\`${params['additionalProperty']}\`)`
      : Array.isArray(params['allowedValues'])
        ? ` (allowed: ${(params['allowedValues'] as unknown[]).join(', ')})`
        : typeof params['pattern'] === 'string'
          ? ` (pattern ${params['pattern']})`
          : '';
  return `${where} ${error.message ?? 'is invalid'}${detail}`;
}

interface RawOption {
  name: string;
  key?: string;
  description?: string;
  color?: string;
  roles?: Role[];
  written_by?: string[];
}

interface RawField {
  name: string;
  key?: string;
  description?: string;
  location: SchemaField['location'];
  type: SchemaField['type'];
  roles?: Role[];
  pinned_to?: string[];
  verify: SchemaField['verify'];
  written_by?: string[];
  options?: RawOption[];
}

interface RawIssueType {
  name: string;
  key?: string;
  description?: string;
  written_by?: string[];
}

interface RawLabel {
  name: string;
  key?: string;
  exclude?: string[];
  roles?: Role[];
  means?: string;
  color: string;
  description?: string;
  applied_by?: string[];
  removed_by?: string[];
}

interface RawSchema {
  version: 1;
  organization: string;
  project: { number: number; name: string };
  fields: RawField[];
  issue_types: RawIssueType[];
  labels: RawLabel[];
  workflows?: Record<string, boolean>;
}

function optional<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

function normalise(raw: RawSchema): IssueSchema {
  return {
    version: raw.version,
    organization: raw.organization,
    project: { number: raw.project.number, name: raw.project.name },
    fields: raw.fields.map(
      (field): SchemaField => ({
        key: keyOf(field),
        name: field.name,
        ...optional('description', field.description),
        location: field.location,
        type: field.type,
        roles: field.roles ?? [],
        pinnedTo: field.pinned_to ?? [],
        verify: field.verify,
        writtenBy: field.written_by ?? [],
        ...optional(
          'options',
          field.options?.map(
            (option): SchemaOption => ({
              key: keyOf(option),
              name: option.name,
              ...optional('description', option.description),
              ...optional('color', option.color),
              roles: option.roles ?? [],
              writtenBy: option.written_by ?? [],
            }),
          ),
        ),
      }),
    ),
    issueTypes: raw.issue_types.map(
      (type): SchemaIssueType => ({
        key: keyOf(type),
        name: type.name,
        ...optional('description', type.description),
        verify: 'exists',
        writtenBy: type.written_by ?? [],
      }),
    ),
    labels: raw.labels.map(
      (label): SchemaLabel => ({
        key: keyOf(label),
        name: label.name,
        scope: 'all',
        exclude: label.exclude ?? [],
        roles: label.roles ?? [],
        ...optional('means', label.means),
        color: label.color,
        ...optional('description', label.description),
        appliedBy: label.applied_by ?? [],
        removedBy: label.removed_by ?? [],
        verify: 'exists',
      }),
    ),
    workflows: Object.entries(raw.workflows ?? {}).map(([name, enabled]) => ({ name, enabled })),
  };
}

/** Every key that appears twice in one list, after derivation, as problem lines. */
function duplicateKeys(schema: IssueSchema): string[] {
  const lists: Array<[string, ReadonlyArray<{ key: string; name: string }>]> = [
    ['fields', schema.fields],
    ['issue_types', schema.issueTypes],
    ['labels', schema.labels],
    ...schema.fields.flatMap((field, index): Array<[string, SchemaOption[]]> =>
      field.options === undefined ? [] : [[`fields/${index}/options`, field.options]],
    ),
  ];
  return lists.flatMap(([where, entries]) => {
    const seen = new Map<string, string>();
    return entries.flatMap((entry) => {
      const first = seen.get(entry.key);
      seen.set(entry.key, first ?? entry.name);
      return first === undefined
        ? []
        : [`/${where} has two entries sharing the key \`${entry.key}\`: \`${first}\` and \`${entry.name}\``];
    });
  });
}

/**
 * Why one writer entry is not implementable, or null when it is.
 *
 * A writer is `hand`, `github`, or `<verb> [--flag …]` where the verb is one the CLI
 * dispatches and WRITES (`WRITER_VERBS`), and every flag is one that verb accepts.
 */
export function writerProblem(writer: string): string | null {
  if ((NON_VERB_WRITERS as readonly string[]).includes(writer)) return null;
  const [verb = '', ...flags] = writer.split(' ');
  if (!Object.hasOwn(VERB_FLAGS, verb)) return `names \`${verb}\`, which is not a verb this package exports`;
  if (!(WRITER_VERBS as readonly string[]).includes(verb)) return `names \`${verb}\`, which writes nothing to the store`;
  const accepted: readonly string[] = VERB_FLAGS[verb as keyof typeof VERB_FLAGS];
  const unknown = flags.filter((flag) => !accepted.includes(flag.replace(/^--/, '')));
  return unknown.length === 0 ? null : `names ${unknown.join(' ')}, which \`${verb}\` does not accept`;
}

/** Every writer across the schema that no verb, `hand` or `github` implements. */
function writerProblems(schema: IssueSchema): string[] {
  const entries: Array<[string, readonly string[]]> = [
    ...schema.fields.flatMap((field, index): Array<[string, readonly string[]]> => [
      [`/fields/${index}/written_by`, field.writtenBy],
      ...(field.options ?? []).map(
        (option, optionIndex): [string, readonly string[]] => [
          `/fields/${index}/options/${optionIndex}/written_by`,
          option.writtenBy,
        ],
      ),
    ]),
    ...schema.issueTypes.map((type, index): [string, readonly string[]] => [`/issue_types/${index}/written_by`, type.writtenBy]),
    ...schema.labels.flatMap((label, index): Array<[string, readonly string[]]> => [
      [`/labels/${index}/applied_by`, label.appliedBy],
      [`/labels/${index}/removed_by`, label.removedBy],
    ]),
  ];
  return entries.flatMap(([where, writers]) =>
    writers.flatMap((writer) => {
      const problem = writerProblem(writer);
      return problem === null ? [] : [`${where} \`${writer}\` ${problem}`];
    }),
  );
}

/** `pinned_to` naming an undeclared issue type, and a code key the schema dropped. */
function referenceProblems(schema: IssueSchema): string[] {
  const types = new Set(schema.issueTypes.map((type) => type.key));
  const pins = schema.fields.flatMap((field, index) =>
    field.pinnedTo
      .filter((pin) => !types.has(pin))
      .map((pin) => `/fields/${index}/pinned_to names \`${pin}\`, which is not a declared issue type key`),
  );
  const fieldKeys = new Set(schema.fields.map((field) => field.key));
  const labelKeys = new Set(schema.labels.map((label) => label.key));
  const code = [
    ...Object.values(CODE_KEYS.fields)
      .filter((key) => !fieldKeys.has(key))
      .map((key) => `/fields declares no field keyed \`${key}\`, which this package's code reads`),
    ...Object.values(CODE_KEYS.labels)
      .filter((key) => !labelKeys.has(key))
      .map((key) => `/labels declares no label keyed \`${key}\`, which this package's code reads`),
    ...Object.values(CODE_KEYS.issueTypes)
      .filter((key) => !types.has(key))
      .map((key) => `/issue_types declares no issue type keyed \`${key}\`, which this package's code reads`),
  ];
  // The Status picks the verbs write by: each must name exactly one option, or a verb would
  // seed, accept or write a state the schema does not single out.
  const picks = fieldKeys.has(CODE_KEYS.fields.status)
    ? CODE_STATUS_PICKS.flatMap((pick) => {
        const count = statusPickCandidates(schema, pick).length;
        return count === 1 ? [] : [`/fields Status: ${describePick(pick)} must pick exactly one option, and picks ${count}`];
      })
    : [];
  const ordering = schema.fields.filter((field) => field.roles.includes('ordering'));
  const orderingProblems =
    ordering.length === 1 && ordering[0]?.options !== undefined
      ? []
      : [`/fields: the role \`ordering\` must sit on exactly one single-select field, and sits on ${ordering.length}`];
  return [...pins, ...code, ...picks, ...orderingProblems];
}

/**
 * Every derived key that does not match `KEY_PATTERN`, naming the entry and what it derived.
 * An explicit key is the JSON Schema's to check; a derived one only exists after `normalise`.
 */
function derivedKeyProblems(schema: IssueSchema): string[] {
  const entries: Array<[string, { key: string; name: string }]> = [
    ...schema.fields.flatMap((field, index): Array<[string, { key: string; name: string }]> => [
      [`/fields/${index}`, field],
      ...(field.options ?? []).map((option, optionIndex): [string, { key: string; name: string }] => [
        `/fields/${index}/options/${optionIndex}`,
        option,
      ]),
    ]),
    ...schema.issueTypes.map((type, index): [string, { key: string; name: string }] => [`/issue_types/${index}`, type]),
    ...schema.labels.map((label, index): [string, { key: string; name: string }] => [`/labels/${index}`, label]),
  ];
  return entries
    .filter(([, entry]) => !KEY_PATTERN.test(entry.key))
    .map(
      ([where, entry]) =>
        `${where} \`${entry.name}\` derives the key \`${entry.key}\`, which does not match ${KEY_PATTERN.source} — state an explicit \`key:\``,
    );
}

/**
 * How much `parseSchema` checks.
 *
 * - `full` — every check in the file header. What a schema this package's code acts on needs.
 * - `data` — the JSON Schema and the key checks (the derived pattern and uniqueness), and none
 *   of the checks against THIS package's code: writers, code keys, `Status` picks. For a
 *   schema written against other code — the base ref's copy `schema verify --pending` reads.
 */
export type SchemaChecks = 'full' | 'data';

/**
 * Parse and validate schema text. Throws `SchemaError` naming every problem.
 *
 * `source` names the text in the error — a path, or `<base-ref>:issue-schema.yaml` for the
 * copy `schema verify --pending` reads out of git.
 */
export function parseSchema({ text, source, checks = 'full' }: { text: string; source: string; checks?: SchemaChecks }): IssueSchema {
  let raw: unknown;
  try {
    raw = parseYaml(text) as unknown;
  } catch (error) {
    throw new SchemaError({ source, problems: [`does not parse as YAML: ${(error as Error).message}`] });
  }
  const validate = validator();
  if (!validate(raw)) {
    throw new SchemaError({ source, problems: (validate.errors ?? []).map(describeError) });
  }
  const schema = normalise(raw as RawSchema);
  const keyProblems = [...derivedKeyProblems(schema), ...duplicateKeys(schema)];
  const problems = checks === 'data' ? keyProblems : [...keyProblems, ...writerProblems(schema), ...referenceProblems(schema)];
  if (problems.length > 0) throw new SchemaError({ source, problems });
  return schema;
}

/** Load the schema — the bundled `issue-schema.yaml` unless a path is given. */
export function loadSchema({ path = SCHEMA_PATH }: { path?: string } = {}): IssueSchema {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new SchemaError({ source: path, problems: [`could not be read: ${(error as Error).message}`] });
  }
  return parseSchema({ text, source: path });
}
