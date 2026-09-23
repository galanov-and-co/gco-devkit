// `schema verify`'s status-drift check (galanov-and-co/gco-portfolio#151): every board item
// whose Status contradicts its issue's state. It READS ONLY — the remedy is printed, never run.
//
// | Item | Verdict |
// |---|---|
// | issue `CLOSED`, Status not the terminal option (none included) | drift: reopen, then re-close with the same reason |
// | issue `OPEN`, Status the terminal option | drift: set the startable option by hand |
// | issue `OPEN`, no Status | counted, not drift |
// | any other issue | nothing |
// | pull request or draft issue | skipped, counted |
// | archived | judged exactly like an unarchived item |
//
// It keys on the issue's `state`, never its close reason: completed, not planned and
// duplicate all belong at the terminal option.
//
// A LISTING THAT DID NOT COME BACK WHOLE IS NOT READ, as in `read-live.ts`: the pages must add
// up to `totalCount`, and an issue item whose content the token cannot read fails the run
// rather than being skipped — an item nobody could read is not an item shown to be in sync.
//
// THE LAST WRITER LAGS. Each drifted item costs one timeline read for its last
// `ProjectV2ItemStatusChangedEvent` on this project. GitHub records those events 20 min or
// more after the write (measured 2026-09-23), so an item whose event has not arrived still
// prints, saying so.

import { RATE_LIMIT_SELECTION } from '../board.js';
import { runGraphql, type VerbContext } from '../context.js';
import { graphqlString } from '../gh.js';
import type { IssueSchema } from './types.js';
import { fieldName, statusPick } from './vocabulary.js';

/** A connection page: GitHub's maximum. */
const PAGE = 100;

/** One project item, as the drift check reads it. */
export interface BoardItem {
  id: string;
  type: string;
  /** `null` for a pull request, a draft, or content the token cannot read. */
  issue: { repository: string; number: number; state: string; closedAt: string | null } | null;
  status: string | null;
}

export interface DriftedItem {
  ref: string;
  repository: string;
  number: number;
  state: 'CLOSED' | 'OPEN';
  status: string | null;
  closedAt: string | null;
}

export interface StatusReport {
  checked: number;
  drifted: DriftedItem[];
  openWithoutStatus: number;
  skipped: number;
}

export type StatusRead =
  | { ok: true; report: StatusReport; lines: string[] }
  | { ok: false; message: string[] };

export function buildItemsStatusQuery({
  owner,
  projectNumber,
  statusField,
  after,
}: {
  owner: string;
  projectNumber: number;
  statusField: string;
  after: string | null;
}): string {
  const cursor = after === null ? '' : `, after: ${graphqlString(after)}`;
  return (
    `query { organization(login: ${graphqlString(owner)}) { projectV2(number: ${Number(projectNumber)}) { ` +
    `items(first: ${PAGE}, archivedStates: [ARCHIVED, NOT_ARCHIVED]${cursor}) { totalCount pageInfo { hasNextPage endCursor } ` +
    'nodes { id type content { __typename ... on Issue { number state closedAt repository { name } } } ' +
    `status: fieldValueByName(name: ${graphqlString(statusField)}) { ... on ProjectV2ItemFieldSingleSelectValue { name } } } } } } ` +
    `${RATE_LIMIT_SELECTION} }`
  );
}

export function buildStatusEventsQuery({ owner, repository, number }: { owner: string; repository: string; number: number }): string {
  return (
    `query { repository(owner: ${graphqlString(owner)}, name: ${graphqlString(repository)}) { issue(number: ${Number(number)}) { ` +
    'timelineItems(last: 100, itemTypes: [PROJECT_V2_ITEM_STATUS_CHANGED_EVENT]) { nodes { ' +
    '... on ProjectV2ItemStatusChangedEvent { createdAt actor { login } project { number } } } } } } ' +
    `${RATE_LIMIT_SELECTION} }`
  );
}

/** Judge every item. Pure. */
export function classifyStatus({ schema, items }: { schema: IssueSchema; items: readonly BoardItem[] }): StatusReport {
  const terminal = statusPick(schema, { role: 'terminal' }).name;
  const report: StatusReport = { checked: 0, drifted: [], openWithoutStatus: 0, skipped: 0 };
  for (const item of items) {
    if (item.issue === null) {
      report.skipped += 1;
      continue;
    }
    report.checked += 1;
    const { repository, number, state, closedAt } = item.issue;
    const drifted =
      (state === 'CLOSED' && item.status !== terminal) || (state === 'OPEN' && item.status === terminal);
    if (drifted) {
      report.drifted.push({ ref: `${repository}#${number}`, repository, number, state, status: item.status, closedAt });
    } else if (state === 'OPEN' && item.status === null) {
      report.openWithoutStatus += 1;
    }
  }
  return report;
}

/** The last Status write on this project, as the timeline has recorded it so far. */
export interface LastWrite {
  actor: string;
  at: string;
}

/** One drifted item as the line `schema verify` prints. */
export function describeDrift({
  schema,
  item,
  lastWrite,
}: {
  schema: IssueSchema;
  item: DriftedItem;
  lastWrite: LastWrite | null;
}): string {
  const terminal = statusPick(schema, { role: 'terminal' }).name;
  const writer =
    lastWrite === null ? 'Status last written by: actor not yet recorded' : `Status last written by ${lastWrite.actor} at ${lastWrite.at}`;
  if (item.state === 'CLOSED') {
    return (
      `${item.ref}: CLOSED at ${item.status ?? 'none'}, expected ${terminal} (closed ${item.closedAt ?? 'unknown'}; ${writer}) ` +
      '— remedy: reopen, then re-close with the same reason'
    );
  }
  return `${item.ref}: OPEN at ${terminal} (${writer}) — remedy: set ${statusPick(schema, { role: 'startable' }).name} by hand`;
}

