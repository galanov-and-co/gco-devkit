// `diffSchema(spec, live)`: the ONE definition of drift. A laptop's `schema verify`, the daily
// CI job and the agent hub's scan-time check all call it, so they cannot disagree about what
// drift is. It returns findings, never prose; the CLI formats them.
//
// PURE. It reads nothing — the caller hands it the live store — and a live surface the caller
// did not read is a surface it does not judge: the hub's board scan carries the project and
// the organization's issue fields and no labels (RFC §13), so it passes those two and gets
// no label findings, rather than a false "every label is missing".
//
// `diffSchema` raises TWELVE FINDING CLASSES and no thirteenth; pending mode adds `removed` and
// `key_changed`, which need the base schema and so never come out of `diffSchema`. There is NO
// undeclared-label finding: a label nothing declares is not drift (D18), so a repository's own
// labels are its business — which is why a removed label is judged against the base, in
// pending mode.

import type { IssueSchema, SchemaField } from './types.js';

/** A project field as the live store reports it. */
export interface LiveField {
  name: string;
  /** GitHub's `dataType`: `SINGLE_SELECT`, `DATE`, … and, for system fields, `TITLE`, `ASSIGNEES`, … */
  dataType: string;
  options?: { name: string; description?: string }[];
}

/** One scoped repository's labels. */
export interface LiveRepository {
  name: string;
  labels: string[];
}

/** A label a bot configuration in one repository names. */
export interface LiveBotLabel {
  repository: string;
  /** The configuration file that names it, e.g. `.github/dependabot.yml`. */
  source: string;
  label: string;
}

/** One of the project's built-in workflows as the API lists it. */
export interface LiveWorkflow {
  name: string;
  enabled: boolean;
}

/**
 * The live store, surface by surface. An ABSENT surface is not judged — see the file header.
 * `repositories` is every repository GitHub does not mark archived; the schema's `exclude:`
 * lists are applied here, not by the reader.
 */
export interface LiveStore {
  projectFields?: LiveField[];
  issueFields?: LiveField[];
  issueTypes?: { name: string }[];
  repositories?: LiveRepository[];
  botLabels?: LiveBotLabel[];
  workflows?: LiveWorkflow[];
}

export type Finding =
  | { kind: 'unresolved'; surface: 'project_field' | 'issue_field' | 'issue_type'; key: string; name: string }
  | { kind: 'option_missing'; field: string; fieldName: string; option: string; optionName: string }
  | { kind: 'option_extra'; field: string; fieldName: string; optionName: string }
  /**
   * Organization issue fields only (galanov-and-co/gco-devkit#463): the live option's description does not
   * match what the schema declares. Never raised when the schema leaves an option's
   * description undeclared — an undeclared description is not compared.
   */
  | { kind: 'option_description_mismatch'; field: string; fieldName: string; option: string; optionName: string; expected: string; actual: string | null }
  | { kind: 'label_missing'; label: string; labelName: string; repository: string }
  | { kind: 'undeclared_project_field'; name: string; dataType: string }
  | { kind: 'undeclared_issue_field'; name: string; dataType: string }
  | { kind: 'bot_label_missing'; repository: string; source: string; labelName: string }
  | { kind: 'workflow_enabled_mismatch'; name: string; expected: boolean; actual: boolean }
  | { kind: 'workflow_missing'; name: string; expected: boolean }
  | { kind: 'workflow_undeclared'; name: string; enabled: boolean }
  | { kind: 'workflow_duplicate'; name: string; count: number }
  /**
   * Pending mode only: a declaration the base has and the branch drops, while the store still
   * carries it. An option's `key` is `<field key>/<option key>`; a label names every
   * repository still carrying it.
   */
  | {
      kind: 'removed';
      surface: 'project_field' | 'issue_field' | 'option' | 'issue_type' | 'label';
      key: string;
      name: string;
      repositories?: string[];
    }
  /**
   * Pending mode only: a base field's `key` is gone from the branch, but a branch field on
   * the same surface carries the base field's `name` under a different key — a key-only
   * rename, not a removal, and the store still carries the object under that name either way.
   */
  | { kind: 'key_changed'; surface: SchemaField['location']; fromKey: string; toKey: string; name: string };

export type FindingKind = Finding['kind'];

