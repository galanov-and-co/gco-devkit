#!/usr/bin/env node
//
// The third enforcement point of the work-tracking model: a required status check
// asserting that a pull request names the issue it belongs to.
//
// WHY A CHECK AND NOT A SENTENCE. The other two enforcement points are mechanical —
// `issues:set` cannot write `Status`, and `issues:start` refuses an ungroomed or non-`Ready`
// item. This one was a line in a how-to, which is the "gate that passes while doing
// nothing" class this portfolio tracks under its own heading. A how-to can ask; a
// required check refuses.
//
// THREE WAYS TO SATISFY IT, and the third is the one that needed designing:
//
//   Closes #N / Closes owner/repo#N   the merge resolves the issue — the common case
//   Refs owner/repo#N                 the issue is named but must stay OPEN past the
//                                     merge. A mid-plan merge is the worked instance:
//                                     a plan's tracking issue cannot close at phase 6
//                                     of 8, because the closure workflow moves it to
//                                     `Done` within a second and later phases read
//                                     their preconditions from that plan
//   `no-issue` label                  the change has no tracked issue at all, mirroring
//                                     dev-workflow.md's trivial-change escape. The label
//                                     was called `trivial` until the label set was
//                                     consolidated; the name now says what it does rather
//                                     than how big the change was
//   `bot` label                       the pull request was authored by a machine —
//                                     Renovate, Dependabot, release-please — none of which
//                                     can name an issue, because none of them is doing
//                                     tracked work. Each bot applies the label ITSELF at
//                                     creation (Renovate's `labels` in the shared preset,
//                                     Dependabot's `labels:`, release-please's
//                                     `extra-label`), so the check's first run already
//                                     sees it. A labelling workflow reacting to `opened`
//                                     would race this check's own `opened` run and paint
//                                     the pull request red before turning it green
//
// WHY `bot` IS A SECOND LABEL AND NOT A SECOND USE OF `no-issue`. The two say different
// things and the difference is worth keeping legible: `no-issue` is a human's judgement
// that a change needed no issue, `bot` is a statement about who wrote the pull request.
// Collapsing them would make "how much human-authored work is escaping the tracker?"
// unanswerable — every dependency bump would be indistinguishable from a typo fix. It is
// also why the verdict and the refusal message tell them apart rather than reporting one
// generic "exempt".
//
// AN AUTHOR-TYPE RULE WOULD NOT HAVE WORKED. Measured on live pull requests: Renovate and
// release-please open theirs under a human PAT (`agalanov-n`, `user.type: User`) because
// the built-in token triggers no workflows, and a release pull request that cannot report
// a required check can never merge. Only Dependabot is `type: Bot`. So a rule keyed on the
// author would cover one bot of three while looking like it covered all of them.
//
// WHAT THE CHECK CAN AND CANNOT ASSERT. It asserts the FORM of a reference and nothing
// else. It never calls GitHub, so it does not know whether the issue exists, is open, is
// in a repository that exists, or has anything to do with the change: `Closes #999999`
// against a number nobody ever issued passes. Nor can it know whether a pull request
// *should* close its issue — that is a judgement. What it does assert is that the pull
// request is TRACEABLE ON ITS FACE: it names something issue-shaped, or it declares that
// it has no issue. Read "the PR is traceable" as "a reviewer has a reference to follow", not as
// "a reviewer will land on a real issue" — the second is a review's job. `Refs` is
// likewise not a loophole in the closing requirement; it is the honest spelling of
// "traceable, not closing", and using it where `Closes` belongs is a review finding, not
// a check failure.
//
// UNTRUSTED INPUT. The pull request body is attacker-controlled on a fork PR. It is read
// from the environment, never interpolated into a shell command or a workflow expression.
//
// WHY THIS FILE LIVES INSIDE A COMPOSITE ACTION. The check is required on `main` in every
// portfolio repository, so it must not be satisfiable by the pull request it is judging.
// A repo-local script is checked out from the pull request's own HEAD, so a pull request
// rewriting the script would be graded by its own rewrite. `.github/actions/**` is
// resolved by GitHub from `galanov-and-co/gco-devkit` at the ref the reusable pins
// (`@v1`) into `_actions/…`, never from the caller's workspace — and the reusable runs no
// `actions/checkout` at all, so no byte of the pull request's tree is on disk when this
// runs. Changing the check therefore requires a merged gco-devkit change plus the `v1`
// tag move, which is the property the whole arrangement exists for.
//
// DEPENDENCY-FREE ON PURPOSE — `node:` builtins only, so the action needs no install step
// and the required check cannot be taken down by a registry outage.

