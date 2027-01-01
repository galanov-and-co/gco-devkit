import { parseIssueRef, type IssueRef } from '../args.js';
import { readItemText, type FlatItem } from '../board.js';
import { ensureResolved, failLoud, refuse, runGraphql, type VerbContext } from '../context.js';
import { EXIT_OK, type ExitCode } from '../gh.js';
import { fetchProjectItem, writeField, writeLabel } from '../items.js';
import { buildAddItemMutation } from '../mutations.js';
import { fieldName, originLabels, statusPick } from '../schema/vocabulary.js';

/**
 * Put one issue on the board, or seed a status on a board item carrying none, or report the
 * status it already has. What `add` does once the board has been read, and what `link` does
 * for each end it finds off the board.
 *
 * THE SEED FOLLOWS THE ISSUE'S STATE: `Inbox` for an open issue, `Done` for a closed one. A
 * closed issue has already had its close, so `Item closed` will never fire for it again, and
 * an `Inbox` seed would leave it contradicting its issue for good
 * (galanov-and-co/gco-portfolio#151).
 */
export async function admit({
  context,
  issue,
  issueId,
  closed,
  existing,
  itemText,
  written = [],
}: {
  context: VerbContext;
  issue: IssueRef;
  issueId: string;
  /** Whether the issue is closed: it is seeded at the terminal status, not the entry state. */
  closed: boolean;
  existing: FlatItem | null;
  itemText: readonly string[];
  /**
   * What the calling verb already wrote, for the fail-loud footer. Appended to as this writes,
   * so a verb admitting several issues (`link`) reports every add before the one that failed.
   */
  written?: string[];
}): Promise<ExitCode> {
  const { log, schema } = context;
  const statusField = fieldName(schema, 'status');
  const entry = statusPick(schema, { role: closed ? 'terminal' : 'entry-state' }).name;
  const why = closed ? ' — the issue is closed.' : '';

  if (existing !== null) {
    const priorStatus = readItemText(existing, statusField) ?? '';
    if (priorStatus.length > 0) {
      log(`${issue.label} is already on the board at ${statusField}=${priorStatus}.`);
      return EXIT_OK;
    }
    // On the board carrying no status at all — the state an auto-add workflow produces and no
    // view can see. Seed it without adding it a second time.
    const seeded = await writeField({ context, target: { itemId: String(existing.id), issueId }, key: 'status', value: entry });
    if (!seeded.ok) return failLoud({ log, message: seeded.message, item: itemText, written });
    log(`${issue.label} was on the board with no ${statusField}; seeded ${entry}${closed ? why : '. It is ungroomed.'}`);
    written.push(`${issue.label}: ${statusField} = ${entry}`);
    return EXIT_OK;
  }

  const resolved = await ensureResolved(context);
  if (!resolved.ok) return failLoud({ log, message: resolved.message, item: itemText, written });
  const projectId = context.resolver.projectId();
  if (!projectId.ok) return failLoud({ log, message: projectId.message, item: itemText, written });

  const added = await runGraphql({
    context,
    query: buildAddItemMutation({ projectId: projectId.projectId, contentId: issueId }),
  });
  if (!added.ok || added.data['addProjectV2ItemById'] === null) {
    return failLoud({
      log,
      message: [`issues add: ${issue.label} was not added to the project.`, ...added.cause],
      item: itemText,
      written,
    });
  }
  written.push(`${issue.label} was added to the project board`);
  const itemId = (added.data['addProjectV2ItemById'] as { item?: { id?: unknown } } | null)?.item?.id;
  if (typeof itemId !== 'string' || itemId.length === 0) {
    return failLoud({
      log,
      message: [
        `issues add: ${issue.label} was sent to the project, but the API returned no item id,`,
        `  so its ${statusField} could not be seeded. Set it by hand.`,
        ...added.cause,
      ],
      item: itemText,
      written,
    });
  }

  const seeded = await writeField({ context, target: { itemId, issueId }, key: 'status', value: entry });
  if (!seeded.ok) return failLoud({ log, message: seeded.message, item: itemText, written });
  written.push(`${issue.label}: ${statusField} = ${entry}`);

  log(
    closed
      ? `${issue.label}: added at ${statusField}=${entry}${why}`
      : `${issue.label}: added at ${statusField}=${entry}. It is ungroomed until ${fieldName(schema, 'groomed')} is stamped.`,
  );
  return EXIT_OK;
}

/**
 * Add an existing issue to the project — the accepted gap for issues filed in the web UI.
 *
 * Seeds a status only when the item has none — `Inbox`, or `Done` for a closed issue — so
 * re-running this on an issue that is already being worked cannot knock it back to Inbox.
 *
 * IT ALSO SAYS WHO FILED THE ISSUE. `capture` labels what it files, so an issue entering the
 * board with neither origin label was filed by hand: it gets `from-human`. Written before the
 * add, so a run that fails part-way is completed by running it again. An item already at a
 * status is left alone.
 *
 * RESOLVE BEFORE ADDING, and the order is the whole point. The add is a WRITE, while every
 * refusal is knowable only from a READ. Adding first put the refusal after the write it
 * should have prevented: a ref naming a PULL REQUEST resolves, the add boards it, the verb
 * refuses, and an item is left at an empty `Status` no view can see.
 */
export async function add(context: VerbContext): Promise<ExitCode> {
  const { flags, log, schema } = context;
  const issue = parseIssueRef({ ref: flags['issue'], owner: context.owner });
  if (!issue.ok) {
    return refuse({ log, lines: ['issues add: --issue must be owner/repo#N, repo#N, or a URL.'] });
  }
  const itemText = [`issue: ${issue.owner}/${issue.label}`, 'intent: add to the project board'];

  const { human, agent } = originLabels(schema);

  const found = await fetchProjectItem({ context, issue, labels: [human] });
  if (!found.ok && !('refusal' in found)) return failLoud({ log, message: found.message, item: itemText });
  if (!found.ok && (found.reason !== 'not-on-board' || found.issueId === undefined)) {
    return refuse({ log, lines: found.refusal });
  }

  const issueId = String(found.issueId);
  const existing = found.ok ? found.item : null;
  const entering = existing === null || (readItemText(existing, fieldName(schema, 'status')) ?? '') === '';
  const carried = found.issueLabels ?? [];
  const written: string[] = [];
  if (entering && !carried.includes(human) && !carried.includes(agent)) {
    const labelId = found.labelIds?.[human];
    if (typeof labelId !== 'string') {
      return failLoud({
        log,
        message: [
          `issues add: ${issue.owner}/${issue.repo} carries no \`${human}\` label. Nothing was added.`,
          '  `pnpm exec issues schema apply --apply` creates it.',
        ],
        item: itemText,
      });
    }
    const labelled = await writeLabel({ context, issueId, labelId, name: human, apply: true });
    if (!labelled.ok) return failLoud({ log, message: labelled.message, item: itemText });
    log(`${issue.label}: labelled \`${human}\`.`);
    written.push(`${issue.label}: labelled \`${human}\``);
  }

  return admit({ context, issue, issueId, closed: found.issueClosed === true, existing, itemText, written });
}