/** Every finding class, in the order the CLI reports them. */
export const FINDING_KINDS: readonly FindingKind[] = [
  'unresolved',
  'option_missing',
  'option_extra',
  'option_description_mismatch',
  'label_missing',
  'undeclared_project_field',
  'undeclared_issue_field',
  'bot_label_missing',
  'workflow_enabled_mismatch',
  'workflow_missing',
  'workflow_undeclared',
  'workflow_duplicate',
  'removed',
  'key_changed',
];

/**
 * The project field data types a person creates. Everything else a project reports — `TITLE`,
 * `ASSIGNEES`, `LABELS`, `REPOSITORY`, … — is a system field no schema declares.
 */
export const CUSTOM_PROJECT_FIELD_TYPES: readonly string[] = ['SINGLE_SELECT', 'DATE', 'TEXT', 'NUMBER', 'ITERATION'];

/**
 * The live field a declared field resolves to, on its own surface.
 *
 * AN ISSUE FIELD PROJECTED INTO THE PROJECT reports under the same name with no options, so a
 * project-side single-select resolves to the candidate that carries options, never to an
 * empty projection that merely shares the name.
 */
function resolveField(field: SchemaField, live: readonly LiveField[]): LiveField | undefined {
  const named = live.filter((candidate) => candidate.name === field.name);
  if (field.type !== 'single_select') return named[0];
  return named.find((candidate) => (candidate.options ?? []).length > 0) ?? named[0];
}

function fieldFindings(spec: IssueSchema, live: LiveStore): Finding[] {
  const findings: Finding[] = [];
  for (const field of spec.fields) {
    const surface = field.location === 'project_field' ? live.projectFields : live.issueFields;
    if (surface === undefined) continue;
    const found = resolveField(field, surface);
    if (found === undefined) {
      findings.push({ kind: 'unresolved', surface: field.location, key: field.key, name: field.name });
      continue;
    }
    if (field.verify !== 'exact' || field.options === undefined) continue;
    const liveOptions = (found.options ?? []).map((option) => option.name);
    for (const option of field.options) {
      if (!liveOptions.includes(option.name)) {
        findings.push({
          kind: 'option_missing',
          field: field.key,
          fieldName: field.name,
          option: option.key,
          optionName: option.name,
        });
      }
    }
    const declared = new Set(field.options.map((option) => option.name));
    for (const name of liveOptions) {
      if (!declared.has(name)) {
        findings.push({ kind: 'option_extra', field: field.key, fieldName: field.name, optionName: name });
      }
    }
    // Descriptions: organization issue fields only (galanov-and-co/gco-devkit#463) — a project-field option's
    // description is not read here. Compared only where the schema declares one; an option
    // the schema leaves undeclared, or one absent live (already an `option_missing`), is
    // never judged on its description.
    if (field.location === 'issue_field') {
      for (const option of field.options) {
        if (option.description === undefined) continue;
        const liveOption = (found.options ?? []).find((candidate) => candidate.name === option.name);
        if (liveOption === undefined) continue;
        if (liveOption.description !== option.description) {
          findings.push({
            kind: 'option_description_mismatch',
            field: field.key,
            fieldName: field.name,
            option: option.key,
            optionName: option.name,
            expected: option.description,
            actual: liveOption.description ?? null,
          });
        }
      }
    }
  }
  return findings;
}

function issueTypeFindings(spec: IssueSchema, live: LiveStore): Finding[] {
  if (live.issueTypes === undefined) return [];
  const names = new Set(live.issueTypes.map((type) => type.name));
  return spec.issueTypes
    .filter((type) => !names.has(type.name))
    .map((type): Finding => ({ kind: 'unresolved', surface: 'issue_type', key: type.key, name: type.name }));
}

function labelFindings(spec: IssueSchema, live: LiveStore): Finding[] {
  if (live.repositories === undefined) return [];
  const repositories = live.repositories;
  return spec.labels.flatMap((label) =>
    repositories
      .filter((repository) => !label.exclude.includes(repository.name) && !repository.labels.includes(label.name))
      .map(
        (repository): Finding => ({
          kind: 'label_missing',
          label: label.key,
          labelName: label.name,
          repository: repository.name,
        }),
      ),
  );
}

