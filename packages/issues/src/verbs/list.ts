import { refuse, type VerbContext } from '../context.js';
import { EXIT_CANNOT_RUN, EXIT_OK, type ExitCode } from '../gh.js';
import { describeQueryItem, planQuery, query } from '../query.js';
import type { Role } from '../schema/types.js';

/** `--limit`'s default: a screenful of the queue. */
export const LIST_DEFAULT_LIMIT = 20;

/** A comma-separated role list, as the flag gave it. */
function roleList(value: unknown): Role[] | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  return value.split(',').map((role) => role.trim()) as Role[];
}

/**
 * List the items carrying a role, in canonical order — `query()` at a terminal, so what a
 * person sees is exactly what `ready --all` and the hub select through.
 *
 *   issues list --role startable --not human-gated --limit 10
 */
export async function list(context: VerbContext): Promise<ExitCode> {
  const { flags, log, schema } = context;
  const role = roleList(flags['role']);
  if (role === null) {
    return refuse({
      log,
      lines: ['issues list: --role <role>[,<role>] is required — the roles every listed item carries.', '  e.g. `issues list --role startable --not human-gated`.'],
    });
  }
  const not = flags['not'] === undefined ? [] : roleList(flags['not']);
  if (not === null) return refuse({ log, lines: ['issues list: --not needs a role, e.g. --not human-gated.'] });

  const rawLimit = flags['limit'];
  const limit = rawLimit === undefined ? LIST_DEFAULT_LIMIT : typeof rawLimit === 'string' && /^\d+$/.test(rawLimit) ? Number(rawLimit) : 0;
  const filter = { role, ...(not.length > 0 ? { not: { role: not } } : {}), sort: 'canonical' as const, limit };

  // A filter the schema cannot answer is the caller's to fix (exit 1); a read that failed is not (exit 2).
  const planned = planQuery(schema, filter);
  if (!planned.ok) return refuse({ log, lines: planned.message.map((line) => line.replace('issues query:', 'issues list:')) });

  const selected = await query({ context, ...filter });
  if (!selected.ok) {
    for (const line of selected.message) log(line);
    return EXIT_CANNOT_RUN;
  }

  const described = `carrying ${role.join(' and ')}${not.length > 0 ? `, not ${not.join(' or ')}` : ''}`;
  log(`issues list: ${selected.matched} item(s) ${described} (read: ${selected.read}).`);
  for (const item of selected.items) log(`  ${describeQueryItem(schema, item)}`);
  const beyond = selected.matched - selected.items.length;
  if (beyond > 0) log(`  … and ${beyond} more beyond --limit ${limit}.`);
  return EXIT_OK;
}
