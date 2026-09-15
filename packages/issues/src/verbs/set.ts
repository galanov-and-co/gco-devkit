import { citesIssue, parseIssueRef } from '../args.js';
import { ITEM_CONTENT_FIELDS } from '../board.js';
import { FIELD_VALUES } from '../constants.js';
import { failLoud, refuse, type VerbContext } from '../context.js';
import { EXIT_OK, type ExitCode } from '../gh.js';
import { printBand, requireItem, setField, stampGroomed } from '../items.js';
import { USAGE } from '../usage.js';

/** The fields `set` may write besides `Priority`, and the flag each is spelled with. */
const SETTABLE = [['effort', 'Effort']] as const;

/**
 * What the band print reads, and therefore what its scan selects. Every entry is
 * load-bearing: `Priority` filters the band, `repository` and `number` build the label and
 * address the rationale read, `title` is printed beside it.
 */
const BAND_SELECTION = { fields: ['Priority'], content: [...ITEM_CONTENT_FIELDS] };

/**
 * Set grooming fields by name.
 *
 * STATUS IS NOT SETTABLE HERE, deliberately: `set --status "In Progress"` would perform
 * exactly the write `start` exists to guard — a front door beside an unlocked side door.
 */
export async function set(context: VerbContext): Promise<ExitCode> {
  const { flags, log } = context;

  if (flags['status'] !== undefined) {
    return refuse({
      log,
      lines: [
        'issues set: Status is not this verb to write.',
        '  `issues:start` moves an issue to In Progress (and checks it was groomed first),',
        '  `issues:park` moves it to Watch, and the built-in workflows write Done.',
      ],
    });
  }

  const issue = parseIssueRef({ ref: flags['issue'], owner: context.owner });
  if (!issue.ok) {
    return refuse({ log, lines: ['issues set: --issue must be owner/repo#N, repo#N, or a URL.'] });
  }

  const writes: Array<{ field: string; value: string }> = [];
  for (const [flag, field] of SETTABLE) {
    const value = flags[flag];
    if (value === undefined) continue;
    if (typeof value !== 'string') {
      return refuse({ log, lines: [`issues set: --${flag} needs a value.`] });
    }
    const vocabulary: readonly string[] = FIELD_VALUES[field];
    if (!vocabulary.includes(value)) {
      return refuse({
        log,
        lines: [`issues set: \`${value}\` is not a valid ${field}.`, `  Valid: ${vocabulary.join(', ')}`],
      });
    }
    writes.push({ field, value });
  }

  const priority = flags['priority'];
  if (
    priority !== undefined &&
    (typeof priority !== 'string' || !(FIELD_VALUES.Priority as readonly string[]).includes(priority))
  ) {
    return refuse({
      log,
      lines: [
        `issues set: \`${String(priority)}\` is not a valid Priority.`,
        `  Valid: ${FIELD_VALUES.Priority.join(', ')}`,
      ],
    });
  }

  if (writes.length === 0 && priority === undefined) {
    return refuse({ log, lines: ['issues set: no field was named — nothing to set.', USAGE] });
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
    const scanned = await located.items(BAND_SELECTION);
    if (!scanned.ok) return failLoud({ log, message: scanned.message, item: itemText });
    await printBand({ context, items: scanned.items, band: priority, exclude: located.item.id });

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
  for (const write of [
    ...writes,
    ...(typeof priority === 'string' ? [{ field: 'Priority', value: priority }] : []),
  ]) {
    const landed = await setField({
      context,
      itemId: String(located.item.id),
      field: write.field,
      value: write.value,
    });
    if (!landed.ok) return failLoud({ log, message: landed.message, item: itemText, written });
    log(`${issue.label}: ${write.field} = ${write.value}`);
    written.push(`${issue.label}: ${write.field} = ${write.value}`);
  }

  if (typeof priority !== 'string' || rationale === undefined) return EXIT_OK;
  return stampGroomed({ context, issue, located, itemText, rationale, written });
}
