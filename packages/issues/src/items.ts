// The item-level operations the verbs compose: resolve one issue's board item, scan the
// board, write a field, stamp a grooming outcome, print a band.

import type { IssueRef } from './args.js';
import {
  buildItemQuery,
  buildPullRequestProbe,
  buildRationaleQuery,
  buildScanQuery,
  findItem,
  itemLabel,
  labelAlias,
  normaliseProjectItem,
  readItemField,
  readItemText,
  RATIONALE_BATCH_SIZE,
  rationaleTargets,
  SCAN_PAGE_LIMIT,
  selectItem,
  type FlatItem,
  type ItemNode,
  type ScanSelection,
} from './board.js';
import { SCAN_FLOOR_POINTS } from './budgets.js';
import { RATIONALE_MARKER } from './constants.js';
import {
  ensureResolved,
  failLoud,
  refuse,
  runGraphql,
  type VerbContext,
} from './context.js';
import { EXIT_OK, type ExitCode } from './gh.js';
import {
  buildAddCommentMutation,
  buildAddLabelMutation,
  buildRemoveLabelMutation,
  buildSetFieldMutation,
  buildSetIssueFieldMutation,
  type FieldValue,
} from './mutations.js';
import type { FieldKey } from './schema/types.js';
import { codeField, fieldName, triageLabel } from './schema/vocabulary.js';

export interface Failure { ok: false; message: string[] }
/** What a read that named labels says about them. */
export interface LabelFacts {
  /**
   * Each label the caller NAMED, mapped to its node id in that repository — `null` when the
   * repository carries no such label. Empty when the caller named none.
   */
  labelIds: Record<string, string | null>;
  /** The label names the ISSUE carries; empty when the caller named no label, so read it only then. */
  issueLabels: string[];
}
export interface Refusal extends Partial<LabelFacts> {
  ok: false;
  reason: ItemRefusalReason;
  refusal: string[];
  /** The issue's node id, when the issue exists — what `add` puts on the board. */
  issueId?: string;
  /** Whether that issue is closed — what `add` seeds its Status by. */
  issueClosed?: boolean;
}
export type ItemRefusalReason =
  | 'no-repository'
  | 'is-pull-request'
  | 'no-issue'
  | 'archived'
  | 'not-on-board';

export interface ItemFound extends LabelFacts {
  ok: true;
  item: FlatItem;
  /** The issue's node id — what a comment, a close or a label write addresses. */
  issueId: string;
  /** Whether the issue is closed. */
  issueClosed: boolean;
}

interface ItemReply {
  repository?:
    | ({
        issue?: {
          id?: string;
          state?: string;
          labels?: { nodes?: ({ name?: string } | null)[] | null } | null;
          projectItems?: { nodes?: (ItemNode | null)[] | null } | null;
        } | null;
      } & Record<string, unknown>)
    | null;
}

/** One requested label's node id in the issue's repository, or `null` when there is none. */
export function labelId(located: ItemFound, name: string): string | null {
  return located.labelIds[name] ?? null;
}

/** Does the located ISSUE carry this label? Meaningful only for a label the read named. */
export function carriesLabel(located: ItemFound, name: string): boolean {
  return located.issueLabels.includes(name);
}

/**
 * Pick project `projectNumber`'s live item out of one issue's `projectItems`, or name why
 * there is none. Shared by `fetchProjectItem` and `link`, which reads both ends at once.
 */
export function boardMembership({
  nodes,
  issue,
  projectNumber,
  owner,
}: {
  nodes: readonly (ItemNode | null)[] | null | undefined;
  issue: IssueRef;
  projectNumber: number;
  owner: string;
}): { ok: true; item: FlatItem } | Refusal {
  const candidates = (nodes ?? [])
    .filter((candidate) => candidate?.project?.number === projectNumber)
    .map((candidate) => normaliseProjectItem(candidate));

  const live = findItem({ items: candidates.filter((item) => item.isArchived !== true), issue });
  if (live !== undefined) return { ok: true, item: live };

  if (findItem({ items: candidates, issue }) !== undefined) {
    return {
      ok: false,
      reason: 'archived',
      refusal: [
        `issues: ${issue.label} is ARCHIVED on project ${owner}/${projectNumber}.`,
        '  An archived item is off every view, so a write to it lands where nobody is looking.',
        '  Unarchive it in the project UI first, then re-run this.',
      ],
    };
  }

  return {
    ok: false,
    reason: 'not-on-board',
    refusal: [
      `issues: ${issue.label} is not an item in project ${owner}/${projectNumber}.`,
      '  Add it with `pnpm issues:add --issue <ref>` first.',
    ],
  };
}

