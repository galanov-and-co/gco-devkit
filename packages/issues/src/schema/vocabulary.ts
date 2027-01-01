// The loaded schema, read the way code reads it: by KEY, by ROLE and by WRITER, never by a
// display string.
//
// Every name a verb writes, compares or prints comes out of `issue-schema.yaml` through
// these functions. The loader has already refused a schema that drops a code key or breaks
// a cardinality below, so each lookup here is total over a schema that loaded.

import { CODE_KEYS, ROLES, type FieldKey, type IssueSchema, type Role, type SchemaField, type SchemaOption } from './types.js';

/** The field a code key names. */
export function codeField(schema: IssueSchema, key: FieldKey): SchemaField {
  const field = schema.fields.find((entry) => entry.key === key);
  if (field === undefined) throw new Error(`issue schema: no field keyed \`${key}\` — the loader should have refused it`);
  return field;
}

/** A code field's display name — what the board and the resolver match. */
export function fieldName(schema: IssueSchema, key: FieldKey): string {
  return codeField(schema, key).name;
}

/** A code field's options, in declared order (for `ordering`, the first is the highest). */
export function fieldOptions(schema: IssueSchema, key: FieldKey): SchemaOption[] {
  return codeField(schema, key).options ?? [];
}

/** The options of a code field that carry a role. */
export function optionsWithRole(schema: IssueSchema, { field, role }: { field: FieldKey; role: Role }): SchemaOption[] {
  return fieldOptions(schema, field).filter((option) => option.roles.includes(role));
}

/** Whether a writer entry names this verb — `set --priority` names `set`. */
function namesVerb(writer: string, verb: string): boolean {
  return writer.split(' ')[0] === verb;
}

/** The options of a code field a verb writes, per `written_by`. */
export function optionsWrittenBy(schema: IssueSchema, { field, verb }: { field: FieldKey; verb: string }): SchemaOption[] {
  return fieldOptions(schema, field).filter((option) => option.writtenBy.some((writer) => namesVerb(writer, verb)));
}

/**
 * The ONE `Status` option a role or a writer picks, for the verbs that write it. The loader
 * refuses a schema where any of these is not exactly one — see `CODE_STATUS_PICKS`.
 */
export function statusPick(schema: IssueSchema, pick: StatusPick): SchemaOption {
  const found = statusPickCandidates(schema, pick);
  const [option] = found;
  if (option === undefined || found.length !== 1) {
    throw new Error(`issue schema: ${describePick(pick)} picks ${found.length} Status options — the loader should have refused it`);
  }
  return option;
}

export type StatusPick = { role: Role } | { writtenBy: string } | { key: string };

/**
 * The picks this package's verbs make on `Status`, each of which must resolve to exactly one
 * option: the state `capture`, `add` and `link` seed for an open issue; the terminal state
 * `add` and `link` seed for a closed one, and `schema verify` expects of every closed item;
 * the state `ready` writes and `start` accepts; what `start` and `park` write; and `Blocked`,
 * which `ready` warns about clearing.
 */
export const CODE_STATUS_PICKS: readonly StatusPick[] = [
  { role: 'entry-state' },
  { role: 'terminal' },
  { role: 'startable' },
  { writtenBy: 'start' },
  { writtenBy: 'park' },
  { key: CODE_KEYS.statusOptions.blocked },
];

export function statusPickCandidates(schema: IssueSchema, pick: StatusPick): SchemaOption[] {
  const field = CODE_KEYS.fields.status;
  if ('role' in pick) return optionsWithRole(schema, { field, role: pick.role });
  if ('writtenBy' in pick) return optionsWrittenBy(schema, { field, verb: pick.writtenBy });
  return fieldOptions(schema, field).filter((option) => option.key === pick.key);
}

export function describePick(pick: StatusPick): string {
  if ('role' in pick) return `the role \`${pick.role}\``;
  if ('writtenBy' in pick) return `written_by \`${pick.writtenBy}\``;
  return `the key \`${pick.key}\``;
}

/** The display name of the label a code key names. */
function labelName(schema: IssueSchema, key: string): string {
  const label = schema.labels.find((entry) => entry.key === key);
  if (label === undefined) throw new Error(`issue schema: no label keyed \`${key}\` — the loader should have refused it`);
  return label.name;
}

/** The triage label's display name. */
export function triageLabel(schema: IssueSchema): string {
  return labelName(schema, CODE_KEYS.labels.triage);
}

/** The escalation label's display name — what `set --escalate` applies and `set --resolve` removes. */
export function escalationLabel(schema: IssueSchema): string {
  return labelName(schema, CODE_KEYS.labels.escalation);
}

/** The display names of the two labels saying who filed an issue. */
export function originLabels(schema: IssueSchema): { human: string; agent: string } {
  return { human: labelName(schema, CODE_KEYS.labels.fromHuman), agent: labelName(schema, CODE_KEYS.labels.fromAgent) };
}

/** The issue type `capture` files when `--type` is not given. */
export function defaultIssueType(schema: IssueSchema): string {
  const type = schema.issueTypes.find((entry) => entry.key === CODE_KEYS.issueTypes.default);
  if (type === undefined) throw new Error('issue schema: no default issue type — the loader should have refused it');
  return type.name;
}

/** A choice a flag may name by key or by display name. */
export interface Choice {
  key: string;
  name: string;
}

/**
 * The choice a flag value names, matched case-insensitively against each choice's key and
 * display name: `xs`, `XS` and `Xs` all name `XS`. `null` on a miss.
 */
export function resolveChoice(choices: readonly Choice[], input: string): Choice | null {
  const wanted = input.trim().toLowerCase();
  return choices.find((choice) => choice.key.toLowerCase() === wanted || choice.name.toLowerCase() === wanted) ?? null;
}

/** The display names of a list of choices, as a usage placeholder: `P0|P1|P2|P3`. */
export function choiceList(choices: readonly Choice[]): string {
  return choices.map((choice) => choice.name).join('|');
}

/** The `--priority` placeholder a refusal prints, from the schema: `<P0|P1|P2|P3>`. */
export function priorityPlaceholder(schema: IssueSchema): string {
  return `<${choiceList(fieldOptions(schema, CODE_KEYS.fields.priority))}>`;
}

/** Every choice in both forms, for a refusal: `XS (xs), S (s), …`. */
export function bothForms(choices: readonly Choice[]): string {
  return choices.map((choice) => `${choice.name} (${choice.key})`).join(', ');
}

/**
 * The typed enums, built from KEYS: what a consumer iterates and compares instead
 * of display strings. `name` stays data — look it up here when you need to print or match it.
 */
export interface SchemaEnums {
  roles: readonly Role[];
  fields: string[];
  /** Option keys per field key, in declared order. */
  options: Record<string, string[]>;
  issueTypes: string[];
  labels: string[];
}

export function schemaEnums(schema: IssueSchema): SchemaEnums {
  return {
    roles: ROLES,
    fields: schema.fields.map((field) => field.key),
    options: Object.fromEntries(
      schema.fields.filter((field) => field.options !== undefined).map((field) => [field.key, (field.options ?? []).map((option) => option.key)]),
    ),
    issueTypes: schema.issueTypes.map((type) => type.key),
    labels: schema.labels.map((label) => label.key),
  };
}
