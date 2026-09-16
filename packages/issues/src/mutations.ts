// Every write this package makes, as a GraphQL document.
//
// Each replaces a `gh` subcommand `gco-portfolio/scripts/work.mjs` shelled out to, for the
// reason D6 records: a `gh project` / `gh issue` call cannot select `rateLimit`, so its cost
// is invisible to the budget. Free text travels as a VARIABLE (`$title`, `$body`), never
// inlined — a raw newline is not legal inside a GraphQL string literal.

import { batchAlias } from './board.js';
import { graphqlString } from './gh.js';

/** A project field write: a single-select option, or a date. */
export type FieldValue = { optionId: string } | { date: string };

function fieldValueInput(value: FieldValue): string {
  return 'optionId' in value
    ? `{ singleSelectOptionId: ${graphqlString(value.optionId)} }`
    : `{ date: ${graphqlString(value.date)} }`;
}

export interface FieldWrite {
  projectId: string;
  itemId: string;
  fieldId: string;
  value: FieldValue;
}

function setFieldCall(write: FieldWrite): string {
  return (
    'updateProjectV2ItemFieldValue(input: { ' +
    `projectId: ${graphqlString(write.projectId)}, itemId: ${graphqlString(write.itemId)}, ` +
    `fieldId: ${graphqlString(write.fieldId)}, value: ${fieldValueInput(write.value)} }) ` +
    '{ projectV2Item { id } }'
  );
}

/** One field value on one project item — replaces `gh project item-edit`. */
export function buildSetFieldMutation(write: FieldWrite): string {
  return `mutation { ${setFieldCall(write)} }`;
}

/**
 * Many field writes in one request, each under a bare index-derived alias (`o0`, `o1`, …).
 *
 * Root mutation fields execute serially, and one that fails nulls only its own alias — so
 * the reply says, alias by alias, which writes landed.
 */
export function buildSetFieldBatch(writes: readonly FieldWrite[]): string {
  return `mutation { ${writes.map((write, index) => `${batchAlias(index)}: ${setFieldCall(write)}`).join(' ')} }`;
}

export interface IssueFieldWrite {
  issueId: string;
  fieldId: string;
  value: FieldValue;
}

function setIssueFieldCall(write: IssueFieldWrite, selection = '{ clientMutationId }'): string {
  const value =
    'optionId' in write.value
      ? `singleSelectOptionId: ${graphqlString(write.value.optionId)}`
      : `dateValue: ${graphqlString(write.value.date)}`;
  return (
    'setIssueFieldValue(input: { ' +
    `issueId: ${graphqlString(write.issueId)}, ` +
    `issueFields: [{ fieldId: ${graphqlString(write.fieldId)}, ${value} }] }) ` +
    selection
  );
}

/**
 * The written value, read back out of the mutation's own payload.
 *
 * `SetIssueFieldValuePayload.issueFieldValues` is a LIST of the `IssueFieldValue` union
 * (introspected 2026-09-16) carrying the issue's values after the write — so the write and
 * its confirmation are one request. `optionId` is selected rather than `name` because the
 * option id is what was sent, and `field { … { id } }` is how the entry for THIS write is
 * told apart from the issue's other values, which the payload returns too.
 */
export const ISSUE_FIELD_WRITE_CONFIRMATION =
  '{ issueFieldValues { __typename ' +
  '... on IssueFieldSingleSelectValue { optionId field { ... on IssueFieldSingleSelect { id } } } ' +
  '... on IssueFieldDateValue { value field { ... on IssueFieldDate { id } } } } }';

/**
 * Many issue-field writes in one request, each under a bare index-derived alias.
 *
 * Used ONLY by the one-off migration copy (plan step 4.9), never by a verb: a verb's writes
 * stay one per request so the fail-loud footer can attribute a partial write, while the copy
 * has thousands to make and reads its own reply alias by alias to the same end.
 */
export function buildSetIssueFieldBatch(writes: readonly IssueFieldWrite[]): string {
  const calls = writes.map((write, index) => `${batchAlias(index)}: ${setIssueFieldCall(write, ISSUE_FIELD_WRITE_CONFIRMATION)}`);
  return `mutation { ${calls.join(' ')} }`;
}

