import { parseIssueRef } from '../args.js';
import { readItemField } from '../board.js';
import { failLoud, refuse, type VerbContext } from '../context.js';
import { EXIT_OK, type ExitCode } from '../gh.js';
import { requireItem, setField } from '../items.js';

/**
 * Start work: refuses unless `Groomed` is stamped and `Status=Ready`.
 *
 * One of the mechanical enforcement points the model has. The refusal names grooming as the
 * next action, because "refused" without a next action just gets worked around.
 */
export async function start(context: VerbContext): Promise<ExitCode> {
  const { flags, log } = context;
  const issue = parseIssueRef({ ref: flags['issue'], owner: context.owner });
  if (!issue.ok) {
    return refuse({ log, lines: ['issues start: --issue must be owner/repo#N, repo#N, or a URL.'] });
  }
  const itemText = [`issue: ${issue.owner}/${issue.label}`, 'intent: Status = In Progress'];

  const located = await requireItem({ context, issue, item: itemText });
  if (!located.ok) return located.code;

  const groomed = readItemField(located.item, 'Groomed');
  if (groomed === undefined || String(groomed).trim().length === 0) {
    return refuse({
      log,
      lines: [
        `issues start: ${issue.label} has not been groomed — no Groomed date is stamped.`,
        '  Groom it first: `pnpm issues:set --issue <ref> --priority <P0..P3> --rationale "…"`,',
        '  or `pnpm issues:park` / `pnpm issues:reject` if it should not be worked at all.',
      ],
    });
  }

  const status = readItemField(located.item, 'Status');
  if (status !== 'Ready') {
    return refuse({
      log,
      lines: [
        `issues start: ${issue.label} is \`${String(status ?? '(no status)')}\`, not \`Ready\`.`,
        '  Only a Ready item can be started. Move it to Ready on the board once it is',
        '  genuinely next up.',
      ],
    });
  }

  const written = await setField({
    context,
    itemId: String(located.item.id),
    field: 'Status',
    value: 'In Progress',
  });
  if (!written.ok) return failLoud({ log, message: written.message, item: itemText });

  log(`${issue.label}: Status = In Progress. Re-verify it still reproduces before planning.`);
  return EXIT_OK;
}