function undeclaredFindings(spec: IssueSchema, live: LiveStore): Finding[] {
  const declared = (location: SchemaField['location']): Set<string> =>
    new Set(spec.fields.filter((field) => field.location === location).map((field) => field.name));
  const projectNames = declared('project_field');
  const issueNames = declared('issue_field');

  const project = (live.projectFields ?? [])
    .filter((field) => CUSTOM_PROJECT_FIELD_TYPES.includes(field.dataType))
    // A declared ISSUE field projected into the project is that field, not a project one.
    .filter((field) => !projectNames.has(field.name) && !issueNames.has(field.name))
    .map((field): Finding => ({ kind: 'undeclared_project_field', name: field.name, dataType: field.dataType }));
  const issue = (live.issueFields ?? [])
    .filter((field) => !issueNames.has(field.name))
    .map((field): Finding => ({ kind: 'undeclared_issue_field', name: field.name, dataType: field.dataType }));
  return [...project, ...issue];
}

function botLabelFindings(live: LiveStore): Finding[] {
  if (live.botLabels === undefined || live.repositories === undefined) return [];
  const byName = new Map(live.repositories.map((repository) => [repository.name, new Set(repository.labels)]));
  const seen = new Set<string>();
  return live.botLabels.flatMap((entry): Finding[] => {
    const labels = byName.get(entry.repository);
    const id = JSON.stringify([entry.repository, entry.source, entry.label]);
    if (labels === undefined || labels.has(entry.label) || seen.has(id)) return [];
    seen.add(id);
    return [{ kind: 'bot_label_missing', repository: entry.repository, source: entry.source, labelName: entry.label }];
  });
}

/**
 * The built-in workflows against the `workflows:` block, by name. A name the API lists more than
 * once is its own finding: keyed by name, the copies would collapse into whichever was read last.
 */
function workflowFindings(spec: IssueSchema, live: LiveStore): Finding[] {
  if (live.workflows === undefined) return [];
  const counts = new Map<string, number>();
  for (const workflow of live.workflows) counts.set(workflow.name, (counts.get(workflow.name) ?? 0) + 1);
  const duplicates = [...counts].flatMap(([name, count]): Finding[] => (count > 1 ? [{ kind: 'workflow_duplicate', name, count }] : []));
  const byName = new Map(live.workflows.map((workflow) => [workflow.name, workflow.enabled]));
  const declared = new Set(spec.workflows.map((workflow) => workflow.name));
  return [
    ...spec.workflows.flatMap((workflow): Finding[] => {
      const actual = byName.get(workflow.name);
      if (actual === undefined) return [{ kind: 'workflow_missing', name: workflow.name, expected: workflow.enabled }];
      return actual === workflow.enabled
        ? []
        : [{ kind: 'workflow_enabled_mismatch', name: workflow.name, expected: workflow.enabled, actual }];
    }),
    ...live.workflows
      .filter((workflow, index) => !declared.has(workflow.name) && live.workflows?.findIndex((other) => other.name === workflow.name) === index)
      .map((workflow): Finding => ({ kind: 'workflow_undeclared', name: workflow.name, enabled: workflow.enabled })),
    ...duplicates,
  ];
}

/** Compare the declaration with the live store. An empty array is a match. */
export function diffSchema(spec: IssueSchema, live: LiveStore): Finding[] {
  const findings = [
    ...fieldFindings(spec, live),
    ...issueTypeFindings(spec, live),
    ...labelFindings(spec, live),
    ...undeclaredFindings(spec, live),
    ...botLabelFindings(live),
    ...workflowFindings(spec, live),
  ];
  return FINDING_KINDS.flatMap((kind) => findings.filter((finding) => finding.kind === kind));
}

// ─── Pending mode (D17) ─────────────────────────────────────────────────────────────────────
//
// `schema verify --pending <base-ref>` holds TWO schemas, the base's and the branch's, and
// judges the store against the branch's with what the pull request itself changed in view.
// Identity is the KEY; a field's `location` is compared separately.
//
// | The branch, relative to its base | Pending mode |
// |---|---|
// | adds a field, option, issue type, label or workflow | its absence from the store is tolerated |
// | moves a field to the other `location` and changes nothing else | its absence at the new location, and the old object still standing, are tolerated |
// | removes a declaration the store still carries | a `removed` finding |
// | removes a declaration the store no longer carries | consistent: no finding |
// | changes a field's `key` while its `name` and `location` stay the same | a `key_changed` finding naming both keys |
// | renames, retypes, or changes an option set, or a workflow's `enabled` | never tolerated |
//
// A relocation IGNORES `pinned_to`, which only an issue field carries: plan step 4.3 moves
// `Priority`, `Effort` and `Groomed` to `location: issue_field` with `pinned_to` in the same
// edit, and step 4.7 merges that pull request before step 4.8 creates the fields.

