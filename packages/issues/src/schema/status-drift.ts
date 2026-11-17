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
// THE LAST WRITER LAGS. The drifted items' timelines are read for their newest
// `ProjectV2ItemStatusChangedEvent` on this project, up to `HISTORY_BATCH` issues aliased into
// one request, so a mass drift costs ⌈D/50⌉ calls and not D. GitHub records those events after a
// lag of at least ~2 h (measured 2026-09-23 16:54Z; no upper bound measured), and an EARLIER
// event may have arrived while the write that caused the drift has not. So the newest event names the writer only when it wrote
// the item's current Status (`''` for none) at or after the value's `updatedAt`; otherwise the
// line says the actor is not yet recorded and when the Status was set. Measured live on
// 2026-09-23 over the first 300 items, the last 10 events of each: of the 295 whose newest event
// matches the current Status, 294 are within 0–2 s after the value's `updatedAt`; the one
// exception, gco-portfolio#46, is the same Status written again with its event not yet
// recorded — the case the at-or-after bound names nobody for.
//
// | Newest project event | Current Status | Line |
// |---|---|---|
// | none | any | `actor not yet recorded (Status set <updatedAt>)` |
// | wrote another Status | any | as above |
// | wrote this Status, before `updatedAt` | set | as above |
// | wrote this Status, at or after `updatedAt` | set | `by <login> at <createdAt>` |
// | wrote `''` | none (no value, so no `updatedAt`) | `by <login> at <createdAt>` |
//
// The scan is capped at `SCAN_PAGE_LIMIT` pages, as every board scan is, and refuses past it.

import { RATE_LIMIT_SELECTION, SCAN_PAGE_LIMIT } from '../board.js';
import { runGraphql, type VerbContext } from '../context.js';
import { graphqlString } from '../gh.js';
import type { IssueSchema } from './types.js';
import { fieldName, statusPick } from './vocabulary.js';

/** Code-unit order: the same in a Worker and in Node, whatever the runtime locale (portfolio/rules/i18n.md §4). */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A connection page: GitHub's maximum. */
const PAGE = 100;

/** Drifted issues whose timelines one request reads, as aliases `i0`…`i49`. */
export const HISTORY_BATCH = 50;

/** One project item, as the drift check reads it. */
export interface BoardItem {
  id: string;
  type: string;
  /** `null` for a pull request or a draft. */
  issue: { owner: string; repository: string; number: number; state: string; closedAt: string | null } | null;
  status: string | null;
  /** The Status value's `updatedAt`; `null` when the item carries no Status. */
  statusUpdatedAt: string | null;
}

export interface DriftedItem {
  ref: string;
  owner: string;
  repository: string;
  number: number;
  state: 'CLOSED' | 'OPEN';
  status: string | null;
  statusUpdatedAt: string | null;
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
    'nodes { id type content { __typename ... on Issue { number state closedAt repository { nameWithOwner } } } ' +
    `status: fieldValueByName(name: ${graphqlString(statusField)}) { ... on ProjectV2ItemFieldSingleSelectValue { name updatedAt } } } } } } ` +
    `${RATE_LIMIT_SELECTION} }`
  );
}

/** One request reading each issue's Status events, aliased `i<index>` in the order given. */
export function buildStatusEventsQuery({
  issues,
}: {
  issues: readonly { owner: string; repository: string; number: number }[];
}): string {
  const aliases = issues.map(
    ({ owner, repository, number }, index) =>
      `i${index}: repository(owner: ${graphqlString(owner)}, name: ${graphqlString(repository)}) { issue(number: ${Number(number)}) { ` +
      'timelineItems(last: 100, itemTypes: [PROJECT_V2_ITEM_STATUS_CHANGED_EVENT]) { nodes { ' +
      '... on ProjectV2ItemStatusChangedEvent { createdAt status actor { login } project { number } } } } } } ',
  );
  return `query { ${aliases.join('')}${RATE_LIMIT_SELECTION} }`;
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
    const { owner, repository, number, state, closedAt } = item.issue;
    const drifted =
      (state === 'CLOSED' && item.status !== terminal) || (state === 'OPEN' && item.status === terminal);
    if (drifted) {
      const ref = owner === schema.organization ? `${repository}#${number}` : `${owner}/${repository}#${number}`;
      report.drifted.push({ ref, owner, repository, number, state, status: item.status, statusUpdatedAt: item.statusUpdatedAt, closedAt });
    } else if (state === 'OPEN' && item.status === null) {
      report.openWithoutStatus += 1;
    }
  }
  return report;
}

/** The write that set the item's current Status, once the timeline has recorded it. */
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
  const set = item.statusUpdatedAt === null ? '' : ` (Status set ${item.statusUpdatedAt})`;
  const writer =
    lastWrite === null ? `Status last written by: actor not yet recorded${set}` : `Status last written by ${lastWrite.actor} at ${lastWrite.at}`;
  if (item.state === 'CLOSED') {
    return (
      `${item.ref}: CLOSED at ${item.status ?? 'none'}, expected ${terminal} (closed ${item.closedAt ?? 'unknown'}; ${writer}) ` +
      '— remedy: reopen, then re-close with the same reason'
    );
  }
  return `${item.ref}: OPEN at ${terminal} (${writer}) — remedy: set ${statusPick(schema, { role: 'startable' }).name} by hand`;
}

