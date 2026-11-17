import { parseIssueRef } from '../args.js';
import { readItemField, readItemText } from '../board.js';
import { failLoud, refuse, type VerbContext } from '../context.js';
import { EXIT_OK, type ExitCode } from '../gh.js';
import { requireItem, writeField } from '../items.js';
import { fieldName, optionsWithRole, priorityPlaceholder, statusPick } from '../schema/vocabulary.js';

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
  const { schema } = context;
  const statusField = fieldName(schema, 'status');
  const groomedField = fieldName(schema, 'groomed');
  const target = statusPick(schema, { writtenBy: 'start' }).name;
  const startable = optionsWithRole(schema, { field: 'status', role: 'startable' }).map((option) => option.name);
  const itemText = [`issue: ${issue.owner}/${issue.label}`, `intent: ${statusField} = ${target}`];

  const located = await requireItem({ context, issue, item: itemText });
  if (!located.ok) return located.code;

  const groomed = readItemText(located.item, groomedField);
  if (groomed === undefined || groomed.trim().length === 0) {
    return refuse({
      log,
      lines: [
        `issues start: ${issue.label} has not been groomed — no ${groomedField} date is stamped.`,
        `  Groom it first: \`pnpm issues:set --issue <ref> --priority ${priorityPlaceholder(schema)} --rationale "…"\`,`,
        '  or `pnpm issues:park` / `pnpm issues:reject` if it should not be worked at all.',
      ],
    });
  }

  const status = readItemField(located.item, statusField);
  if (!startable.includes(String(status))) {
    return refuse({
      log,
      lines: [
        `issues start: ${issue.label} is \`${readItemText(located.item, statusField) ?? '(no status)'}\`, not \`${startable.join('` or `')}\`.`,
        `  Only a ${startable.join(' or ')} item can be started. Move it to ${startable.join(' or ')} on the board once it is`,
        '  genuinely next up.',
      ],
    });
  }

  const written = await writeField({
    context,
    target: { itemId: String(located.item.id), issueId: located.issueId },
    key: 'status',
    value: target,
  });
  if (!written.ok) return failLoud({ log, message: written.message, item: itemText });

  log(`${issue.label}: ${statusField} = ${target}. Re-verify it still reproduces before planning.`);
  return EXIT_OK;
}