import process from 'node:process';

/** The check refused: no issue reference and no exempting label. */
export const EXIT_REFUSED = 1;

/**
 * Exempts a pull request that has no tracked issue.
 *
 * Declared in `packages/issues/issue-schema.yaml` with the role `pr-check-exempt`, the same
 * role {@link BOT_LABEL} carries; `schema apply` is what creates it in each repository. It
 * was named `trivial` until then, which described the change rather than the label's one
 * use, and nothing accepts the old name — a pull request still wearing it is relabelled.
 */
export const NO_ISSUE_LABEL = 'no-issue';

/**
 * Exempts a machine-authored pull request. Normally applied by the bot itself at creation,
 * from the bot's own configuration; a human applies it only to backfill a pull request
 * opened before that configuration existed. This check cannot tell the two apart — it reads
 * the label and not its author — so misuse is caught in review, not here.
 * `portfolio/rules/work-tracking.md` §6 is the authority on both.
 *
 * Distinct from {@link NO_ISSUE_LABEL} on purpose: the two record different facts and must
 * stay countable apart.
 */
export const BOT_LABEL = 'bot';

/**
 * The closing keywords GitHub itself honours. Spelled out rather than abbreviated to a
 * character class so the set is auditable against GitHub's documented list.
 */
const CLOSING_KEYWORDS = [
  'close',
  'closes',
  'closed',
  'fix',
  'fixes',
  'fixed',
  'resolve',
  'resolves',
  'resolved',
];

/**
 * The three issue-reference spellings, in one alternation:
 *   `#12` · `owner/repo#12` · `https://github.com/owner/repo/issues/12`
 */
const ISSUE_TARGET =
  '(?:#\\d+|[\\w.-]+\\/[\\w.-]+#\\d+|https?:\\/\\/github\\.com\\/[\\w.-]+\\/[\\w.-]+\\/issues\\/\\d+)';

const CLOSING_PATTERN = new RegExp(
  `\\b(?:${CLOSING_KEYWORDS.join('|')})\\b\\s*:?\\s*${ISSUE_TARGET}`,
  'gi',
);

const REFS_PATTERN = new RegExp(`\\brefs?\\b\\s*:?\\s*${ISSUE_TARGET}`, 'gi');

/**
 * Strip what GitHub does not read as prose: fenced code blocks, the quoted body of a
 * template comment, and inline code spans. A `Closes #1` inside a ```` ``` ```` example is
 * not a reference, and accepting one would make the check satisfiable by pasting the
 * instructions — which is precisely how a body gets written, because `create-pr.md` and
 * `work-tracking.md` both render the accepted forms in backticks.
 *
 * ORDER IS LOAD-BEARING: fences are stripped first, since they are backtick runs too and
 * the inline pass would otherwise chew a fence's delimiters.
 *
 * An UNTERMINATED inline span is left alone, unlike an unterminated fence. GitHub renders
 * a lone backtick as literal text, so the reference beside it really is prose; an
 * unterminated fence swallows everything after it, so it is stripped to the end.
 *
 * @param {string} body
 * @returns {string}
 */
