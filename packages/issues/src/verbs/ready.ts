import { flagEnabled, parseIssueRef } from '../args.js';
import { batchAlias, itemLabel, readItemField, type FlatItem } from '../board.js';
import { FIELD_VALUES, PAST_READY } from '../constants.js';
import { ensureResolved, errorsFor, failLoud, refuse, runGraphql, type VerbContext } from '../context.js';
import { EXIT_CANNOT_RUN, EXIT_OK, type ExitCode } from '../gh.js';
import { requireItem, scanProjectItems, setField } from '../items.js';
import { buildSetFieldBatch } from '../mutations.js';

/** `ready --all`'s default `--limit` — the groom sweep's own per-run count (proposal §8). */
export const READY_ALL_DEFAULT_LIMIT = 20;

/** Promotions per aliased mutation request. */
export const PROMOTION_BATCH_SIZE = 50;

/**
 * What `ready --all` reads: the promotion filter (`Status`, `Groomed`), the canonical order
 * (`Priority`, and each value's `updatedAt`), and the label it prints on every promotion
 * and on the stopped-at line.
 */
const PROMOTION_SELECTION = {
  fields: ['Status', 'Groomed', 'Priority'],
  content: ['number', 'repository'],
};

/** Why an item may not be promoted, or null when it may. */
function readyRefusal({ item, label }: { item: FlatItem; label: string }): string[] | null {
  const groomed = readItemField(item, 'Groomed');
  if (groomed === undefined || String(groomed).trim().length === 0) {
    return [
      `issues ready: ${label} has not been groomed — no Groomed date is stamped.`,
      '  Groom it first: `pnpm issues:set --issue <ref> --priority <P0..P3> --rationale "…"`,',
      '  or `pnpm issues:park` / `pnpm issues:reject` if it should not be worked at all.',
    ];
  }
  const status = readItemField(item, 'Status');
  if ((PAST_READY as readonly string[]).includes(String(status))) {
    return [
      `issues ready: ${label} is \`${String(status)}\`, which is already past Ready.`,
      '  Promotion moves an item forward, never back.',
    ];
  }
  return null;
}

/**
 * The canonical promotion order: priority band (P0 first, an unbanded item last), then the
 * item that has sat at its status longest, then the issue number, then the repository.
 *
 * "Longest at status" is the `Status` value's own `updatedAt`. An item whose timestamp is
 * unreadable sorts after every item whose timestamp is known — it cannot be shown to have
 * waited longer.
 */
export function canonicalOrder(items: readonly FlatItem[]): FlatItem[] {
  const bands: readonly string[] = FIELD_VALUES.Priority;
  const band = (item: FlatItem): number => {
    const index = bands.indexOf(String(readItemField(item, 'Priority') ?? ''));
    return index === -1 ? bands.length : index;
  };
  const since = (item: FlatItem): number => {
    const stamp = Date.parse(item.fieldUpdatedAt?.['Status'] ?? '');
    return Number.isNaN(stamp) ? Number.POSITIVE_INFINITY : stamp;
  };
  return [...items].sort(
    (a, b) =>
      band(a) - band(b) ||
      (since(a) === since(b) ? 0 : since(a) < since(b) ? -1 : 1) ||
      (a.content?.number ?? 0) - (b.content?.number ?? 0) ||
      String(a.content?.repository ?? '').localeCompare(String(b.content?.repository ?? '')),
  );
}

/** `--limit`: a positive integer, or the default when absent; null when malformed. */
function parseLimit(value: unknown): number | null {
  if (value === undefined) return READY_ALL_DEFAULT_LIMIT;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const limit = Number(value);
  return limit > 0 ? limit : null;
}

/**
 * Promote a groomed item to `Status=Ready`, or up to `--limit` of the groomed queue.
 *
 * PROMOTION IS NOT GROOMING, which is why it is a verb of its own rather than a flag on
 * `set`. Grooming decides whether an item is worth doing; promotion asserts it is next up.
 */
export async function ready(context: VerbContext): Promise<ExitCode> {
  const { flags, log } = context;
  const all = flagEnabled(flags['all']);
  const named = flags['issue'] !== undefined;

  if (all === named) {
    return refuse({
      log,
      lines: [
        'issues ready: pass exactly one of --issue <ref> or --all.',
        '  --all promotes groomed items still at Inbox, up to --limit; it skips ungroomed ones.',
      ],
    });
  }

  if (all) return readyAll(context);

  if (flags['limit'] !== undefined) {
    return refuse({ log, lines: ['issues ready: --limit applies to --all only.'] });
  }

  const issue = parseIssueRef({ ref: flags['issue'], owner: context.owner });
  if (!issue.ok) {
    return refuse({ log, lines: ['issues ready: --issue must be owner/repo#N, repo#N, or a URL.'] });
  }
  const itemText = [`issue: ${issue.owner}/${issue.label}`, 'intent: Status = Ready'];

  const located = await requireItem({ context, issue, item: itemText });
  if (!located.ok) return located.code;

  const refusal = readyRefusal({ item: located.item, label: issue.label });
  if (refusal !== null) return refuse({ log, lines: refusal });

  const priorStatus = String(readItemField(located.item, 'Status') ?? '');
  if (priorStatus === 'Ready') {
    log(`${issue.label} is already Ready — nothing to do.`);
    return EXIT_OK;
  }

  const written = await setField({
    context,
    itemId: String(located.item.id),
    field: 'Status',
    value: 'Ready',
  });
  if (!written.ok) return failLoud({ log, message: written.message, item: itemText });

  log(`${issue.label}: Status = Ready`);
  if (priorStatus === 'Blocked') {
    log(
      `  NOTE: ${issue.label} was \`Blocked\`. Promotion cleared the status; it did NOT clear the` +
        ' blocker. Whatever the block was recorded against still stands — confirm it is gone, or' +
        ' move the item back.',
    );
  }
  return EXIT_OK;
}