/**
 * What a branch's schema adds or relocates relative to its base: the identities
 * `schema verify --pending` treats as expected-absent (D17).
 *
 * An object is added when no object with its KEY exists in the base. A name changed under an
 * unchanged key is a CHANGE, not an addition, so it is never tolerated.
 */
export interface PendingAdditions {
  fields: Set<string>;
  /** `<field key>/<option key>`, including every option of an added field. */
  options: Set<string>;
  issueTypes: Set<string>;
  labels: Set<string>;
  /** Workflow names: a workflow has no key, and its name is what the API lists. */
  workflows: Set<string>;
  /** Field key → where it was and what it was called at base, for a pure relocation. */
  relocations: Map<string, { from: SchemaField['location']; name: string }>;
}

/** A field with its location stripped, for comparing everything a relocation must not change. */
function withoutLocation(field: SchemaField): string {
  // `JSON.stringify` drops a key whose value is `undefined`.
  return JSON.stringify({ ...field, location: undefined, pinnedTo: undefined });
}

export function pendingAdditions({ base, branch }: { base: IssueSchema; branch: IssueSchema }): PendingAdditions {
  const baseFields = new Map(base.fields.map((field) => [field.key, field]));
  const additions: PendingAdditions = {
    fields: new Set(),
    options: new Set(),
    issueTypes: new Set(),
    labels: new Set(),
    workflows: new Set(),
    relocations: new Map(),
  };
  for (const field of branch.fields) {
    const before = baseFields.get(field.key);
    if (before === undefined) additions.fields.add(field.key);
    else if (before.location !== field.location && withoutLocation(before) === withoutLocation(field)) {
      additions.relocations.set(field.key, { from: before.location, name: before.name });
    }
    const baseOptions = new Set((before?.options ?? []).map((option) => option.key));
    for (const option of field.options ?? []) {
      if (!baseOptions.has(option.key)) additions.options.add(`${field.key}/${option.key}`);
    }
  }
  const baseTypes = new Set(base.issueTypes.map((type) => type.key));
  for (const type of branch.issueTypes) if (!baseTypes.has(type.key)) additions.issueTypes.add(type.key);
  const baseLabels = new Set(base.labels.map((label) => label.key));
  for (const label of branch.labels) if (!baseLabels.has(label.key)) additions.labels.add(label.key);
  const baseWorkflows = new Set(base.workflows.map((workflow) => workflow.name));
  for (const workflow of branch.workflows) if (!baseWorkflows.has(workflow.name)) additions.workflows.add(workflow.name);
  return additions;
}

/** Whether a relocated field's OLD live object is the one this undeclared finding names. */
function isRelocationLeftover(
  additions: PendingAdditions,
  { from, name }: { from: SchemaField['location']; name: string },
): boolean {
  return [...additions.relocations.values()].some((relocation) => relocation.from === from && relocation.name === name);
}

/** Whether one finding is exactly the absence of something the branch adds or relocates. */
export function isPendingAddition(finding: Finding, additions: PendingAdditions): boolean {
  switch (finding.kind) {
    case 'unresolved':
      if (finding.surface === 'issue_type') return additions.issueTypes.has(finding.key);
      return additions.fields.has(finding.key) || additions.relocations.has(finding.key);
    case 'option_missing':
      return additions.options.has(`${finding.field}/${finding.option}`);
    case 'label_missing':
      return additions.labels.has(finding.label);
    case 'undeclared_project_field':
      return isRelocationLeftover(additions, { from: 'project_field', name: finding.name });
    case 'undeclared_issue_field':
      return isRelocationLeftover(additions, { from: 'issue_field', name: finding.name });
    case 'workflow_missing':
      return additions.workflows.has(finding.name);
    default:
      // An extra option, a missing bot label, a removal, a key change: never an addition.
      // None is tolerated in either mode.
      return false;
  }
}

