// `diffSchema(spec, live)`: the ONE definition of drift. A laptop's `schema verify`, the daily
// CI job and the agent hub's scan-time check all call it, so they cannot disagree about what
// drift is. It returns findings, never prose; the CLI formats them.
//
// PURE. It reads nothing — the caller hands it the live store — and a live surface the caller
// did not read is a surface it does not judge: the hub's board scan carries the project and
// the organization's issue fields and no labels (RFC §13), so it passes those two and gets
// no label findings, rather than a false "every label is missing".
//
// `diffSchema` raises TWELVE FINDING CLASSES and no thirteenth. There is NO undeclared-label
// finding: a label nothing declares is not drift (D18), so a repository's own labels are its
// business.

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
  | { kind: 'workflow_duplicate'; name: string; count: number };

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