type ItemsPage = {
  totalCount?: number;
  pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } | null;
  nodes?: Array<{
    id?: string;
    type?: string;
    content?: { __typename?: string; number?: number; state?: string; closedAt?: string | null; repository?: { name?: string } | null } | null;
    status?: { name?: string } | null;
  } | null>;
};

/** Every project item, every page, or why the listing cannot be read as whole. */
async function readItems({ context, schema }: { context: VerbContext; schema: IssueSchema }): Promise<
  { ok: true; items: BoardItem[] } | { ok: false; message: string[] }
> {
  const owner = schema.organization;
  const items: BoardItem[] = [];
  let after: string | null = null;
  let total: number | undefined;
  for (;;) {
    const answered = await runGraphql({
      context,
      query: buildItemsStatusQuery({ owner, projectNumber: schema.project.number, statusField: fieldName(schema, 'status'), after }),
    });
    const page = answered.ok
      ? (answered.data as { organization?: { projectV2?: { items?: ItemsPage | null } | null } | null }).organization?.projectV2?.items
      : null;
    if (page === null || page === undefined || !Array.isArray(page.nodes)) {
      return { ok: false, message: [`issues schema: could not read the items of project ${owner}/${schema.project.number}.`, ...answered.cause] };
    }
    total = page.totalCount;
    for (const node of page.nodes) {
      if (typeof node?.id !== 'string' || typeof node.type !== 'string') continue;
      const content = node.content;
      const isIssue = node.type === 'ISSUE';
      if (node.type !== 'PULL_REQUEST' && node.type !== 'DRAFT_ISSUE' && !isIssue) {
        return { ok: false, message: [`issues schema: project item ${node.id} (${node.type}) came back with no readable content, so its Status cannot be checked.`] };
      }
      if (isIssue && (content?.__typename !== 'Issue' || typeof content.number !== 'number' || typeof content.state !== 'string' || typeof content.repository?.name !== 'string')) {
        return { ok: false, message: [`issues schema: project item ${node.id} (${node.type}) came back with no readable content, so its Status cannot be checked.`] };
      }
      items.push({
        id: node.id,
        type: node.type,
        issue:
          isIssue && content !== null && content !== undefined
            ? {
                repository: String(content.repository?.name),
                number: Number(content.number),
                state: String(content.state),
                closedAt: content.closedAt ?? null,
              }
            : null,
        status: typeof node.status?.name === 'string' ? node.status.name : null,
      });
    }
    const next = page.pageInfo?.hasNextPage === true ? page.pageInfo.endCursor : null;
    if (typeof next !== 'string' || next.length === 0) break;
    after = next;
  }
  if (typeof total !== 'number') {
    return {
      ok: false,
      message: [
        'issues schema: project items came back without a totalCount, so it cannot be shown to be complete.',
        '  A partial listing cannot show an object is absent, so nothing was compared.',
      ],
    };
  }
  if (items.length < total) {
    return {
      ok: false,
      message: [
        `issues schema: project items listed ${items.length} of ${total}. A partial listing cannot show an object is absent,`,
        '  so nothing was compared.',
      ],
    };
  }
  return { ok: true, items };
}

/** The last Status write on this project that the timeline has recorded, or null. */
async function lastWrite({ context, schema, item }: { context: VerbContext; schema: IssueSchema; item: DriftedItem }): Promise<
  { ok: true; write: LastWrite | null } | { ok: false; message: string[] }
> {
  const answered = await runGraphql({
    context,
    query: buildStatusEventsQuery({ owner: schema.organization, repository: item.repository, number: item.number }),
  });
  const nodes = answered.ok
    ? (answered.data as {
        repository?: { issue?: { timelineItems?: { nodes?: Array<{ createdAt?: string; actor?: { login?: string } | null; project?: { number?: number } | null } | null> } | null } | null } | null;
      }).repository?.issue?.timelineItems?.nodes
    : undefined;
  if (!Array.isArray(nodes)) {
    return { ok: false, message: [`issues schema: could not read the Status history of ${item.ref}.`, ...answered.cause] };
  }
  const events = nodes
    .flatMap((node) => (node?.project?.number === schema.project.number && typeof node.createdAt === 'string' ? [node] : []))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const last = events.at(-1);
  if (last === undefined) return { ok: true, write: null };
  return { ok: true, write: { actor: last.actor?.login ?? 'an unknown actor', at: String(last.createdAt) } };
}

/** Read every item, judge it, and read the last writer of each drifted one. */
export async function readStatusDrift({ context, schema }: { context: VerbContext; schema: IssueSchema }): Promise<StatusRead> {
  const listed = await readItems({ context, schema });
  if (!listed.ok) return listed;
  const report = classifyStatus({ schema, items: listed.items });
  const lines: string[] = [];
  for (const item of report.drifted) {
    const written = await lastWrite({ context, schema, item });
    if (!written.ok) return written;
    lines.push(describeDrift({ schema, item, lastWrite: written.write }));
  }
  return { ok: true, report, lines };
}
