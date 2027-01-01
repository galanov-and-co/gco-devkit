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
//                                     a plan's tracking issue cannot close before its
//                                     last phase, because the closure workflow moves it to
//                                     `Done` within a second and later phases read
//                                     their preconditions from that plan
//   `no-issue` label                  the change has no tracked issue at all, mirroring
//                                     dev-workflow.md's trivial-change escape. The label
//                                     was called `trivial` until the label set was
//                                     consolidated; the name now says what it does rather
//                                     than how big the change was
//   `bot` label                       the pull request was authored by a machine —
//                                     Renovate, Dependabot, release-please, gco-platform's
//                                     platform bot — none of which can name an issue,
//                                     because none of them is doing tracked work. Honoured
//                                     only on a head ref with a bot branch prefix; see THE
//                                     LABEL IS CORROBORATED BY THE HEAD REF below. Each bot
//                                     applies the label ITSELF at creation (Renovate's
//                                     `labels` in the shared preset, Dependabot's `labels:`,
//                                     release-please's `extra-label`, the platform bot's
//                                     `gh pr create --label bot`). "At creation" is not
//                                     "before the first run": release-please opens the pull
//                                     request and labels it a moment later, and the
//                                     `opened` run can start in between (gco-devkit#958). A
//                                     labelling workflow reacting to `opened` would race
//                                     the same way. See READ THE PULL REQUEST AS IT IS NOW
//                                     below for why that race no longer decides the verdict
//
// READ THE PULL REQUEST AS IT IS NOW, NOT AS THE EVENT FROZE IT. A run's event payload is
// a snapshot taken when the event fired, and re-running the run replays that snapshot.
// On release pull request gco-devkit#952 two of three runs carried payloads from before
// `bot` landed; they failed, every re-run failed identically, and because GitHub judges a
// required check per check suite the pull request stayed BLOCKED with its newest run
// green. So the payload supplies only the pull request NUMBER, and the body, labels and
// base come from `GET /repos/{owner}/{repo}/pulls/{number}` at run time, with the job's
// `GITHUB_TOKEN` (`pull-requests: read`). Any run or re-run of any suite now judges the
// pull request as it stands, so applying the label or adding the issue line and
// re-running the red suite turns it green.
//
// FAIL CLOSED. If that read fails — no token, an HTTP error, a network error, a response
// that is not a pull request — the check refuses with EXIT_UNREADABLE and says it could
// not read the pull request. It never falls back to the payload: the payload is the very
// view this read exists to replace, and a fallback would quietly reinstate it.
//
// WHY `bot` IS A SECOND LABEL AND NOT A SECOND USE OF `no-issue`. The two say different
// things and the difference is worth keeping legible: `no-issue` is a human's judgement
// that a change needed no issue, `bot` is a statement about who wrote the pull request.
// Collapsing them would make "how much human-authored work is escaping the tracker?"
// unanswerable — every dependency bump would be indistinguishable from a typo fix. It is
// also why the verdict and the refusal message tell them apart rather than reporting one
// generic "exempt".
//
// AN AUTHOR-TYPE RULE WOULD NOT TELL THE BOTS APART. Renovate and release-please open theirs
// with the organisation's GitHub App token (`galanov-and-co-bot`, `type: Bot`) because runs
// started by the built-in token never report a check (a private repository gets none, a
// public one gets runs held for approval), and a release pull request that cannot report a
// required check can never merge. Any workflow that mints that token opens pull requests as
// the same author, so the author names the credential, not the job that used it. A rule
// keyed on the author would exempt every pull request the App opens.
//
// THE LABEL IS CORROBORATED BY THE HEAD REF (gco-devkit#277). A label is applied by anyone
// with write access, so on its own `bot` lets an author — an autonomous agent included —
// exempt their own pull request. Every bot here pushes to a fixed, machine-owned branch
// prefix ({@link BOT_BRANCH_PREFIXES}), and no hand-pushed branch wears one by accident, so
// `bot` exempts only a pull request whose head ref starts with one. On any other head ref —
// or one the API did not report — the label is ignored and the `no-issue` and reference
// rules decide. This raises the bar from applying a label to deliberately naming a branch
// like a bot's, which stays a review finding. A new bot's prefix must be added here; until
// it is, that bot's first pull request is refused with the remedy printed.
//
// WHAT THE CHECK CAN AND CANNOT ASSERT. It asserts the FORM of a reference and nothing
// else. It reads the pull request from GitHub but never looks the issue up, so it does
// not know whether the issue exists, is open, is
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
// UNTRUSTED INPUT. The pull request body is attacker-controlled on a fork PR. It arrives
// as data in an API response, never interpolated into a shell command or a workflow
// expression.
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
// DEPENDENCY-FREE ON PURPOSE — `node:` builtins and the global `fetch` only, so the action
// needs no install step and the required check cannot be taken down by a registry outage.

import process from 'node:process';

import { writeOutputs } from '../step-output.mjs';