/** Split findings into what still fails and what the branch's own additions account for. */
export function partitionPending({
  findings,
  additions,
}: {
  findings: readonly Finding[];
  additions: PendingAdditions;
}): { drift: Finding[]; tolerated: Finding[] } {
  return {
    drift: findings.filter((finding) => !isPendingAddition(finding, additions)),
    tolerated: findings.filter((finding) => isPendingAddition(finding, additions)),
  };
}

/** The live surface a field at `location` sits on, or undefined when the caller did not read it. */
function surfaceOf(live: LiveStore, location: SchemaField['location']): readonly LiveField[] | undefined {
  return location === 'project_field' ? live.projectFields : live.issueFields;
}

function removedFieldFindings({ base, branch, live }: { base: IssueSchema; branch: IssueSchema; live: LiveStore }): Finding[] {
  const branchFields = new Map(branch.fields.map((field) => [field.key, field]));
  return base.fields.flatMap((before): Finding[] => {
    const after = branchFields.get(before.key);
    if (after === undefined) {
      const surface = surfaceOf(live, before.location);
      if (surface === undefined || resolveField(before, surface) === undefined) return [];
      const renamedTo = branch.fields.find(
        (field) => field.location === before.location && field.name === before.name && field.key !== before.key,
      );
      if (renamedTo !== undefined) {
        return [{ kind: 'key_changed', surface: before.location, fromKey: before.key, toKey: renamedTo.key, name: before.name }];
      }
      return [{ kind: 'removed', surface: before.location, key: before.key, name: before.name }];
    }
    const surface = surfaceOf(live, after.location);
    const found = surface === undefined ? undefined : resolveField(after, surface);
    if (found === undefined) return [];
    const kept = new Set((after.options ?? []).map((option) => option.key));
    const liveOptions = new Set((found.options ?? []).map((option) => option.name));
    return (before.options ?? [])
      .filter((option) => !kept.has(option.key) && liveOptions.has(option.name))
      .map((option): Finding => ({ kind: 'removed', surface: 'option', key: `${after.key}/${option.key}`, name: `${after.name}: ${option.name}` }));
  });
}

/**
 * Every declaration present at base and absent at branch that the store STILL CARRIES, as a
 * `removed` finding. A removal whose object is already gone from the store is consistent —
 * "removal means the store still carries an object nothing declares" (D17) — so the pull
 * request that drops a declaration after its object was deleted by hand passes.
 *
 * A surface the caller did not read is not judged, as in `diffSchema`.
 */
export function pendingRemovals({ base, branch, live }: { base: IssueSchema; branch: IssueSchema; live: LiveStore }): Finding[] {
  const typeKeys = new Set(branch.issueTypes.map((type) => type.key));
  const liveTypes = new Set((live.issueTypes ?? []).map((type) => type.name));
  const types = live.issueTypes === undefined
    ? []
    : base.issueTypes
        .filter((type) => !typeKeys.has(type.key) && liveTypes.has(type.name))
        .map((type): Finding => ({ kind: 'removed', surface: 'issue_type', key: type.key, name: type.name }));
  const labelKeys = new Set(branch.labels.map((label) => label.key));
  const repositories = live.repositories ?? [];
  const labels = live.repositories === undefined
    ? []
    : base.labels.flatMap((label): Finding[] => {
        if (labelKeys.has(label.key)) return [];
        const carrying = repositories.filter((repository) => repository.labels.includes(label.name)).map((repository) => repository.name);
        return carrying.length === 0 ? [] : [{ kind: 'removed', surface: 'label', key: label.key, name: label.name, repositories: carrying }];
      });
  return [...removedFieldFindings({ base, branch, live }), ...types, ...labels];
}

/**
 * Pending mode end to end: the branch's strict findings, less what its additions and
 * relocations account for, plus every removal the store still carries.
 */
export function diffPending({ base, branch, live }: { base: IssueSchema; branch: IssueSchema; live: LiveStore }): {
  drift: Finding[];
  tolerated: Finding[];
} {
  const { drift, tolerated } = partitionPending({ findings: diffSchema(branch, live), additions: pendingAdditions({ base, branch }) });
  const all = [...drift, ...pendingRemovals({ base, branch, live })];
  return { drift: FINDING_KINDS.flatMap((kind) => all.filter((finding) => finding.kind === kind)), tolerated };
}
