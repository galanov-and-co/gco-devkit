import { parseIssueRef, type IssueRef } from '../args.js';
import { buildLinkQuery, type FlatItem, type ItemNode } from '../board.js';
import { failLoud, refuse, runGraphql, type VerbContext } from '../context.js';
import { EXIT_OK, type ExitCode } from '../gh.js';
import { boardMembership } from '../items.js';
import { buildAddSubIssueMutation } from '../mutations.js';
import { admit } from './add.js';

interface LinkEnd {
  id?: string;
  number?: number;
  state?: string;
  parent?: { number?: number; repository?: { nameWithOwner?: string } | null } | null;
  projectItems?: { nodes?: (ItemNode | null)[] | null } | null;
}

interface LinkReply {
  child?: { issue?: LinkEnd | null } | null;
  parent?: { issue?: LinkEnd | null } | null;
}

/**
 * Hang one issue under another as a sub-issue.
 *
 * SUB-ISSUES CARRY UNITS OF WORK, never units of process (`portfolio/rules/work-tracking.md`
 * §8): the items a plan discharges, and a per-repository split where the work proceeds
 * independently.
 *
 * THE PRE-CHECK IS THE POINT. `addSubIssue` accepts `replaceParent`, and this verb never
 * passes it: silently re-homing a child rewrites a hierarchy this invocation never named. A
 * child already under the requested parent is reported and nothing is mutated, so re-running
 * the same link is free; a child under a DIFFERENT parent is refused with both parents named.
 *
 * ADMISSION IS NOT GROOMING. An open end that is off the board is added at `Inbox`, and says
 * in its own output that it is ungroomed; a closed one is added at `Done`. Both ends' board membership comes back in the one
 * query that reads the parent link, so neither end costs a read of its own; every refusal
 * either end can produce is decided before anything is written.
 */
export async function link(context: VerbContext): Promise<ExitCode> {
  const { flags, log } = context;
  const child = parseIssueRef({ ref: flags['issue'], owner: context.owner });
  if (!child.ok) {
    return refuse({ log, lines: ['issues link: --issue must be owner/repo#N, repo#N, or a URL.'] });
  }
  const parent = parseIssueRef({ ref: flags['parent'], owner: context.owner });
  if (!parent.ok) {
    return refuse({ log, lines: ['issues link: --parent must be owner/repo#N, repo#N, or a URL.'] });
  }

  const childRef = `${child.owner}/${child.repo}#${child.number}`;
  const parentRef = `${parent.owner}/${parent.repo}#${parent.number}`;
  const itemText = [
    `child: ${childRef}`,
    `parent: ${parentRef}`,
    'intent: hang the child under the parent as a sub-issue',
  ];

  if (childRef.toLowerCase() === parentRef.toLowerCase()) {
    return refuse({
      log,
      lines: [
        `issues link: ${child.label} cannot be its own parent.`,
        '  A sub-issue hangs one unit of work under another; naming the same issue on both',
        '  sides names no hierarchy at all.',
      ],
    });
  }

  const answered = await runGraphql({
    context,
    query: buildLinkQuery({ child, parent, extra: context.resolver.selection() }),
  });
  if (!answered.ok) return failLoud({ log, message: answered.message, item: itemText });
  context.resolver.absorb(answered.data);
  const reply = answered.data as LinkReply;

  const ends: [string, IssueRef, LinkEnd | null | undefined][] = [
    ['--issue', child, reply.child?.issue],
    ['--parent', parent, reply.parent?.issue],
  ];
  for (const [role, issue, node] of ends) {
    if (node !== null && node !== undefined && typeof node.id === 'string') continue;
    return refuse({
      log,
      lines: [
        `issues link: ${role} ${issue.label} is not an issue this token can read.`,
        '  Check the reference — both ends of a sub-issue link are issues, and a pull',
        '  request is not one of them.',
      ],
    });
  }
  const childNode = reply.child?.issue as LinkEnd & { id: string };
  const parentNode = reply.parent?.issue as LinkEnd & { id: string };

  const existing = childNode.parent;
  if (existing !== null && existing !== undefined) {
    const existingRef = `${existing.repository?.nameWithOwner}#${existing.number}`;
    if (existingRef.toLowerCase() === parentRef.toLowerCase()) {
      log(`${child.label} is already a sub-issue of ${parent.label}. Nothing was changed.`);
      return EXIT_OK;
    }
    return refuse({
      log,
      lines: [
        `issues link: ${child.label} is already a sub-issue of ${existingRef}.`,
        `  It was asked to hang under ${parentRef} instead. Re-homing a child rewrites a`,
        '  hierarchy this command never named, so this verb never does it. Detach it in the',
        '  issue UI first, then re-run this.',
      ],
    });
  }

  const admissions: { issue: IssueRef; issueId: string; closed: boolean; existing: FlatItem | null }[] = [];
  for (const [issue, node] of [
    [child, childNode],
    [parent, parentNode],
  ] as const) {
    const membership = boardMembership({
      nodes: node.projectItems?.nodes,
      issue,
      projectNumber: context.projectNumber,
      owner: context.owner,
    });
    if (!membership.ok && membership.reason !== 'not-on-board') {
      return refuse({ log, lines: membership.refusal });
    }
    admissions.push({ issue, issueId: node.id, closed: node.state === 'CLOSED', existing: membership.ok ? membership.item : null });
  }

  const written: string[] = [];
  for (const admission of admissions) {
    const admitted = await admit({ context, ...admission, itemText, written });
    if (admitted !== EXIT_OK) return admitted;
  }

  const linked = await runGraphql({
    context,
    query: buildAddSubIssueMutation({ parentId: parentNode.id, childUrl: child.url }),
  });
  const hung = linked.ok ? linked.data['addSubIssue'] : null;
  if (!linked.ok || hung === null || hung === undefined) {
    return failLoud({
      log,
      message: [
        `issues link: ${child.label} was NOT hung under ${parent.label}.`,
        ...linked.cause,
      ],
      item: itemText,
      written,
    });
  }

  log(`${child.label} is now a sub-issue of ${parent.label}.`);
  return EXIT_OK;
}
