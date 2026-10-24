// `schema apply`: close the drift `diffSchema` found, ADDITIVELY, and only where creating is
// the whole of the change (plan step 2.10).
//
// | Finding | What apply does |
// |---|---|
// | `label_missing` | creates the label in that repository, with the schema's colour and description |
// | `unresolved` issue field | creates the organization issue field, with its options |
// | `option_missing` | REFUSES — see below — and reports it |
// | `unresolved` project field or issue type | reports it; apply creates neither |
// | `option_extra`, `undeclared_*` | reports it; apply never removes, renames or reorders |
// | `bot_label_missing` | reports it; a bot's labels are not the schema's to create |
// | `workflow_*` | reports it; a workflow is configured in the web UI only, and no mutation enables one |
//
// AN OPTION ADD IS REFUSED ON BOTH SURFACES. Neither has an additive mutation:
// `updateIssueField` takes the whole option list, and `updateProjectV2Field` replaces a
// single-select's list — the resubmission that wiped every item's value in
// galanov-and-co/gco-portfolio#36.
//
// THE REFUSAL IS NO LONGER "UNMEASURED", and it still stands. Measured on a throwaway project
// 2026-09-15 (plan step 4.1(d)):
//
// | Resubmit | Item values | Option ids | Cost |
// |---|---|---|---|
// | carrying every live option's `id` | preserved | preserved | 1 point |
// | without ids | WIPED | all reissued | 1 point |
//
// So the project surface COULD be made safe, by reading the field and resubmitting its live
// options with their ids. It is not, for two reasons. The issue surface cannot be made safe at
// all — `IssueFieldSingleSelectOptionInput` has no `id` member, so option identity cannot be
// preserved by construction — and a rule that holds on one surface and not the other is a rule
// nobody can state. And the two rows above differ by one omitted field: the safe path and the
// board-wiping path are the same mutation, so the refusal is what keeps a gate from being one
// edit away from #36. Nothing in the migration needs an option add; the add is made by hand.
// Lifting it is tracked as galanov-and-co/gco-devkit#396.

import { batchAlias } from '../board.js';
import { runGraphql, type VerbContext } from '../context.js';
import { graphqlString } from '../gh.js';
import type { Finding } from './diff.js';
import type { LiveSnapshot } from './read-live.js';
import type { IssueSchema, SchemaField, SchemaLabel } from './types.js';

export type ApplyAction =
  | { kind: 'create_label'; repository: string; repositoryId: string; label: SchemaLabel }
  | { kind: 'create_issue_field'; organizationId: string; field: SchemaField };

export interface ApplyPlan {
  actions: ApplyAction[];
  /** Drift apply could close in principle but will not: an option add. One line each. */
  refused: string[];
  /** Drift apply never touches: undeclared objects, extra options, uncreatable surfaces. */
  reported: string[];
}

/** Mutations per aliased request. */
export const APPLY_BATCH_SIZE = 50;

/** `schema apply`'s one-line description of an action, for the dry run and the result. */
export function describeAction(action: ApplyAction): string {
  return action.kind === 'create_label'
    ? `create label \`${action.label.name}\` in ${action.repository}`
    : `create organization issue field \`${action.field.name}\` (${action.field.type}` +
        `${action.field.options === undefined ? '' : `, options: ${action.field.options.map((option) => option.name).join(', ')}`})`;
}