/**
 * The board item backing one issue — a TARGETED read where a whole-board download used to be.
 *
 * `gh project item-list 6 --limit 1000` measured 405 GraphQL points against a 5,000/hour
 * budget. This query measures 1, and the first time a process needs field IDs it carries
 * the resolver's selection too, so resolution costs no request of its own.
 *
 * Four refusals live here, each a state a whole-board listing could not produce:
 * `no-repository`, `is-pull-request`, `no-issue`, and `archived` — the item is on the board
 * but archived, so a write would land somewhere nobody is looking.
 */
export async function fetchProjectItem({
  context,
  issue,
  labels = [],
}: {
  context: VerbContext;
  issue: IssueRef;
  /** The labels this run may write, by display name — see `buildItemQuery`. */
  labels?: readonly string[];
}): Promise<ItemFound | Refusal | Failure> {
  const answered = await runGraphql({
    context,
    query: buildItemQuery({
      owner: issue.owner,
      repo: issue.repo,
      number: issue.number,
      labels,
      extra: context.resolver.selection(),
    }),
  });
  if (!answered.ok) return answered;
  context.resolver.absorb(answered.data);

  const repository = (answered.data as ItemReply).repository;
  if (repository === null || repository === undefined) {
    return {
      ok: false,
      reason: 'no-repository',
      refusal: [
        `issues: ${issue.owner}/${issue.repo} does not exist, or is not visible to this token.`,
        '  Check the reference, then `gh auth status` — a private repository needs `repo` scope.',
      ],
    };
  }

  const node = repository.issue;
  if (node === null || node === undefined) {
    const probe = await runGraphql({
      context,
      query: buildPullRequestProbe({ owner: issue.owner, repo: issue.repo, number: issue.number }),
    });
    const probed = probe.ok
      ? (probe.data as { repository?: { pullRequest?: unknown } | null }).repository?.pullRequest
      : null;
    const isPullRequest = probed !== null && probed !== undefined;
    return {
      ok: false,
      reason: isPullRequest ? 'is-pull-request' : 'no-issue',
      refusal: isPullRequest
        ? [
            `issues: ${issue.label} is a pull request, not an issue.`,
            '  Every tracked item is an issue; a pull request is traceable to one through its',
            '  body reference instead. Name the issue the pull request closes.',
          ]
        : [
            `issues: ${issue.owner}/${issue.repo} has no issue #${issue.number}.`,
            '  Check the number — a reference to an issue that does not exist is not a refusal',
            '  the board can fix.',
          ],
    };
  }

  const labelIds: Record<string, string | null> = {};
  for (const [index, name] of labels.entries()) {
    const found = (repository as Record<string, unknown>)[labelAlias(index)] as { id?: unknown } | null | undefined;
    labelIds[name] = typeof found?.id === 'string' ? found.id : null;
  }
  const issueLabels = (node.labels?.nodes ?? []).flatMap((label) => (typeof label?.name === 'string' ? [label.name] : []));

  const membership = boardMembership({
    nodes: node.projectItems?.nodes,
    issue,
    projectNumber: context.projectNumber,
    owner: context.owner,
  });
  if (!membership.ok) {
    return typeof node.id === 'string'
      ? { ...membership, issueId: node.id, issueClosed: node.state === 'CLOSED', labelIds, issueLabels }
      : membership;
  }
  return {
    ok: true,
    item: membership.item,
    issueId: String(node.id ?? ''),
    issueClosed: node.state === 'CLOSED',
    labelIds,
    issueLabels,
  };
}

/** Refuse to start a board scan when the shared pool is below the floor. */
function scanFloorRefusal(context: VerbContext): string[] | null {
  const remaining = context.ledger.remaining;
  if (remaining === null || remaining >= SCAN_FLOOR_POINTS) return null;
  return [
    `issues: the GraphQL pool has ${remaining} point(s) left this hour, below the ` +
      `${SCAN_FLOOR_POINTS}-point floor a board scan needs.`,
    '  A scan started now could push the shared pool — the one CI jobs on this token draw',
    '  on too — into a 403 halfway through. Nothing was scanned; re-run after the hourly reset.',
  ];
}

