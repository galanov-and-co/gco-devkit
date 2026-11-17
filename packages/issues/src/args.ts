// Pure helpers: the command line, issue references, citations, dedupe, the capture body.

export type FlagValue = string | boolean;
export type Flags = Record<string, FlagValue>;

export interface ParsedArgs {
  verb: string;
  flags: Flags;
  unknown: string[];
}

/**
 * Parse the command line: a leading verb, then `--key value`, `--key=value` and boolean
 * `--key` flags.
 *
 * Anything positional after the verb lands in `unknown` rather than being ignored: a
 * mistyped invocation must be refused, not silently run with a default.
 */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const rest = [...argv];
  const first = rest[0];
  const verb = first !== undefined && !first.startsWith('--') ? (rest.shift() ?? '') : '';
  const flags: Flags = {};
  const unknown: string[] = [];

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index] ?? '';
    if (!token.startsWith('--')) {
      unknown.push(token);
      continue;
    }
    const body = token.slice(2);
    const equals = body.indexOf('=');
    if (equals !== -1) {
      flags[body.slice(0, equals)] = body.slice(equals + 1);
      continue;
    }
    const next = rest[index + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[body] = true;
      continue;
    }
    flags[body] = next;
    index += 1;
  }

  return { verb, flags, unknown };
}

export interface IssueRef {
  ok: true;
  owner: string;
  repo: string;
  number: number;
  url: string;
  /** `repo#N` — the short form every message prints. */
  label: string;
}

const ISSUE_URL_PATTERN = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)/;
const ISSUE_REF_PATTERN = /^(?:([\w.-]+)\/)?([\w.-]+)#(\d+)$/;

/** Resolve an issue reference — `owner/repo#N`, `repo#N`, or an issue URL. */
export function parseIssueRef({
  ref,
  owner,
}: {
  ref: unknown;
  owner: string;
}): IssueRef | { ok: false } {
  if (typeof ref !== 'string' || ref.length === 0) return { ok: false };
  const matched = ISSUE_URL_PATTERN.exec(ref) ?? ISSUE_REF_PATTERN.exec(ref);
  if (matched === null) return { ok: false };
  const [, matchedOwner, repo = '', number = ''] = matched;
  const resolvedOwner = matchedOwner ?? owner;
  return {
    ok: true,
    owner: resolvedOwner,
    repo,
    number: Number(number),
    url: `https://github.com/${resolvedOwner}/${repo}/issues/${number}`,
    label: `${repo}#${number}`,
  };
}

/** Every citation shape a rationale may carry: `#N`, `repo#N`, `owner/repo#N`, a URL. */
const CITATION_PATTERNS = [
  /https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)/g,
  /(?:(?:([\w.-]+)\/)?([\w.-]+))?#(\d+)/g,
];

/**
 * Does a grooming rationale cite an already-prioritised issue OTHER THAN THIS ONE?
 *
 * This is the mechanically checkable half of "ranked against the queue": a rationale that
 * names no peer and no anchor was not a comparison.
 *
 * NEITHER IS A RATIONALE THAT NAMES ONLY THE ITEM BEING GROOMED — the requirement satisfied
 * by a mirror, and the likeliest accident, since a groomer writing about one issue reaches
 * for its number first. Every citation is resolved to `owner/repo#N` before it counts, a
 * bare `#N` against the subject's own repository exactly as a reader would resolve it, and
 * the subject's own reference is struck out. Cited alongside a peer, the rationale still
 * passes: the objection is to the comparison being empty, not to the item appearing in its
 * own prose.
 *
 * `subject` is optional. Without it there is nothing to strike out and the check degrades
 * to the plain citation test.
 */
export function citesIssue({
  rationale,
  subject,
}: {
  rationale: string | null | undefined;
  subject?: { owner: string; repo: string; number: number };
}): boolean {
  const text = String(rationale ?? '');
  const self =
    subject === undefined ? null : `${subject.owner}/${subject.repo}#${subject.number}`.toLowerCase();

  for (const pattern of CITATION_PATTERNS) {
    for (const [, owner, repo, number] of text.matchAll(pattern)) {
      const citedOwner = owner ?? subject?.owner ?? '';
      const citedRepo = repo ?? subject?.repo ?? '';
      if (self === null) return true;
      if (`${citedOwner}/${citedRepo}#${number}`.toLowerCase() !== self) return true;
    }
  }
  return false;
}

/**
 * Is a boolean flag on?
 *
 * `parseArgs` only produces `true` for a BARE `--flag`; `--flag=true` and `--flag true` both
 * arrive as the string. A strict `=== true` therefore reads `--force=true` as "not forced"
 * and re-refuses the capture whose refusal text just said to re-run with `--force`.
 * Anything unrecognised stays off, so a typo still fails in the safe direction.
 */
export function flagEnabled(value: unknown): boolean {
  if (value === true) return true;
  return typeof value === 'string' && ['true', '1', 'yes'].includes(value.trim().toLowerCase());
}

/** Significant lower-cased word tokens of a title. */
export function normalizeTitle(title: string | null | undefined): string[] {
  return String(title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 2);
}

/** Fraction of shared title tokens above which capture treats a hit as a duplicate. */
const DEDUPE_THRESHOLD = 0.8;

export interface DedupeCandidate {
  number: number;
  title: string;
  url: string;
}

/** Candidates whose titles overlap the proposed one enough to be the same finding. */
export function dedupeMatches<T extends DedupeCandidate>({
  title,
  candidates,
}: {
  title: string;
  candidates: readonly T[];
}): T[] {
  const wanted = new Set(normalizeTitle(title));
  if (wanted.size === 0) return [];
  return candidates.filter((candidate) => {
    const other = new Set(normalizeTitle(candidate.title));
    if (other.size === 0) return false;
    let shared = 0;
    for (const token of wanted) if (other.has(token)) shared += 1;
    return shared / Math.max(wanted.size, other.size) >= DEDUPE_THRESHOLD;
  });
}

/**
 * The captured issue's body: what the capturing agent wrote, plus provenance and the
 * standing reminder that Priority and Effort are grooming's to set, not capture's.
 *
 * `incidentPriority` is the red-main sweep's one exception (D16): the band was set at
 * capture, so the reminder must not claim Priority is empty.
 */
export function renderCaptureBody({
  body,
  source,
  capturedAt,
  incidentPriority,
}: {
  body: unknown;
  source: string;
  capturedAt: string;
  incidentPriority?: string;
}): string {
  const text = typeof body === 'string' ? body.trim() : '';
  const reminder =
    incidentPriority === undefined
      ? [
          'Priority and Effort are deliberately empty: they are set during grooming, ranked',
          'against the queue rather than from inside this one item.',
        ]
      : [
          `Priority was set to ${incidentPriority} at capture because this is an incident (\`--incident\`).`,
          'Effort is deliberately empty, and the item is still ungroomed: grooming ranks it',
          'against the queue and records the rationale.',
        ];
  return [
    text.length > 0 ? text : '_No description was supplied at capture._',
    '',
    '---',
    `Captured by \`${source}\` on ${capturedAt}.`,
    ...reminder,
    '',
  ].join('\n');
}