/** Decide what apply would do about each finding. Pure. */
export function planApply({
  spec,
  live,
  findings,
}: {
  spec: IssueSchema;
  live: Pick<LiveSnapshot, 'organizationId' | 'repositoryIds'>;
  findings: readonly Finding[];
}): ApplyPlan {
  const plan: ApplyPlan = { actions: [], refused: [], reported: [] };
  for (const finding of findings) {
    switch (finding.kind) {
      case 'label_missing': {
        const label = spec.labels.find((entry) => entry.key === finding.label);
        const repositoryId = live.repositoryIds.get(finding.repository);
        if (label === undefined || repositoryId === undefined) {
          plan.reported.push(`${finding.repository}: label \`${finding.labelName}\` is missing and could not be addressed`);
          break;
        }
        plan.actions.push({ kind: 'create_label', repository: finding.repository, repositoryId, label });
        break;
      }
      case 'unresolved': {
        const field = spec.fields.find((entry) => entry.key === finding.key);
        if (finding.surface === 'issue_field' && field !== undefined) {
          plan.actions.push({ kind: 'create_issue_field', organizationId: live.organizationId, field });
          break;
        }
        plan.reported.push(
          `${finding.surface === 'issue_type' ? 'issue type' : 'project field'} \`${finding.name}\` does not exist; ` +
            'apply creates neither — create it by hand',
        );
        break;
      }
      case 'option_missing':
        plan.refused.push(
          `option \`${finding.optionName}\` on \`${finding.fieldName}\` is missing: NOT added — the only mutation replaces ` +
            'the whole option list (galanov-and-co/gco-portfolio#36). Add it by hand, or lift this refusal with a measurement',
        );
        break;
      case 'option_extra':
        plan.reported.push(`option \`${finding.optionName}\` on \`${finding.fieldName}\` is undeclared; apply never removes it`);
        break;
      case 'undeclared_project_field':
        plan.reported.push(`project field \`${finding.name}\` is undeclared; apply never removes it`);
        break;
      case 'undeclared_issue_field':
        plan.reported.push(`organization issue field \`${finding.name}\` is undeclared; apply never removes it`);
        break;
      case 'removed':
        // Pending mode only; apply closes strict drift, where no removal can be seen.
        plan.reported.push(`${finding.surface.replace('_', ' ')} \`${finding.name}\` is no longer declared; apply never removes it`);
        break;
      case 'key_changed':
        // Pending mode only; apply closes strict drift, where no key change can be seen.
        plan.reported.push(`${finding.surface.replace('_', ' ')} \`${finding.name}\` changed key; apply never renames it`);
        break;
      case 'bot_label_missing':
        plan.reported.push(
          `${finding.repository}: \`${finding.labelName}\`, named by ${finding.source}, does not exist; ` +
            'apply creates only declared labels',
        );
        break;
      case 'workflow_enabled_mismatch':
        plan.reported.push(
          `project workflow \`${finding.name}\` is ${finding.actual ? 'on' : 'off'}, declared ${finding.expected ? 'on' : 'off'}; ` +
            "apply never changes a workflow — set it on the project's Workflows page",
        );
        break;
      case 'workflow_missing':
        plan.reported.push(
          `project workflow \`${finding.name}\` is not listed; apply never configures a workflow — configure it on the project's Workflows page`,
        );
        break;
      case 'workflow_undeclared':
        plan.reported.push(`project workflow \`${finding.name}\` is undeclared; apply never changes a workflow`);
        break;
      case 'workflow_duplicate':
        plan.reported.push(
          `project workflow \`${finding.name}\` is listed ${finding.count} times; apply never changes a workflow — remove the duplicate on the project's Workflows page`,
        );
        break;
    }
  }
  return plan;
}

const ISSUE_FIELD_DATA_TYPES: Record<SchemaField['type'], string> = {
  single_select: 'SINGLE_SELECT',
  date: 'DATE',
  text: 'TEXT',
  number: 'NUMBER',
};