interface ScanReply {
  organization?: {
    projectV2?: {
      items?: {
        pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } | null;
        nodes?: (ItemNode | null)[] | null;
      } | null;
    } | null;
  } | null;
}

/**
 * Every live item on the board, selecting only what the calling scan reads.
 *
 * The measured whole-board cost is **16 points** over eight pages of 100 (762 items,
 * 2026-09-16), against the 405 a `gh project item-list` paid for the same board. A page is
 * TWO points, not one, because `issueFieldValues` is in the content selection:
 * measured on the same page with that one selection as the only variable, 1 point without and
 * 2 with. It refuses to START below the floor.
 */
export async function scanProjectItems({
  context,
  select,
}: {
  context: VerbContext;
  select: ScanSelection;
}): Promise<{ ok: true; items: FlatItem[] } | Failure> {
  const floor = scanFloorRefusal(context);
  if (floor !== null) return { ok: false, message: floor };

  const items: FlatItem[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < SCAN_PAGE_LIMIT; page += 1) {
    const answered = await runGraphql({
      context,
      query: buildScanQuery({
        owner: context.owner,
        projectNumber: context.projectNumber,
        content: select.content,
        cursor,
      }),
    });
    if (!answered.ok) return answered;

    const connection = (answered.data as ScanReply).organization?.projectV2?.items;
    if (!Array.isArray(connection?.nodes)) {
      return {
        ok: false,
        message: [`issues: project ${context.owner}/${context.projectNumber} returned no item list.`],
      };
    }

    for (const node of connection.nodes) {
      if (node?.isArchived === true) continue;
      items.push(selectItem({ item: normaliseProjectItem(node), select }));
    }

    if (connection.pageInfo?.hasNextPage !== true) return { ok: true, items };
    cursor = connection.pageInfo.endCursor ?? null;
  }

  return {
    ok: false,
    message: [`issues: the board scan did not finish within ${SCAN_PAGE_LIMIT} pages.`],
  };
}

export type Located = ItemFound & {
  /** The board scan, LAZY — see `requireItem`. */
  items: (select: ScanSelection) => Promise<{ ok: true; items: FlatItem[] } | Failure>;
};

/**
 * Locate an issue's board item, refusing when it is not on the board.
 *
 * `items` IS LAZY, and that is the point of it: it is consumed at exactly one site — `set`,
 * inside `--priority` — so `set --effort`, `park`, `reject`, `start` and `ready --issue`
 * never pay for a scan.
 */
export async function requireItem({
  context,
  issue,
  item,
  labels = [],
}: {
  context: VerbContext;
  issue: IssueRef;
  item: readonly string[];
  /** The labels this run may write, by display name — see `buildItemQuery`. */
  labels?: readonly string[];
}): Promise<Located | { ok: false; code: ExitCode }> {
  const found = await fetchProjectItem({ context, issue, labels });
  if (!found.ok) {
    return 'refusal' in found
      ? { ok: false, code: refuse({ log: context.log, lines: found.refusal }) }
      : { ok: false, code: failLoud({ log: context.log, message: found.message, item }) };
  }
  return { ...found, items: (select) => scanProjectItems({ context, select }) };
}

/** Write one field value on one project item — a single-select option by name, or a date. */
export async function setField({
  context,
  itemId,
  field,
  value,
  date,
}: {
  context: VerbContext;
  itemId: string;
  field: string;
  value?: string;
  date?: string;
}): Promise<{ ok: true } | Failure> {
  const resolved = await ensureResolved(context);
  if (!resolved.ok) return resolved;
  const picked = context.resolver.resolve({ field, ...(value === undefined ? {} : { value }) });
  if (!picked.ok) return picked;

  const written: FieldValue =
    picked.optionId === null ? { date: date ?? '' } : { optionId: picked.optionId };
  const answered = await runGraphql({
    context,
    query: buildSetFieldMutation({
      projectId: picked.projectId,
      itemId,
      fieldId: picked.fieldId,
      value: written,
    }),
  });
  const landed = answered.ok ? answered.data['updateProjectV2ItemFieldValue'] : null;
  if (!answered.ok || landed === null || landed === undefined) {
    return {
      ok: false,
      message: [
        `issues: could not set ${field} on ${itemId}.`,
        ...answered.cause,
      ],
    };
  }
  return { ok: true };
}