/** The check refused: no issue reference and no exempting label. */
export const EXIT_REFUSED = 1;

/**
 * The check could not read the pull request from the API, so it judged nothing. Distinct
 * from {@link EXIT_REFUSED} so the log and the exit code both say the pull request was
 * never looked at — a re-run, not an edit, is the remedy.
 */
export const EXIT_UNREADABLE = 2;

/** How long the API read — request and body — may take before the check fails closed. */
export const READ_TIMEOUT_MS = 30_000;

/**
 * Make a value safe inside a workflow command. The runner ends a command at the first
 * newline and decodes `%25`, `%0D`, `%0A`, so an unescaped multi-line value — GitHub's
 * pretty-printed error bodies are one — is cut off at its first line.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCommandData(value) {
  return String(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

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
 * opened before that configuration existed. This check does not read who applied the label;
 * it honours the label only on a head ref starting with one of {@link BOT_BRANCH_PREFIXES},
 * so `bot` on a hand-pushed branch exempts nothing. `portfolio/rules/work-tracking.md` §6 is
 * the authority on the label.
 *
 * Distinct from {@link NO_ISSUE_LABEL} on purpose: the two record different facts and must
 * stay countable apart.
 */
export const BOT_LABEL = 'bot';

/**
 * The head-ref prefixes the portfolio's bots push to: Renovate's default `branchPrefix`
 * (no preset overrides it), Dependabot's `dependabot/<ecosystem>/…`, release-please's
 * `release-please--branches--<base>…`, and the platform bot's `render/<source>` (gco-platform's
 * render pull request, `render/gco-infra`). The first three were measured 2026-10-25 against
 * every `bot`-labelled pull request in the organisation's repositories: each head ref starts
 * with one of them. `render/` was added ahead of the platform bot's first pull request, so it
 * was not measured. `stale-overrides/remove` is the branch `gco-check-overrides.yml` opens its
 * pull request from (gco-devkit#1468), also added ahead of its first pull request, as was
 * `release-age-exceptions/remove`, the branch of the release-age clean-up (gco-portfolio's
 * `release-age-exceptions.yml`).
 */
export const BOT_BRANCH_PREFIXES = Object.freeze([
  'renovate/',
  'dependabot/',
  'release-please--',
  'render/',
  'stale-overrides/',
  'release-age-exceptions/',
]);

/**
 * Whether a head ref is one a bot pushes. A missing ref is not one: the exemption fails closed.
 *
 * @param {unknown} headRef
 * @returns {boolean}
 */
export function isBotBranch(headRef) {
  const ref = typeof headRef === 'string' ? headRef : '';
  return BOT_BRANCH_PREFIXES.some((prefix) => ref.startsWith(prefix));
}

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
 * `bot` counts only when `headRef` is a bot branch ({@link isBotBranch}). Otherwise the
 * label is ignored, and a refusal carries `botLabelOffBotBranch: true` so the report can say
 * why the label did not exempt — plus `headRefUnread: true` when there was no head ref to
 * test, so the report does not claim a branch it never saw.
 *
 * @param {{ body?: string, labels?: string[], headRef?: string }} pull
 * @returns {{ ok: boolean, kind: 'closes'|'refs'|'bot'|'no-issue'|'none', matches: string[],
 *   botLabelOffBotBranch?: true, headRefUnread?: true }}
 */
