import { citesIssue, parseIssueRef } from '../args.js';
import { failLoud, refuse, type VerbContext } from '../context.js';
import { EXIT_OK, type ExitCode } from '../gh.js';
import { printBand, requireItem, stampGroomed, writeField } from '../items.js';
import { bandSearchText, orderingField, searchIssues } from '../query.js';
import { bothForms, fieldName, optionsWithRole, optionsWrittenBy, resolveChoice, statusPick } from '../schema/vocabulary.js';
import type { FieldKey } from '../schema/types.js';
import { usage } from '../usage.js';

/** The fields `set` may write besides `Priority`: the flag each is spelled with, and its key. */
const SETTABLE: ReadonlyArray<readonly [flag: string, field: FieldKey]> = [['effort', 'effort']];

/**
 * Set grooming fields by name.
 *
 * STATUS IS NOT SETTABLE HERE, deliberately: `set --status "In Progress"` would perform
 * exactly the write `start` exists to guard — a front door beside an unlocked side door.
 */
export async function set(context: VerbContext): Promise<ExitCode> {
  const { flags, log } = context;

  if (flags['status'] !== undefined) {
    const { schema } = context;
    const status = fieldName(schema, 'status');
    const terminal = optionsWithRole(schema, { field: 'status', role: 'terminal' })
      .map((option) => option.name)
      .join(', ');
    return refuse({
      log,
      lines: [
        `issues set: ${status} is not this verb to write.`,
        `  \`issues:start\` moves an issue to ${statusPick(schema, { writtenBy: 'start' }).name} (and checks it was groomed first),`,
        `  \`issues:park\` moves it to ${statusPick(schema, { writtenBy: 'park' }).name}, and the built-in workflows write ${terminal}.`,
      ],
    });
  }

  const issue = parseIssueRef({ ref: flags['issue'], owner: context.owner });
  if (!issue.ok) {
    return refuse({ log, lines: ['issues set: --issue must be owner/repo#N, repo#N, or a URL.'] });
  }

  const { schema } = context;
  const writes: Array<{ key: FieldKey; field: string; value: string }> = [];
  for (const [flag, key] of SETTABLE) {
    const value = flags[flag];
    if (value === undefined) continue;
    if (typeof value !== 'string') {
      return refuse({ log, lines: [`issues set: --${flag} needs a value.`] });
    }
    const field = fieldName(schema, key);
    const choices = optionsWrittenBy(schema, { field: key, verb: 'set' });
    const chosen = resolveChoice(choices, value);
    if (chosen === null) {
      return refuse({
        log,
        lines: [`issues set: \`${value}\` is not a valid ${field}.`, `  Valid: ${bothForms(choices)}`],
      });
    }
    writes.push({ key, field, value: chosen.name });
  }

  // `set --priority` writes the bands `written_by` gives it — every band, today.
  const priorityField = fieldName(schema, 'priority');
  const bands = optionsWrittenBy(schema, { field: 'priority', verb: 'set' });
  const priorityFlag = flags['priority'];
  const chosenBand = typeof priorityFlag === 'string' ? resolveChoice(bands, priorityFlag) : null;
  if (priorityFlag !== undefined && chosenBand === null) {
    return refuse({
      log,
      lines: [
        `issues set: \`${String(priorityFlag)}\` is not a valid ${priorityField}.`,
        `  Valid: ${bothForms(bands)}`,
      ],
    });
  }
  const priority = chosenBand?.name;

  if (writes.length === 0 && priority === undefined) {
    return refuse({ log, lines: ['issues set: no field was named — nothing to set.', usage(context.schema)] });
  }

  const rationale = typeof flags['rationale'] === 'string' ? flags['rationale'] : undefined;
  const itemText = [
    `issue:     ${issue.owner}/${issue.label}`,
    ...(priority === undefined ? [] : [`priority:  ${String(priority)}`]),
    ...writes.map((write) => `${`${write.field.toLowerCase()}:`.padEnd(10)} ${write.value}`),
    ...(rationale === undefined ? [] : ['', `rationale: ${rationale}`]),
  ];

  const located = await requireItem({
    context,
    issue,
    item: itemText,
    withTriageLabel: priority !== undefined,
  });
  if (!located.ok) return located.code;

  // THE BAND IS PRINTED BEFORE THE RATIONALE IS JUDGED, not after. Printed after, it would
  // appear only on a run that was already going to succeed — a receipt for a ranking already
  // made, rather than the input to making one. The groomer this requirement exists for is
  // precisely the one about to be refused: the just-in-time groomer who has one item in
  // context and has never seen the queue.
  if (typeof priority === 'string') {
    // ONE SEARCH REQUEST, NO BOARD SCAN (plan step 4.5). With the ordering field on the issue
    // the band is a search filter — `field.priority:"P1"` scoped to the board — where it used
    // to be the whole board filtered client-side: 7 pages at 2 points each, 14 GraphQL points
    // for one printed band (measured 2026-09-16). The reply is re-asserted below.
    const searched = bandSearchText(schema, priority);
    const occupants = await searchIssues({ context, q: searched });
    if (!occupants.ok) return failLoud({ log, message: occupants.message, item: itemText });
    // The search is re-asserted against what came back, and an unsound band stops the run
    // BEFORE any write: a groomer ranking into a band that is really the whole board has
    // been given a licence, and the write that follows would record that ranking.
    const printed = await printBand({
      context,
      items: occupants.items,
      band: priority,
      field: orderingField(schema).name,
      exclude: issue.label,
      searched,
    });
    if (!printed.ok) return failLoud({ log, message: printed.message, item: itemText });

    if (rationale === undefined || rationale.trim().length === 0) {
      return refuse({
        log,
        lines: [
          'issues set: --priority requires --rationale.',
          '  Priority is impact ranked against the queue; an unexplained band is not a ranking.',
          '  The band is printed above — rank against it, then re-run with --rationale.',
        ],
      });
    }
    if (!citesIssue({ rationale, subject: issue })) {
      return refuse({
        log,
        lines: [
          'issues set: the rationale must cite at least one already-prioritised issue this',
          '  item was ranked against — a pinned anchor or a peer, as `#N`, `owner/repo#N`',
          `  or an issue URL. Citing ${issue.label} itself is not a comparison.`,
          '  The band is printed above; cite something in it.',
        ],
      });
    }
  }

  const written: string[] = [];
  const target = { itemId: String(located.item.id), issueId: located.issueId };
  for (const write of [
    ...writes,
    ...(typeof priority === 'string' ? [{ key: 'priority' as const, field: priorityField, value: priority }] : []),
  ]) {
    const landed = await writeField({ context, target, key: write.key, value: write.value });
    if (!landed.ok) return failLoud({ log, message: landed.message, item: itemText, written });
    log(`${issue.label}: ${write.field} = ${write.value}`);
    written.push(`${issue.label}: ${write.field} = ${write.value}`);
  }

  if (typeof priority !== 'string' || rationale === undefined) return EXIT_OK;
  return stampGroomed({ context, issue, located, itemText, rationale, written });
}