/** Write one field value on one ISSUE — an organization issue field's option, or a date. */
export async function setIssueField({
  context,
  issueId,
  field,
  value,
  date,
}: {
  context: VerbContext;
  issueId: string;
  field: string;
  value?: string;
  date?: string;
}): Promise<{ ok: true } | Failure> {
  const resolved = await ensureResolved(context);
  if (!resolved.ok) return resolved;
  const picked = context.resolver.resolveIssueField({ field, ...(value === undefined ? {} : { value }) });
  if (!picked.ok) return picked;

  const written: FieldValue =
    picked.optionId === null ? { date: date ?? '' } : { optionId: picked.optionId };
  const answered = await runGraphql({
    context,
    query: buildSetIssueFieldMutation({ issueId, fieldId: picked.fieldId, value: written }),
  });
  const landed = answered.ok ? answered.data['setIssueFieldValue'] : null;
  if (!answered.ok || landed === null || landed === undefined) {
    return {
      ok: false,
      message: [`issues: could not set ${field} on ${issueId}.`, ...answered.cause],
    };
  }
  return { ok: true };
}

/** Where one write lands: the board item, the issue, or both when the caller has both ids. */
export interface WriteTarget {
  itemId: string;
  issueId: string;
}

/**
 * Write one field the SCHEMA names, on whichever surface the schema says it lives.
 *
 * THE DISPATCH IS THE SCHEMA'S, not the caller's: `location` decides, so a field that moves
 * between surfaces moves without a verb changing. `Status` is a project field and stays one —
 * its transitions are the board's workflow and the built-in closure automation writes nothing
 * else — while `Priority`, `Effort` and `Groomed` are facts about the issue and
 * are written on it.
 */
export async function writeField({
  context,
  target,
  key,
  value,
  date,
}: {
  context: VerbContext;
  target: WriteTarget;
  key: FieldKey;
  value?: string;
  date?: string;
}): Promise<{ ok: true } | Failure> {
  const field = codeField(context.schema, key);
  const written = { ...(value === undefined ? {} : { value }), ...(date === undefined ? {} : { date }) };
  return field.location === 'issue_field'
    ? setIssueField({ context, issueId: target.issueId, field: field.name, ...written })
    : setField({ context, itemId: target.itemId, field: field.name, ...written });
}

/** Append a comment to an issue. */
export async function postComment({
  context,
  subjectId,
  body,
}: {
  context: VerbContext;
  subjectId: string;
  body: string;
}): Promise<{ ok: true } | Failure> {
  const answered = await runGraphql({
    context,
    query: buildAddCommentMutation({ subjectId }),
    variables: { body },
  });
  const landed = answered.ok ? answered.data['addComment'] : null;
  if (!answered.ok || landed === null || landed === undefined) {
    return {
      ok: false,
      message: ['issues: could not post the comment.', ...answered.cause],
    };
  }
  return { ok: true };
}

/** Put a label on an issue, or take it off — the caller has already decided there is work to do. */
export async function writeLabel({
  context,
  issueId: labelableId,
  labelId: id,
  name,
  apply,
}: {
  context: VerbContext;
  issueId: string;
  labelId: string;
  /** The label's display name, for the failure message. */
  name: string;
  apply: boolean;
}): Promise<{ ok: true } | Failure> {
  const root = apply ? 'addLabelsToLabelable' : 'removeLabelsFromLabelable';
  const answered = await runGraphql({
    context,
    query: apply
      ? buildAddLabelMutation({ labelableId, labelId: id })
      : buildRemoveLabelMutation({ labelableId, labelId: id }),
  });
  const landed = answered.ok ? answered.data[root] : null;
  if (!answered.ok || landed === null || landed === undefined) {
    return {
      ok: false,
      message: [
        `issues: could not ${apply ? 'apply' : 'remove'} the \`${name}\` label.`,
        ...answered.cause,
      ],
    };
  }
  return { ok: true };
}

