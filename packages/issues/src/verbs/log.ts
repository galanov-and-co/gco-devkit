import { parseIssueRef } from '../args.js';
import { RATE_LIMIT_SELECTION } from '../board.js';
import { refuse, runGraphql, type VerbContext } from '../context.js';
import { EXIT_OK, graphqlString, type ExitCode } from '../gh.js';
import { postComment } from '../items.js';

/** One issue's node id — all a comment needs. */
export function buildIssueIdQuery({
  owner,
  repo,
  number,
}: {
  owner: string;
  repo: string;
  number: number;
}): string {
  return (
    `query { repository(owner: ${graphqlString(owner)}, name: ${graphqlString(repo)}) { ` +
    `issue(number: ${Number(number)}) { id } } ${RATE_LIMIT_SELECTION} }`
  );
}

/**
 * Append a phase-boundary comment.
 *
 * FAILS SOFT, alone among the verbs: progress is a record rather than state, so a missing log
 * line is a gap in an audit trail, and blocking a plan phase on a comment API call would be
 * the worse outcome. A malformed invocation is still refused — fail-soft covers the network,
 * not the arguments.
 */
export async function log(context: VerbContext): Promise<ExitCode> {
  const { flags } = context;
  const issue = parseIssueRef({ ref: flags['issue'], owner: context.owner });
  if (!issue.ok) {
    return refuse({ log: context.log, lines: ['issues log: --issue must be owner/repo#N, repo#N, or a URL.'] });
  }
  const message = flags['message'];
  if (typeof message !== 'string' || message.trim().length === 0) {
    return refuse({ log: context.log, lines: ['issues log: --message is required.'] });
  }

  const warn = (why: readonly string[]): ExitCode => {
    context.log(`issues log: WARNING — the phase-boundary comment was not posted to ${issue.label}.`);
    for (const line of why) context.log(line);
    context.log(`  Unposted: ${message}`);
    context.log('  Continuing: a progress comment is a record, not state, and must never block a phase.');
    return EXIT_OK;
  };

  const answered = await runGraphql({ context, query: buildIssueIdQuery(issue) });
  if (!answered.ok) return warn(answered.message.slice(1));
  const issueId = (answered.data as { repository?: { issue?: { id?: unknown } | null } | null }).repository
    ?.issue?.id;
  if (typeof issueId !== 'string') {
    return warn([`  ${issue.owner}/${issue.repo} has no issue #${issue.number} this token can read.`]);
  }

  const posted = await postComment({ context, subjectId: issueId, body: message });
  if (!posted.ok) return warn(posted.message.slice(1));

  context.log(`${issue.label}: ${message}`);
  return EXIT_OK;
}