interface ItemsPage {
  totalCount?: number;
  pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } | null;
  nodes?: ({
    id?: string;
    type?: string;
    content?: { __typename?: string; number?: number; state?: string; closedAt?: string | null; repository?: { nameWithOwner?: string } | null } | null;
    status?: { name?: string; updatedAt?: string } | null;
  } | null)[];
}

/** Every project item, every page, or why the listing cannot be read as whole. */
async function readItems({ context, schema }: { context: VerbContext; schema: IssueSchema }): Promise<
  { ok: true; items: BoardItem[] } | { ok: false; message: string[] }
> {
  const owner = schema.organization;
  const items: BoardItem[] = [];
  let after: string | null = null;
  let total: number | undefined;
  let finished = false;
  for (let pageNumber = 0; pageNumber < SCAN_PAGE_LIMIT; pageNumber += 1) {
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
      const nameWithOwner = content?.repository?.nameWithOwner;
      const slash = typeof nameWithOwner === 'string' ? nameWithOwner.indexOf('/') : -1;
      if (isIssue && (content?.__typename !== 'Issue' || typeof content.number !== 'number' || typeof content.state !== 'string' || slash <= 0)) {
        return { ok: false, message: [`issues schema: project item ${node.id} (${node.type}) came back with no readable content, so its Status cannot be checked.`] };
      }
      items.push({
        id: node.id,
        type: node.type,
        issue:
          isIssue && content !== null && content !== undefined
            ? {
                owner: String(nameWithOwner).slice(0, slash),
                repository: String(nameWithOwner).slice(slash + 1),
                number: Number(content.number),
                state: String(content.state),
                closedAt: content.closedAt ?? null,
              }
            : null,
        status: typeof node.status?.name === 'string' ? node.status.name : null,
        statusUpdatedAt: typeof node.status?.name === 'string' && typeof node.status.updatedAt === 'string' ? node.status.updatedAt : null,
      });
    }
    const next = page.pageInfo?.hasNextPage === true ? page.pageInfo.endCursor : null;
    if (typeof next !== 'string' || next.length === 0) {
      finished = true;
      break;
    }
    after = next;
  }
  if (!finished) {
    return { ok: false, message: [`issues schema: the project item scan did not finish within ${SCAN_PAGE_LIMIT} pages.`] };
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

type EventNode = { createdAt?: string; status?: string | null; actor?: { login?: string } | null; project?: { number?: number } | null } | null;

/** Whether this event is the write that set the item's current Status (see the header table). */
function wroteCurrent({ item, event }: { item: DriftedItem; event: NonNullable<EventNode> }): boolean {
  if ((event.status ?? '') !== (item.status ?? '')) return false;
  if (item.statusUpdatedAt === null) return true;
  return Date.parse(String(event.createdAt)) >= Date.parse(item.statusUpdatedAt);
}

/** The write that set each item's current Status, where the timeline has recorded it, or null. */
async function lastWrites({ context, schema, items }: { context: VerbContext; schema: IssueSchema; items: readonly DriftedItem[] }): Promise<
  { ok: true; writes: (LastWrite | null)[] } | { ok: false; message: string[] }
> {
  const writes: (LastWrite | null)[] = [];
  for (let start = 0; start < items.length; start += HISTORY_BATCH) {
    const batch = items.slice(start, start + HISTORY_BATCH);
    const answered = await runGraphql({ context, query: buildStatusEventsQuery({ issues: batch }) });
    const data = answered.ok ? (answered.data as Record<string, { issue?: { timelineItems?: { nodes?: EventNode[] } | null } | null } | null>) : {};
    for (const [index, item] of batch.entries()) {
      const nodes = data[`i${index}`]?.issue?.timelineItems?.nodes;
      if (!Array.isArray(nodes)) {
        return { ok: false, message: [`issues schema: could not read the Status history of ${item.ref}.`, ...answered.cause] };
      }
      const last = nodes
        .flatMap((node) => (node?.project?.number === schema.project.number && typeof node.createdAt === 'string' ? [node] : []))
        .sort((a, b) => byCodeUnit(String(a.createdAt), String(b.createdAt)))
        .at(-1);
      writes.push(last !== undefined && wroteCurrent({ item, event: last }) ? { actor: last.actor?.login ?? 'an unknown actor', at: String(last.createdAt) } : null);
    }
  }
  return { ok: true, writes };
}

/** Read every item, judge it, and read the writer of each drifted one's current Status. */
export async function readStatusDrift({ context, schema }: { context: VerbContext; schema: IssueSchema }): Promise<StatusRead> {
  const listed = await readItems({ context, schema });
  if (!listed.ok) return listed;
  const report = classifyStatus({ schema, items: listed.items });
  const written = await lastWrites({ context, schema, items: report.drifted });
  if (!written.ok) return written;
  const lines = report.drifted.map((item, index) => describeDrift({ schema, item, lastWrite: written.writes[index] ?? null }));
  return { ok: true, report, lines };
}