/**
 * Drop `needs-triage` — it stops being true the moment `Groomed` is stamped.
 *
 * A repository that carries no such label cannot have it on an issue, so there is nothing
 * to remove and no request is made.
 */
async function removeTriageLabel({
  context,
  located,
}: {
  context: VerbContext;
  located: ItemFound;
}): Promise<{ ok: true } | Failure> {
  const name = triageLabel(context.schema);
  const id = labelId(located, name);
  if (id === null) return { ok: true };
  return writeLabel({ context, issueId: located.issueId, labelId: id, name, apply: false });
}

/**
 * The grooming outcome common to prioritise, park and reject: stamp `Groomed`, drop
 * `needs-triage`, record the rationale — in that order, each stopping the next on failure.
 */
export async function stampGroomed({
  context,
  issue,
  located,
  itemText,
  rationale,
  written = [],
}: {
  context: VerbContext;
  issue: IssueRef;
  located: ItemFound;
  itemText: readonly string[];
  rationale: string;
  /** What the calling verb already wrote, for the fail-loud footer. Appended to as this writes. */
  written?: string[];
}): Promise<ExitCode> {
  const stamped = await writeField({
    context,
    target: { itemId: String(located.item.id), issueId: located.issueId },
    key: 'groomed',
    date: context.today(),
  });
  if (!stamped.ok) return failLoud({ log: context.log, message: stamped.message, item: itemText, written });
  const groomed = fieldName(context.schema, 'groomed');
  const triage = triageLabel(context.schema);
  context.log(`${issue.label}: ${groomed} = ${context.today()}`);
  written.push(`${issue.label}: ${groomed} = ${context.today()}`);

  const carriedTriage = labelId(located, triage) !== null;
  const unlabelled = await removeTriageLabel({ context, located });
  if (!unlabelled.ok) {
    return failLoud({ log: context.log, message: unlabelled.message, item: itemText, written });
  }
  if (carriedTriage) written.push(`${issue.label}: \`${triage}\` removed`);

  const posted = await postComment({
    context,
    subjectId: located.issueId,
    body: `${RATIONALE_MARKER}\n\n${rationale}`,
  });
  if (!posted.ok) return failLoud({ log: context.log, message: posted.message, item: itemText, written });
  written.push(`${issue.label}: grooming rationale posted`);

  context.log(
    carriedTriage
      ? `${issue.label}: rationale recorded, \`${triage}\` removed.`
      : `${issue.label}: rationale recorded; ${issue.owner}/${issue.repo} has no \`${triage}\` label, so there was none to remove.`,
  );
  return EXIT_OK;
}

/** The newest grooming rationale in a comment list, or why there is none. */
export function latestRationale(comments: unknown): string {
  const rationales = (Array.isArray(comments) ? (comments as unknown[]) : [])
    .map((comment) => (comment as { body?: unknown } | null)?.body)
    .map((body) => (typeof body === 'string' ? body : ''))
    .filter((body) => body.startsWith(RATIONALE_MARKER));
  const newest = rationales[rationales.length - 1];
  if (newest === undefined) return '(no rationale recorded)';
  return (newest.slice(RATIONALE_MARKER.length).trim().split('\n')[0] ?? '').trim();
}

/**
 * Pull each alias's rationale out of a batched reply, ONE LINE AT A TIME.
 *
 * PARTIAL DATA MUST DEGRADE ONE LINE, NOT THE BAND. `gh api graphql` exits non-zero when the
 * response carries an `errors` array even alongside a populated `data`, so one occupant that
 * has been transferred would otherwise cost the groomer every rationale in the band — the
 * input the ranked-comparison requirement obliges them to rank against.
 */
export function extractRationales({
  data,
  targets,
}: {
  data: Record<string, unknown> | null | undefined;
  targets: readonly { alias: string; index: number }[];
}): Map<number, string> {
  const found = new Map<number, string>();
  for (const target of targets) {
    const issue = (data?.[target.alias] as { issue?: { comments?: { nodes?: unknown } } | null } | undefined)
      ?.issue;
    found.set(
      target.index,
      issue === null || issue === undefined
        ? '(rationale unavailable)'
        : latestRationale(issue.comments?.nodes),
    );
  }
  return found;
}

/**
 * Every occupant's newest grooming rationale, one aliased request per 50 occupants.
 *
 * Failure degrades PER LINE: a batch that could not run marks only its own occupants
 * unavailable, and `extractRationales` does the same for a single null alias.
 */