/**
 * One organization issue field's value on one ISSUE (plan step 4.4).
 *
 * `setIssueFieldValue` takes a LIST of field writes, so several fields could ride one request.
 * They deliberately do not: each write is reported and accounted for on its own, and the
 * fail-loud footer names exactly what landed before a failure. Batching them would make a
 * partial write unattributable, which is the one thing that footer exists to prevent.
 */
export function buildSetIssueFieldMutation(write: IssueFieldWrite): string {
  return `mutation { ${setIssueFieldCall(write)} }`;
}

/** Put an issue on the project — replaces `gh project item-add`. Idempotent on GitHub's side. */
export function buildAddItemMutation({
  projectId,
  contentId,
}: {
  projectId: string;
  contentId: string;
}): string {
  return (
    'mutation { addProjectV2ItemById(input: { ' +
    `projectId: ${graphqlString(projectId)}, contentId: ${graphqlString(contentId)} }) ` +
    '{ item { id } } }'
  );
}

/** Create an issue — replaces `gh issue create`. `$title` and `$body` are variables. */
export function buildCreateIssueMutation({
  repositoryId,
  labelId,
  issueTypeId,
}: {
  repositoryId: string;
  labelId: string;
  issueTypeId: string;
}): string {
  return (
    'mutation($title: String!, $body: String!) { createIssue(input: { ' +
    `repositoryId: ${graphqlString(repositoryId)}, title: $title, body: $body, ` +
    `labelIds: [${graphqlString(labelId)}], issueTypeId: ${graphqlString(issueTypeId)} }) ` +
    '{ issue { id number url } } }'
  );
}

/** Append a comment — replaces `gh issue comment`. `$body` is a variable. */
export function buildAddCommentMutation({ subjectId }: { subjectId: string }): string {
  return (
    'mutation($body: String!) { addComment(input: { ' +
    `subjectId: ${graphqlString(subjectId)}, body: $body }) { clientMutationId } }`
  );
}

/**
 * Apply a label to an EXISTING issue — replaces `gh issue edit --add-label`.
 *
 * `createIssue` carries `labelIds` of its own, so until `set --escalate` (plan step 5.0)
 * nothing applied a label after creation. GitHub takes a repeat application without
 * complaint, so a retry costs a request and changes nothing.
 */
export function buildAddLabelMutation({
  labelableId,
  labelId,
}: {
  labelableId: string;
  labelId: string;
}): string {
  return (
    'mutation { addLabelsToLabelable(input: { ' +
    `labelableId: ${graphqlString(labelableId)}, labelIds: [${graphqlString(labelId)}] }) ` +
    '{ clientMutationId } }'
  );
}

/** Drop labels — replaces `gh issue edit --remove-label`. */
export function buildRemoveLabelMutation({
  labelableId,
  labelId,
}: {
  labelableId: string;
  labelId: string;
}): string {
  return (
    'mutation { removeLabelsFromLabelable(input: { ' +
    `labelableId: ${graphqlString(labelableId)}, labelIds: [${graphqlString(labelId)}] }) ` +
    '{ clientMutationId } }'
  );
}

/** Close as not planned — replaces `gh issue close --reason "not planned"`. */
export function buildCloseNotPlannedMutation({ issueId }: { issueId: string }): string {
  return (
    'mutation { closeIssue(input: { ' +
    `issueId: ${graphqlString(issueId)}, stateReason: NOT_PLANNED }) { issue { number } } }`
  );
}

/**
 * Hang the child under the parent.
 *
 * `replaceParent` is DELIBERATELY NOT PASSED. It would re-home a child that already hangs
 * elsewhere, which is a destructive edit to a hierarchy this invocation never named; `link`
 * refuses that case instead, and an operator who wants it says so in the issue UI.
 */
export function buildAddSubIssueMutation({
  parentId,
  childUrl,
}: {
  parentId: string;
  childUrl: string;
}): string {
  return (
    `mutation { addSubIssue(input: { issueId: ${graphqlString(parentId)}, ` +
    `subIssueUrl: ${graphqlString(childUrl)} }) { issue { number } } }`
  );
}