/** One action as a root mutation field. Every value here is schema data or a node id. */
export function actionCall(action: ApplyAction): string {
  if (action.kind === 'create_label') {
    const description = action.label.description === undefined ? '' : `, description: ${graphqlString(action.label.description)}`;
    return (
      `createLabel(input: { repositoryId: ${graphqlString(action.repositoryId)}, ` +
      `name: ${graphqlString(action.label.name)}, color: ${graphqlString(action.label.color)}${description} }) ` +
      '{ label { id name } }'
    );
  }
  const { field } = action;
  const options =
    field.options === undefined
      ? ''
      : `, options: [${field.options
          .map(
            (option, index) =>
              `{ name: ${graphqlString(option.name)}, color: ${option.color ?? 'GRAY'}, priority: ${index + 1}` +
              `${option.description === undefined ? '' : `, description: ${graphqlString(option.description)}`} }`,
          )
          .join(', ')}]`;
  const description = field.description === undefined ? '' : `, description: ${graphqlString(field.description)}`;
  return (
    `createIssueField(input: { ownerId: ${graphqlString(action.organizationId)}, name: ${graphqlString(field.name)}, ` +
    `dataType: ${ISSUE_FIELD_DATA_TYPES[field.type]}${description}${options} }) { issueField { ${CREATED_ISSUE_FIELD} } }`
  );
}

/** `issueField` is a union; one fragment per type apply can create. */
const CREATED_ISSUE_FIELD = ['IssueFieldDate', 'IssueFieldText', 'IssueFieldNumber', 'IssueFieldSingleSelect']
  .map((type) => `... on ${type} { id name }`)
  .join(' ');

/**
 * Why an answered creation did not land, or `undefined` when it did. A non-null payload says only
 * that GitHub answered: on 2026-09-16 it answered `{ clientMutationId: null }` for a Priority field
 * it never created (gco-devkit#400). The created object, with an id and the name asked for, is the
 * evidence.
 */
function unlandedReason(action: ApplyAction, payload: unknown): string | undefined {
  const [key, noun, wanted] =
    action.kind === 'create_label' ? (['label', 'label', action.label.name] as const) : (['issueField', 'issue field', action.field.name] as const);
  const created = (payload as Record<string, unknown>)[key] as { id?: unknown; name?: unknown } | null | undefined;
  if (typeof created?.id !== 'string' || created.id === '') return `GitHub answered without the created ${noun}`;
  if (created.name !== wanted) return `GitHub returned ${noun} \`${String(created.name)}\`, not \`${wanted}\``;
  return undefined;
}

export function buildApplyBatch(actions: readonly ApplyAction[]): string {
  return `mutation { ${actions.map((action, index) => `${batchAlias(index)}: ${actionCall(action)}`).join(' ')} }`;
}

export interface ApplyResult {
  landed: ApplyAction[];
  failed: Array<{ action: ApplyAction; reason: string }>;
}

/**
 * Execute the plan, 50 actions per aliased request. A batch with any failure stops the run:
 * nothing after it is sent, and every action of that batch is accounted for.
 */
export async function executeApply({
  context,
  actions,
}: {
  context: VerbContext;
  actions: readonly ApplyAction[];
}): Promise<ApplyResult> {
  const result: ApplyResult = { landed: [], failed: [] };
  for (let start = 0; start < actions.length; start += APPLY_BATCH_SIZE) {
    const batch = actions.slice(start, start + APPLY_BATCH_SIZE);
    const answered = await runGraphql({ context, query: buildApplyBatch(batch) });
    const data = answered.ok ? answered.data : {};
    for (const [index, action] of batch.entries()) {
      const alias = batchAlias(index);
      const payload = data[alias];
      const messages = answered.errors.filter((error) => error.field === alias).map((error) => error.message);
      if (payload !== null && payload !== undefined) {
        const unlanded = unlandedReason(action, payload);
        if (unlanded === undefined) result.landed.push(action);
        else result.failed.push({ action, reason: [unlanded, ...messages].join('; ') });
        continue;
      }
      result.failed.push({
        action,
        reason: messages.length > 0 ? messages.join('; ') : answered.ok ? 'GitHub gave no reason' : (answered.message[0] ?? 'the request failed'),
      });
    }
    if (result.failed.length > 0) return result;
  }
  return result;
}