async function readRationales({
  context,
  items,
}: {
  context: VerbContext;
  items: readonly FlatItem[];
}): Promise<Map<number, string>> {
  const rationales = new Map<number, string>();
  const targets = rationaleTargets({ items });

  for (let start = 0; start < targets.length; start += RATIONALE_BATCH_SIZE) {
    const batch = targets.slice(start, start + RATIONALE_BATCH_SIZE);
    const answered = await runGraphql({ context, query: buildRationaleQuery({ targets: batch }) });
    if (!answered.ok) {
      for (const target of batch) rationales.set(target.index, '(rationale unavailable)');
      continue;
    }
    for (const [index, text] of extractRationales({ data: answered.data, targets: batch })) {
      rationales.set(index, text);
    }
  }
  return rationales;
}

/**
 * Print the target band's current occupants, with their rationales.
 *
 * The band is printed IN FULL at any size: there is no cap, by design. A large P0 population
 * is a legitimate state — it says severe items have gone unaddressed.
 *
 * `items` arrives from the band search, and THE SEARCH IS NOT TRUSTED TO HAVE
 * FILTERED. Measured 2026-09-16: a value predicate GitHub cannot parse is dropped rather than
 * refused — `project:galanov-and-co/6 field.start-date:"P1"` returns 693, the whole board.
 * So a qualifier this package spells wrong, or one GitHub stops honouring, does not fail: it
 * silently widens to everything, and a groomer would be shown the entire board as "the P1
 * band" and asked to rank into it. `searchIssues` hoists `issueFieldValues` onto every item
 * it returns, so re-asserting the band here reads what came back and costs nothing.
 *
 * A single item outside the band is enough to condemn the read — a band is a value equality,
 * and a correct filter cannot return a near miss. So this REFUSES rather than printing a
 * filtered subset: printing what survived would hide a broken qualifier behind a plausible
 * list. The refusal names the query, because that is the thing that is wrong.
 */
export async function printBand({
  context,
  items,
  band,
  field,
  exclude,
  searched,
}: {
  context: VerbContext;
  /** The band's occupants, as the band read returned them — NOT assumed to be filtered. */
  items: readonly FlatItem[];
  band: string;
  /** The field the band is a value of, read back off each item to re-assert the selection. */
  field: string;
  /** The subject's own `repo#N`, which is never ranked against itself. */
  exclude: string | undefined;
  /** The search text the occupants came from, printed when the band is empty or unsound. */
  searched?: string;
}): Promise<{ ok: true } | Failure> {
  const candidates = items.filter((item) => itemLabel(item) !== exclude);
  const strays = candidates.filter((item) => readItemField(item, field) !== band);
  if (strays.length > 0) {
    const named = strays.slice(0, 3).map((item) => `${itemLabel(item)} = ${readItemText(item, field) ?? 'unset'}`);
    return {
      ok: false,
      message: [
        `issues set: the ${band} band read back ${strays.length} of ${candidates.length} item(s) that are not in it, ` +
          `so the band could not be shown and nothing was written.`,
        `  not in the band: ${named.join(' · ')}${strays.length > named.length ? ` · +${strays.length - named.length} more` : ''}`,
        ...(searched === undefined ? [] : [`  the band was read with: ${searched}`]),
        '  A value qualifier GitHub cannot parse is DROPPED, not refused, so a broad match means the query is',
        '  wrong rather than the band being large. Fix the query before ranking against what it returned.',
      ],
    };
  }

  const occupants = candidates;
  context.log('');
  context.log(`${band} — the band you are ranking into. No cap is enforced and none exists.`);
  if (occupants.length === 0) {
    context.log('  (no items are in this band yet)');
    if (searched !== undefined) context.log(`  The band was read with: ${searched}`);
    context.log('');
    return { ok: true };
  }

  const rationales = await readRationales({ context, items: occupants });
  context.log(`  ${occupants.length} item(s):`);
  for (const [index, item] of occupants.entries()) {
    context.log(`    ${itemLabel(item)}  ${item.content?.title ?? item.title}`);
    context.log(`        ${rationales.get(index) ?? '(rationale unavailable)'}`);
  }
  context.log('');
  return { ok: true };
}