/**
 * Promote up to `--limit` groomed items at `Inbox`, in canonical order, 50 per request.
 *
 * `Inbox` ONLY, deliberately. `Watch` and `Blocked` items are groomed too, but each was put
 * there by a judgement, and a bulk promotion that silently undid it would be worse than the
 * gap it closes. Promote one of those with `--issue`.
 *
 * The resolver's own request comes first: it resolves `Status=Ready` before any board read,
 * and its `rateLimit` reading is what the scan floor is checked against.
 */
async function readyAll(context: VerbContext): Promise<ExitCode> {
  const { log, flags } = context;
  if (flags['issue'] !== undefined) {
    return refuse({ log, lines: ['issues ready: pass exactly one of --issue <ref> or --all.'] });
  }
  const limit = parseLimit(flags['limit']);
  if (limit === null) {
    return refuse({
      log,
      lines: [`issues ready: --limit must be a positive whole number, not \`${String(flags['limit'])}\`.`],
    });
  }
  const itemText = [`intent: Status = Ready for up to ${limit} groomed item(s) at Inbox`];

  const resolved = await ensureResolved(context);
  if (!resolved.ok) return failLoud({ log, message: resolved.message, item: itemText });
  const target = context.resolver.resolve({ field: 'Status', value: 'Ready' });
  if (!target.ok) return failLoud({ log, message: target.message, item: itemText });

  const scanned = await scanProjectItems({ context, select: PROMOTION_SELECTION });
  if (!scanned.ok) return failLoud({ log, message: scanned.message, item: itemText });

  const atInbox = scanned.items.filter((item) => readItemField(item, 'Status') === 'Inbox');
  const promotable = atInbox.filter(
    (item) => String(readItemField(item, 'Groomed') ?? '').trim().length > 0,
  );
  const skipped = atInbox.length - promotable.length;

  if (promotable.length === 0) {
    log(`issues ready: no groomed item is sitting at Inbox (${skipped} ungroomed item(s) skipped).`);
    return EXIT_OK;
  }

  const ordered = canonicalOrder(promotable);
  const chosen = ordered.slice(0, limit);
  const left = ordered.slice(limit);

  // A bulk write is not atomic, so a failure leaves the queue HALF-promoted. Once anything
  // landed this reports on its own rather than through `failLoud`: it says how many landed,
  // names where it stopped, and how to resume. `failLoud` is used only while `promoted` is 0,
  // which can only be the first batch, since any earlier batch with a refusal returned.
  let promoted = 0;
  for (let start = 0; start < chosen.length; start += PROMOTION_BATCH_SIZE) {
    const batch = chosen.slice(start, start + PROMOTION_BATCH_SIZE);
    const answered = await runGraphql({
      context,
      query: buildSetFieldBatch(
        batch.map((item) => ({
          projectId: target.projectId,
          itemId: String(item.id),
          fieldId: target.fieldId,
          value: { optionId: String(target.optionId) },
        })),
      ),
    });
    const data = answered.ok ? answered.data : {};
    const landed = batch.map((_, index) => {
      const alias = data[batchAlias(index)];
      return alias !== null && alias !== undefined;
    });
    for (const [index, item] of batch.entries()) {
      if (landed[index] !== true) continue;
      promoted += 1;
      log(`${itemLabel(item)}: Status = Ready`);
    }

    // EVERY refused alias is named, each with GitHub's own reason for it: a batch can refuse
    // several items for different reasons, and naming only the first hides the rest.
    const failed = batch.flatMap((item, index) =>
      landed[index] === true ? [] : [{ item, alias: batchAlias(index) }],
    );
    if (failed.length === 0) continue;
    const attributed = new Set(failed.map(({ alias }) => alias));
    const reason = [
      answered.ok ? 'issues ready: GitHub refused part of the promotion request.' : (answered.message[0] ?? ''),
      ...failed.map(({ item, alias }) => {
        const messages = errorsFor(answered, alias);
        return `  ${itemLabel(item)} was not promoted: ${messages.length > 0 ? messages.join('; ') : 'GitHub gave no reason.'}`;
      }),
      // Whatever the reply said that no refused alias accounts for, and `gh`'s exit status.
      ...answered.errors
        .filter((error) => error.field === null || !attributed.has(error.field))
        .map((error) => `  GitHub: ${error.message}`),
      ...answered.cause.filter((line) => !line.startsWith('  GitHub: ')),
    ];
    if (promoted === 0) return failLoud({ log, message: reason, item: itemText });
    for (const line of reason) log(line);
    log('');
    log(`Promoted ${promoted} of ${chosen.length} item(s) before this failure.`);
    const stopped = failed.map(({ item }) => itemLabel(item));
    log(
      `Stopped at ${stopped.join(', ')}, which ${stopped.length === 1 ? 'is' : 'are'} unchanged; no later batch was sent.`,
    );
    log('The promoted items are written. Re-run `pnpm issues:ready --all` to resume — it');
    log('skips what is already past Inbox.');
    return EXIT_CANNOT_RUN;
  }

  log(`Promoted ${promoted} item(s); left ${skipped} ungroomed item(s) at Inbox.`);
  if (left.length > 0) {
    log(
      `Left ${left.length} groomed item(s) at Inbox beyond --limit ${limit}; next up is ` +
        `${itemLabel(left[0] ?? { content: null })}. Re-run to promote the next batch.`,
    );
  }
  return EXIT_OK;
}