export function classify({ body, labels, headRef } = {}) {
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

  const botLabel = applied.includes(BOT_LABEL);
  if (botLabel && isBotBranch(headRef)) return { ok: true, kind: 'bot', matches: [] };

  if (applied.includes(NO_ISSUE_LABEL)) return { ok: true, kind: 'no-issue', matches: [] };

  if (botLabel) {
    const refused = { ok: false, kind: 'none', matches: [], botLabelOffBotBranch: true };
    if (typeof headRef !== 'string' || headRef === '') refused.headRefUnread = true;
    return refused;
  }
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
    const prefixes = BOT_BRANCH_PREFIXES.map((prefix) => `\`${prefix}\``).join(', ');
    const why = verdict.headRefUnread
      ? "the pull request's head ref could not be read."
      : 'it sits on a branch no bot pushes.';
    const offBranch = verdict.botLabelOffBotBranch
      ? [
          `The \`${BOT_LABEL}\` label is ignored here: ${why}`,
          `It exempts only a head ref starting with ${prefixes}.`,
          '',
        ]
      : [];
    return [
      'This pull request names no issue.',
      '',
      ...offBranch,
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
      `The \`${BOT_LABEL}\` label also exempts, but only when the head ref starts with`,
      `${prefixes} — the branches Renovate, Dependabot, release-please and the platform`,
      'bot push to.',
      'It belongs to machine-authored pull requests only; those bots apply it themselves',
      'at creation. Apply it by hand only to backfill a machine-authored pull request',
      'opened before its bot was configured to. On a pull request you wrote yourself, it',
      'is not the label you want: name the issue instead.',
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
 * Read the pull request as it is now. Returns the fields {@link classify} and
 * {@link report} need, or `{ error }` naming why the read failed — never a partial result.
 *
 * One timeout covers the request AND the body: the signal passed to `fetch` also aborts
 * the response stream. Whichever of the two it interrupts, the error says it timed out,
 * never that the body was malformed.
 *
 * @param {{ env: object, fetch: Function, timeoutMs?: number }} options
 * @returns {Promise<{ body: string, labels: string[], headRef: string, baseRef: string,
 *   defaultBranch: string } | { error: string }>}
 */
export async function readPullRequest({ env, fetch, timeoutMs = READ_TIMEOUT_MS }) {
  const number = String(env.PR_NUMBER ?? '').trim();
  const repository = String(env.GITHUB_REPOSITORY ?? '').trim();
  const token = String(env.GITHUB_TOKEN ?? '').trim();
  if (!/^\d+$/.test(number)) return { error: 'PR_NUMBER is missing or not a number' };
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    return { error: 'GITHUB_REPOSITORY is missing or not owner/repo' };
  }
  if (!token) return { error: 'GITHUB_TOKEN is missing' };

  const api = String(env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const url = `${api}/repos/${repository}/pulls/${number}`;

  const signal = AbortSignal.timeout(timeoutMs);
  const timedOut = () => ({ error: `GET ${url} timed out after ${timeoutMs} ms` });

  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      // A hung read would hold the required check until the job's own timeout; fail
      // closed well inside it instead.
      signal,
    });
  } catch (error) {
    if (signal.aborted) return timedOut();
    return { error: `GET ${url} threw: ${error?.message ?? String(error)}` };
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    if (signal.aborted) return timedOut();
    // GitHub pretty-prints its error bodies; one line reads better in a log and an
    // annotation alike.
    const detail = text.replace(/\s+/g, ' ').trim().slice(0, 300);
    return { error: `GET ${url} answered HTTP ${response.status}${detail ? `: ${detail}` : ''}` };
  }

  let pull;
  try {
    pull = await response.json();
  } catch {
    if (signal.aborted) return timedOut();
    return { error: `GET ${url} answered HTTP ${response.status} with a body that is not JSON` };
  }
  if (!pull || typeof pull !== 'object' || !Array.isArray(pull.labels)) {
    return { error: `GET ${url} answered with no \`labels\` array — not a pull request` };
  }

  return {
    body: typeof pull.body === 'string' ? pull.body : '',
    labels: pull.labels.map((label) => (typeof label === 'string' ? label : (label?.name ?? ''))),
    headRef: typeof pull.head?.ref === 'string' ? pull.head.ref : '',
    baseRef: String(pull.base?.ref ?? ''),
    defaultBranch: String(pull.base?.repo?.default_branch ?? env.DEFAULT_BRANCH ?? 'main'),
  };
}

/**
 * Entry point. The event payload contributes only `PR_NUMBER`; everything judged is read
 * from the API by {@link readPullRequest}, so a run or re-run judges the pull request as
 * it is now (gco-devkit#958).
 *
 * @param {{ env?: object, log?: Function, fetch?: Function, timeoutMs?: number }} [overrides]
 * @returns {Promise<number>}
 */
export async function main({
  env = process.env,
  log = console.log,
  fetch = globalThis.fetch,
  timeoutMs = READ_TIMEOUT_MS,
} = {}) {
  const pull = await readPullRequest({ env, fetch, timeoutMs });
  if ('error' in pull) {
    const what = `could not read pull request #${env.PR_NUMBER ?? '?'} from the GitHub API`;
    log(`::error title=Issue Reference::${escapeCommandData(`${what}: ${pull.error}`)}`);
    log('');
    // NOT "grant `pull-requests: read`": a caller lacking it never starts this job, so
    // that cannot be the cause of anything printed here.
    log(`${what[0].toUpperCase()}${what.slice(1)}, so nothing was judged. The check does`);
    log('not fall back to the event payload — that snapshot is what goes stale');
    log('(gco-devkit#958). Re-run the check: a timeout, network error, 5xx or rate-limit');
    log('403 is transient. A 401, 403 or 404 that persists means this job token cannot');
    log('see the pull request: the run is not the pull request event of this repository,');
    log('or an organisation or repository policy restricts GITHUB_TOKEN.');
    return EXIT_UNREADABLE;
  }

  const verdict = classify({ body: pull.body, labels: pull.labels, headRef: pull.headRef });
  for (const line of report({
    verdict,
    baseRef: pull.baseRef,
    defaultBranch: pull.defaultBranch,
  })) {
    log(line);
  }
  return verdict.ok ? 0 : EXIT_REFUSED;
}

/* istanbul ignore next -- entry-point guard: exercised by real runs, not by vitest */
if (process.argv[1] && process.argv[1].endsWith('pr-issue-reference.mjs')) {
  process.exitCode = await main();
  if (process.exitCode === 0) writeOutputs({ checked: true });
}