export function stripNonProse(body) {
  return String(body ?? '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/(`+)[\s\S]*?\1/g, ' ');
}

/**
 * Decide whether a pull request satisfies the reference requirement.
 *
 * A reference in the body outranks either label, and `bot` outranks `no-issue`: a machine
 * cannot have made the judgement `no-issue` records, so when both are present the machine
 * authorship is the true reason the pull request is exempt.
 *
 * @param {{ body?: string, labels?: string[] }} pull
 * @returns {{ ok: boolean, kind: 'closes'|'refs'|'bot'|'no-issue'|'none', matches: string[] }}
 */
export function classify({ body, labels } = {}) {
  const applied = (Array.isArray(labels) ? labels : []).map((label) =>
    String(label ?? '')
      .trim()
      .toLowerCase(),
  );
  const prose = stripNonProse(body);

  const closes = prose.match(CLOSING_PATTERN) ?? [];
  if (closes.length > 0) return { ok: true, kind: 'closes', matches: closes };

  const refs = prose.match(REFS_PATTERN) ?? [];
  if (refs.length > 0) return { ok: true, kind: 'refs', matches: refs };

  if (applied.includes(BOT_LABEL)) return { ok: true, kind: 'bot', matches: [] };

  if (applied.includes(NO_ISSUE_LABEL)) return { ok: true, kind: 'no-issue', matches: [] };

  return { ok: false, kind: 'none', matches: [] };
}

/**
 * What the check prints. A refusal has to teach, or it gets routed around: it names all
 * three accepted forms and says outright that `no-issue` is not the answer for a change
 * that has an issue.
 *
 * @param {{ verdict: ReturnType<typeof classify>, baseRef: string, defaultBranch: string }} options
 * @returns {string[]}
 */
export function report({ verdict, baseRef, defaultBranch }) {
  if (!verdict.ok) {
    return [
      'This pull request names no issue.',
      '',
      'Add one of the following to the pull request body:',
      '',
      '  Closes #N                     the issue is in this repository',
      '  Closes owner/repo#N           the issue is in another repository',
      '  Refs owner/repo#N             the issue must stay OPEN after this merge',
      '                                — say why in the body',
      '',
      `Or label the pull request \`${NO_ISSUE_LABEL}\` if the change genuinely has no tracked`,
      'issue. Never use that label to route around an issue that exists.',
      '',
      `The \`${BOT_LABEL}\` label also exempts, and it belongs to machine-authored pull`,
      'requests only — Renovate, Dependabot, release-please, which apply it themselves at',
      'creation. Apply it by hand only to backfill a machine-authored pull request opened',
      'before its bot was configured to. On a pull request you wrote yourself, it is not',
      'the label you want: name the issue instead.',
      '',
      'Forms and constraints: portfolio/rules/work-tracking.md §6.',
    ];
  }

  if (verdict.kind === 'bot') {
    return [
      `Exempt: the pull request carries the \`${BOT_LABEL}\` label — machine-authored, so`,
      'there is no tracked issue for it to name.',
    ];
  }

  if (verdict.kind === 'no-issue') {
    return [`Exempt: the pull request carries the \`${NO_ISSUE_LABEL}\` label.`];
  }

  const lines = [`Found ${verdict.kind === 'closes' ? 'a closing' : 'an'} issue reference:`];
  for (const match of verdict.matches) lines.push(`  ${match.trim()}`);

  if (verdict.kind === 'refs') {
    lines.push('');
    lines.push('`Refs` links without closing. If this merge resolves the issue, use `Closes`.');
  }

  if (verdict.kind === 'closes' && baseRef !== defaultBranch) {
    lines.push('');
    lines.push(
      `WARNING: this pull request targets \`${baseRef}\`, not the default branch ` +
        `\`${defaultBranch}\`. GitHub ignores closing keywords entirely on such a pull ` +
        'request — no link, no close, no warning. The issue will stay open.',
    );
  }

  return lines;
}

/**
 * The label names out of `PR_LABELS`, whichever of the two shapes it carries.
 *
 * `toJSON(…labels.*.name)` yields plain strings and the whole `labels` array yields
 * objects; both spellings appear in real workflows, and unparseable JSON means the check
 * cannot see the exemption — which must refuse, never pass.
 *
 * @param {string|undefined} raw
 * @returns {string[]}
 */
function parseLabels(raw) {
  try {
    const parsed = JSON.parse(raw ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.map((label) => (typeof label === 'string' ? label : (label?.name ?? '')));
  } catch {
    return [];
  }
}

/**
 * Entry point. Reads the pull request from the environment so an attacker-controlled body
 * is never interpolated into a workflow expression or a shell command.
 *
 * @param {{ env?: object, log?: Function }} [overrides]
 * @returns {number}
 */
export function main({ env = process.env, log = console.log } = {}) {
  const verdict = classify({ body: env.PR_BODY ?? '', labels: parseLabels(env.PR_LABELS) });
  for (const line of report({
    verdict,
    baseRef: env.PR_BASE_REF ?? '',
    defaultBranch: env.DEFAULT_BRANCH ?? 'main',
  })) {
    log(line);
  }
  return verdict.ok ? 0 : EXIT_REFUSED;
}

/* istanbul ignore next -- entry-point guard: exercised by real runs, not by vitest */
if (process.argv[1] && process.argv[1].endsWith('pr-issue-reference.mjs')) {
  process.exitCode = main();
}
