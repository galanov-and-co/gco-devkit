import { parseIssueRef, type IssueRef } from '../args.js';
import { failLoud, refuse, runGraphql, type VerbContext } from '../context.js';
import { EXIT_OK, type ExitCode } from '../gh.js';
import { requireItem, stampGroomed, writeField } from '../items.js';
import { buildCloseNotPlannedMutation } from '../mutations.js';
import { fieldName, statusPick, triageLabel } from '../schema/vocabulary.js';

type Prepared =
  | { code: ExitCode }
  | { code: undefined; issue: IssueRef; rationale: string; itemText: string[] };

/** The argument check `park` and `reject` share. */
function prepareGrooming(context: VerbContext, verb: 'park' | 'reject'): Prepared {
  const { flags, log } = context;
  const issue = parseIssueRef({ ref: flags['issue'], owner: context.owner });
  if (!issue.ok) {
    return {
      code: refuse({ log, lines: [`issues ${verb}: --issue must be owner/repo#N, repo#N, or a URL.`] }),
    };
  }
  const rationale = flags['rationale'];
  if (typeof rationale !== 'string' || rationale.trim().length === 0) {
    return {
      code: refuse({
        log,
        lines: [
          `issues ${verb}: --rationale is required.`,
          '  This is a grooming outcome, and a grooming outcome without a reason is a',
          '  decision nobody can audit later.',
        ],
      }),
    };
  }
  return {
    code: undefined,
    issue,
    rationale,
    itemText: [`issue:     ${issue.owner}/${issue.label}`, '', `rationale: ${rationale}`],
  };
}

/**
 * Park a groomed item: `Groomed` stamped, then `Status=Watch`.
 *
 * Parking stamps `Groomed` because a deliberately parked item IS groomed — otherwise a parked
 * item later promoted to `Ready` would be refused by `start`.
 *
 * THE STAMP GOES FIRST, and the order is the whole point. These are separate requests with no
 * transaction around them, so one can land alone. Stamping first leaves an item groomed but
 * not yet parked — visible, re-runnable, startable. Parking first would leave `Status=Watch`
 * with an empty `Groomed`, the state `start` would later refuse.
 */
export async function park(context: VerbContext): Promise<ExitCode> {
  const prepared = prepareGrooming(context, 'park');
  if (prepared.code !== undefined) return prepared.code;

  const located = await requireItem({
    context,
    issue: prepared.issue,
    item: prepared.itemText,
    labels: [triageLabel(context.schema)],
  });
  if (!located.ok) return located.code;

  const written: string[] = [];
  const stamped = await stampGroomed({
    context,
    issue: prepared.issue,
    located,
    itemText: prepared.itemText,
    rationale: prepared.rationale,
    written,
  });
  if (stamped !== EXIT_OK) return stamped;

  const parked = await writeField({
    context,
    target: { itemId: String(located.item.id), issueId: located.issueId },
    key: 'status',
    value: statusPick(context.schema, { writtenBy: 'park' }).name,
  });
  if (!parked.ok) {
    return failLoud({ log: context.log, message: parked.message, item: prepared.itemText, written });
  }

  context.log(`${prepared.issue.label}: ${fieldName(context.schema, 'status')} = ${statusPick(context.schema, { writtenBy: 'park' }).name}`);
  return EXIT_OK;
}

/** Reject a groomed item: `Groomed` stamped, then closed as *not planned*. */
export async function reject(context: VerbContext): Promise<ExitCode> {
  const prepared = prepareGrooming(context, 'reject');
  if (prepared.code !== undefined) return prepared.code;

  const located = await requireItem({
    context,
    issue: prepared.issue,
    item: prepared.itemText,
    labels: [triageLabel(context.schema)],
  });
  if (!located.ok) return located.code;

  const written: string[] = [];
  const stamped = await stampGroomed({
    context,
    issue: prepared.issue,
    located,
    itemText: prepared.itemText,
    rationale: prepared.rationale,
    written,
  });
  if (stamped !== EXIT_OK) return stamped;

  const closed = await runGraphql({
    context,
    query: buildCloseNotPlannedMutation({ issueId: located.issueId }),
  });
  const landed = closed.ok ? closed.data['closeIssue'] : null;
  if (!closed.ok || landed === null || landed === undefined) {
    return failLoud({
      log: context.log,
      message: [
        'issues reject: the issue was groomed but not closed.',
        ...closed.cause,
      ],
      item: prepared.itemText,
      written,
    });
  }
  context.log(`${prepared.issue.label}: closed as not planned.`);
  return EXIT_OK;
}
