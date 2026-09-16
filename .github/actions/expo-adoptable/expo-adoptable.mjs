#!/usr/bin/env node
//
// THE ADOPTABLE-SDK NOTIFIER. Under the gated dependency model a mobile app
// deliberately sits behind `latest`, so something has to say *"a newer Expo SDK is
// now adoptable"*. Nothing did: `EXPO_OFFLINE=1` expo-doctor grades the pin against
// its own bundled manifest and can never report the pin as stale, and the shared
// Renovate preset DISABLES the frozen Expo catalog in every consuming repository, so
// Renovate is structurally silent on exactly the entries whose staleness matters.
// That gap is `galanov-and-co/gco-devkit#207`, and this file discharges it.
//
// WHAT IT IS NOT. It composes nothing — no branch, no install, no lockfile, no pull
// request. Renovate cannot author an Expo bump either, and for a structural reason:
// Expo's compatibility mapping lives in `bundledNativeModules.json` INSIDE the pinned
// `expo` tarball, and no Renovate datasource reads it, so "bump every entry to its own
// latest" produces a combination Expo never blessed. The bump itself stays with
// `portfolio/how-to/mobile/sdk-upgrade.md`, which produces an ordinary human-reviewed
// pull request. This job only says *when*.
//
// ONE STICKY ISSUE, WHOLLY MACHINE-RENDERED. `portfolio/rules/work-tracking.md` §1
// carves out "machine-maintained status notices": an issue whose ENTIRE body is
// recomputed from external state on every run, carrying no human-authored content,
// never assigned, prioritised or groomed, and stating in its body how to capture the
// work it points at. It is not a tracked item, it is not added to the project, and
// closing it is a snooze that this job honours. The "entire body recomputed" clause is
// load-bearing: the moment a human writes into it the next run overwrites it, so
// nothing can accumulate there.
//
// IDENTITY IS THE MARKER, AND NOTHING ELSE. The match is made by parsing the HTML
// marker out of each candidate's body and comparing its `workspace-file` and
// `catalog-name` against this run's own inputs. A label-only lookup was a defect with
// three consequences: a human applying the producer label to a real issue would make this
// job exit 2 forever; if that mislabelled issue were the only match, the next run would
// PATCH a tracked item's title and body out of existence; and it contradicts the
// multi-app design, whose subject dimension is (workspace-file, catalog-name). A
// candidate with NO matching marker is IGNORED — not adopted, and not fatal. Only a
// duplicate MARKER match exits 2.
//
// THE PRODUCER LABEL IS GONE, AND WAS NOT RENAMED. `expo-sdk` existed only to narrow the
// candidate list, and narrowing on it was never load-bearing: the marker already decided
// every match, so the label's whole contribution was a smaller list plus a precondition —
// the label had to pre-exist in the repository, or the job exited 2 before doing anything.
// The label-consolidation phase retired it, and renaming it would have re-created a
// prerequisite the design does not need. What went with it: the `PRODUCER_LABEL` constant,
// the pre-write probe that asserted the label existed, the `labels:` qualifier on the
// candidate listing, and the `labels` array on the POST that creates the notice. The cost
// is that the candidate list is now the repository's WHOLE issue list, paged — see
// `listCandidates`.
//
// THE NOTICE THEREFORE CARRIES NO LABEL. That is deliberate and not an oversight: GitHub
// CREATES a missing label as a side effect of issue creation, so a `labels:` array on the
// POST is a label-minting instrument, and silently minting labels is how a vocabulary
// rots. `portfolio/rules/work-tracking.md` §1 is what identifies the notice as a
// machine-maintained status notice; the marker is what identifies it to this job.
//
// EXIT CODES. 1 = ran, something upstream is wrong. 2 = DID NOT RUN. The only quiet
// path is "nothing to do, and no issue exists"; everything else is loud. In full:
//
//   condition                                                              exit
//   ---------------------------------------------------------------------------
//   workspace file missing / unreadable / empty                               2  (prints the resolved absolute path)
//   no `catalogs:` / no catalog by that name / no `expo` / two `expo` keys     2
//   `expo` is not an exact x.y.z                                              2  (quotes the value, cites security.md §5)
//   registry 200 unparseable, or missing `versions` / `time`                  2
//   registry 404                                                              2
//   the pin is absent from the registry                                       2
//   the issue list does not end within the page cap                           2  (an incomplete scan opens a second notice)
//   more than one issue carries a MATCHING marker                             2  (lists both numbers)
//   registry 5xx / DNS / TCP, after 3 attempts (2 s, 8 s, 30 s)               1
//   registry 429                                                              1  (logs `Retry-After`)
//   GitHub 403 or rate-limited                                                1  (budget below, against 1000/hr)
//   GitHub 5xx on a write, after one retry                                    1  (the next daily run is idempotent)
//   H2: no COMPLETED scheduled run in 72 h                                    1  (full job FIRST, then 1)
//
// THE GITHUB CALL BUDGET, counted off the code rather than remembered. With N pages of
// candidates, the worst case is **N + 5** requests against the 1 000/hr REST limit:
//
//   N   `listCandidates` — one GET per page, until a short page ends the scan
//   +4  the most expensive write plan: CLOSE and REOPEN each make TWO writes (a comment
//       and a PATCH), and `applyPlan`'s `write` retries ONCE on any 5xx — so 2 × 2
//   +1  `checkLivenessOverApi`'s workflow-runs GET, which runs on every path
//
// CREATE and UPDATE are one write each, so they cost N + 3 at worst; `dry-run: true` and a
// NOOP plan skip the writes entirely and cost N + 1. The registry read is npm, not GitHub,
// and draws on none of this.
//
// DEPENDENCY-FREE ON PURPOSE — `node:` builtins plus global `fetch`, so the action
// needs no install step, no lockfile and no registry token.
//
// EVERY PURE FUNCTION IS EXPORTED AND TESTED OFFLINE against a committed trimmed
// packument fixture. `main()` is deliberately thin: it wires the pure functions to the
// two networks (npm, GitHub) and to the clock, and holds no selection logic of its own.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

/** Ran, and something upstream is wrong. */
export const EXIT_UPSTREAM = 1;

/** Did NOT run — a precondition failed and no verdict was reached. */
export const EXIT_DID_NOT_RUN = 2;

/**
 * The adoption threshold, in days.
 *
 * `portfolio/rules/mobile/tech-stack.md` is the rule; this constant is its ONLY other
 * copy in the portfolio, and that is deliberate. There is no `min-age-days` input: a
 * weakenable threshold input is a foot-gun, and a caller who could lower it to 0 would
 * turn the notifier into exactly the "bump to latest" instrument the gated model
 * exists to refuse.
 *
 * It is strictly greater than `security.md` §5's 7-day security floor. The extra day
 * is an operational margin, not a security one — the reasoning lives in
 * `portfolio/overview/mobile/dependency-maturity.md`, never here.
 */
export const ADOPTION_MIN_AGE_DAYS = 8;

const DAY_MS = 86_400_000;

/** The one registry request per run. NOT configurable — see the header. */
export const REGISTRY_URL = 'https://registry.npmjs.org/expo';

/**
 * The candidate scan, now that no label narrows it.
 *
 * The scan reads the repository's WHOLE issue list — and `/issues` returns pull requests
 * too, so that is its issue-and-pull-request history, 100 to a page. It must be COMPLETE,
 * for two reasons that pull the same way: a notice the scan did not see is a notice this
 * job opens a SECOND time on top of the first, and a duplicate marker can only be detected
 * by looking at every candidate. So the cap is a REFUSAL, not a truncation — a repository
 * past 2 000 issues and pull requests needs a different lookup, not a silent second notice.
 */
const CANDIDATE_PAGE_SIZE = 100;
const CANDIDATE_MAX_PAGES = 20;

/** H2's staleness bound: three cron periods of a daily schedule. */
export const LIVENESS_MAX_AGE_MS = 3 * DAY_MS;

/**
 * The identity marker's opening token. Everything after it, to `-->`, is JSON.
 *
 * The `:marker` segment is not decoration. The provenance delimiters below share the
 * `gco-expo-adoptable` namespace, and a prefix of `<!-- gco-expo-adoptable:` alone
 * matches the provenance opener FIRST — `parseMarker` would then try to JSON-parse the
 * word `provenance`, return null, and the job would treat its own issue as a stranger's
 * and open a second one on every run.
 */
const MARKER_PREFIX = '<!-- gco-expo-adoptable:marker';

/**
 * The provenance region's delimiters.
 *
 * WHY THE BODY HAS A REGION `reconcile` IGNORES. The body carries per-run provenance
 * (when the verdict was last written, the run that wrote it, the registry's own
 * `modified`). Compared byte-for-byte, a body carrying a per-run timestamp DIFFERS on
 * every run, so the "open, adoptable, body identical" row of the lifecycle table —
 * the steady state, whose whole point is ZERO GitHub writes — would be unreachable and
 * the job would PATCH the same issue daily forever.
 *
 * So the volatile region is delimited and `reconcile` strips it before comparing. The
 * consequence is stated IN the rendered body rather than hidden here: the timestamp
 * records the last time the VERDICT CHANGED, not the last run. That is not a defect of
 * the display, it is the design — the sticky issue is explicitly NOT the heartbeat
 * (four different states share the "absent or closed" signal). Liveness is H1 (a
 * `gco-doctor` conformance rule, offline) and H2 (below).
 */
const PROVENANCE_OPEN = '<!-- gco-expo-adoptable:provenance -->';
const PROVENANCE_CLOSE = '<!-- /gco-expo-adoptable:provenance -->';

/** A stable `x.y.z`. Stricter than "non-prerelease": it also rejects build metadata. */
const STABLE_VERSION = /^\d+\.\d+\.\d+$/;

/**
 * A precondition or upstream failure carrying the exit code it implies, so `main()`
 * never has to re-derive one from a message.
 */
export class NotifierError extends Error {
  /**
   * @param {number} exitCode
   * @param {string} message
   */
  constructor(exitCode, message) {
    super(message);
    this.name = 'NotifierError';
    this.exitCode = exitCode;
  }
}

/** Did not run. */
function didNotRun(message) {
  return new NotifierError(EXIT_DID_NOT_RUN, message);
}

/** Ran; something upstream is wrong. */
function upstream(message) {
  return new NotifierError(EXIT_UPSTREAM, message);
}

// ---------------------------------------------------------------------------
// Reading the pin
// ---------------------------------------------------------------------------

/**
 * Split a `key: value` line, tolerating a quoted key.
 *
 * @param {string} line
 * @returns {{ key: string, value: string } | null}
 */
function splitEntry(line) {
  const match = /^(?:'([^']*)'|"([^"]*)"|([^:'"#][^:]*?))\s*:(.*)$/.exec(line.trim());
  if (!match) return null;
  const key = match[1] ?? match[2] ?? match[3] ?? '';
  return { key: key.trim(), value: (match[4] ?? '').trim() };
}

/** Indentation width of a line, in spaces. Tabs are not YAML indentation. */
function indentOf(line) {
  return /^ */.exec(line)?.[0].length ?? 0;
}

/** Blank, or a comment line — invisible to the block structure. */
function isSkippable(line) {
  const trimmed = line.trim();
  return trimmed === '' || trimmed.startsWith('#');
}

/**
 * Strip a trailing `# comment` from a scalar and unquote it.
 *
 * ORDER IS LOAD-BEARING. A quoted scalar is read to its closing quote FIRST, and
 * whatever follows is discarded — otherwise `'57.0.9' # 57.0.10 is not mature yet`
 * either keeps the comment in the value or, worse, has a `#` inside a quoted value cut
 * the value in half. An unquoted scalar's comment starts at ` #`, never at a bare `#`,
 * which is a legal character mid-scalar.
 *
 * @param {string} raw
 * @returns {string}
 */
export function unquoteScalar(raw) {
  const value = raw.trim();
  const quote = value[0];
  if (quote === "'" || quote === '"') {
    const close = value.indexOf(quote, 1);
    if (close === -1) return value; // unterminated — let the shape check refuse it
    return value.slice(1, close);
  }
  const comment = value.search(/\s#/);
  return (comment === -1 ? value : value.slice(0, comment)).trim();
}

/**
 * Read the exact `expo` pin out of a named catalog in a pnpm workspace file.
 *
 * NOT `grep`, and the reason is measured: nightale's pin sits at line 207 and a
 * `grep -m1 expo` on that file hits `@expo-google-fonts/fraunces` at line 44. This
 * reader is BLOCK-SCOPED (it walks `catalogs:` → the named catalog → its direct
 * children), comment-skipping, and fail-closed in every direction.
 *
 * FLOW STYLE IS REFUSED, never parsed. `catalogs: { expo: { expo: '57.0.12' } }` is
 * legal YAML that this reader cannot walk, and half-parsing it would produce a
 * confident wrong answer. A refusal is a `did not run`; a wrong pin is a wrong verdict.
 *
 * A RANGE IS REFUSED. `mobile/security.md` §5 requires the `expo` entry to be an exact
 * version and never a range, and this job's whole premise — "the catalog states which
 * SDK the tree is on" — is void if the value floats.
 *
 * @param {{ text: string, catalogName: string, file?: string }} options
 * @returns {{ version: string, line: number }}
 */
export function readCatalogPin({ text, catalogName, file = 'pnpm-workspace.yaml' }) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw didNotRun(`${file}: the workspace file is empty or unreadable`);
  }

  const lines = text.split('\n');

  // 1. `catalogs:` at column 0, block style, exactly once.
  const catalogsAt = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (isSkippable(line) || indentOf(line) !== 0) continue;
    const entry = splitEntry(line);
    if (entry?.key === 'catalogs') catalogsAt.push(i);
  }
  if (catalogsAt.length === 0) {
    throw didNotRun(`${file}: no top-level \`catalogs:\` key — there is no named catalog to read`);
  }
  if (catalogsAt.length > 1) {
    throw didNotRun(
      `${file}: ${catalogsAt.length} top-level \`catalogs:\` keys at lines ` +
        `${catalogsAt.map((i) => i + 1).join(', ')}; refusing to guess which one is live`,
    );
  }
  const start = catalogsAt[0];
  if (splitEntry(lines[start])?.value !== '') {
    throw didNotRun(
      `${file}:${start + 1}: \`catalogs:\` carries an inline (flow-style) value; this reader ` +
        'walks block style only and refuses rather than half-parse it',
    );
  }

  // 2. The named catalog, among `catalogs:`' direct children.
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (isSkippable(lines[i])) continue;
    if (indentOf(lines[i]) === 0) break;
    body.push(i);
  }
  const childIndent = body.length > 0 ? indentOf(lines[body[0]]) : -1;
  const catalogAt = body.filter(
    (i) => indentOf(lines[i]) === childIndent && splitEntry(lines[i])?.key === catalogName,
  );
  if (catalogAt.length === 0) {
    throw didNotRun(`${file}: \`catalogs:\` declares no catalog named \`${catalogName}\``);
  }
  if (catalogAt.length > 1) {
    throw didNotRun(
      `${file}: catalog \`${catalogName}\` is declared ${catalogAt.length} times, at lines ` +
        `${catalogAt.map((i) => i + 1).join(', ')}`,
    );
  }
  if (splitEntry(lines[catalogAt[0]])?.value !== '') {
    throw didNotRun(
      `${file}:${catalogAt[0] + 1}: catalog \`${catalogName}\` carries an inline (flow-style) ` +
        'value; this reader walks block style only and refuses rather than half-parse it',
    );
  }

  // 3. `expo`, among that catalog's DIRECT children.
  const entries = [];
  for (let i = catalogAt[0] + 1; i < lines.length; i += 1) {
    if (isSkippable(lines[i])) continue;
    if (indentOf(lines[i]) <= childIndent) break;
    entries.push(i);
  }
  const entryIndent = entries.length > 0 ? indentOf(lines[entries[0]]) : -1;
  const expoAt = entries.filter(
    (i) => indentOf(lines[i]) === entryIndent && splitEntry(lines[i])?.key === 'expo',
  );
  if (expoAt.length === 0) {
    throw didNotRun(`${file}: catalog \`${catalogName}\` declares no \`expo\` entry`);
  }
  if (expoAt.length > 1) {
    throw didNotRun(
      `${file}: catalog \`${catalogName}\` declares \`expo\` ${expoAt.length} times, at lines ` +
        `${expoAt.map((i) => i + 1).join(', ')}; refusing to guess which one pnpm honours`,
    );
  }

  const raw = splitEntry(lines[expoAt[0]])?.value ?? '';
  const version = unquoteScalar(raw);
  if (!STABLE_VERSION.test(version)) {
    throw didNotRun(
      `${file}:${expoAt[0] + 1}: \`expo\` is \`${raw}\`, which is not an exact x.y.z version. ` +
        '`portfolio/rules/mobile/security.md` §5 requires an exact pin and never a range: the ' +
        'natives below it are DERIVED from this version, and a range lets the parent float ' +
        'off the manifest its children were pinned against.',
    );
  }
  return { version, line: expoAt[0] + 1 };
}

// ---------------------------------------------------------------------------
// The selector
// ---------------------------------------------------------------------------

/**
 * Numeric-per-component semver comparison for stable `x.y.z` only.
 *
 * NEVER STRING COMPARISON: lexically `57.0.9 > 57.0.15`, which is the exact inversion
 * that would make the notifier announce an older patch than the pin.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

/**
 * Select what — if anything — is adoptable.
 *
 * WHY IT RUNS OVER `versions`/`time` AND NEVER OVER `dist-tags`. `dist-tags.latest` is
 * ONE version, and requiring that single version to be simultaneously the newest, in
 * the pinned major, and ≥ 8 days old fires almost never: simulated weekly against the
 * live `expo` packument over the last six months, a `latest`-based selector fires 1 run
 * in 27 against a structural ceiling of 3, where this selector fires 23.
 *
 * WHY THERE IS A SEPARATE MAJOR OUTCOME rather than an in-major filter. Measured over
 * the 233 days of 2026 to 2026-08-21, under BOTH defensible reconstructions of how
 * `dist-tags.latest` moved (most-recently-published stable, and semver-greatest
 * stable), EVERY mature-`latest` day sat on a major the app is not pinned to — 26 of 26
 * and 39 of 39. Against a `57.x` pin an in-major filter over `latest` would have fired
 * zero times all year, and it empties PERMANENTLY once SDK 58 ships. That is an
 * affirmative false negative, and a separate major outcome is the fix.
 *
 * The steps, in order, each closing a measured hazard:
 *
 *   1. iterate `versions`, NOT `time` — the time map carries `created`, `modified` and
 *      tombstones for UNPUBLISHED versions (on `expo` today: `18.0.4-alpha.1`,
 *      `18.0.7`, `34.0.0`). Drop any version with no `time` entry.
 *   2. keep only `/^\d+\.\d+\.\d+$/`. This rejects `58.0.0-canary-20260812-27f94d4`
 *      (published 2026-08-12T13:41:02.162Z) — which sorts above every 57 release and is
 *      exactly what an earlier, looser selector picked.
 *   3. drop `deprecated` versions.
 *   4. maturity in MILLISECOND arithmetic: `now - published >= 8 * 86_400_000`.
 *   5. the pin must exist in `versions`, else exit 2.
 *   6. PATCH: the greatest mature stable version in the pin's major that is strictly
 *      newer than the pin. `minorBump` when its minor exceeds the pin's.
 *   7. MAJOR: the NEWEST mature major, deliberately not the next — announcing 58 while
 *      59 exists is a lie of omission. `majorsSkipped` counts the ones passed.
 *
 * Both outcomes compare against the PIN, so Expo's habit of back-publishing old-line
 * patches (`55.0.29`, published 2026-08-17T14:15:57.925Z, long after the 57 line
 * opened) can never be selected for a 57.x pin.
 *
 * @param {{ packument: unknown, pin: string, nowMs: number,
 *           minAgeDays?: number }} options
 * @returns {{ pin: string, patch: string|null, minorBump: boolean,
 *             major: string|null, majorsSkipped: number, adoptable: boolean }}
 */
export function selectCandidates({ packument, pin, nowMs, minAgeDays = ADOPTION_MIN_AGE_DAYS }) {
  if (!STABLE_VERSION.test(String(pin))) {
    throw didNotRun(`the pin \`${pin}\` is not an exact x.y.z version`);
  }
  const doc = packument && typeof packument === 'object' ? packument : null;
  const versions = doc?.versions;
  const time = doc?.time;
  if (!versions || typeof versions !== 'object' || !time || typeof time !== 'object') {
    throw didNotRun(
      'the registry returned a document with no `versions` or no `time` map; the abbreviated ' +
        'packument carries no `time` and cannot answer an age question',
    );
  }
  if (!Object.hasOwn(versions, pin)) {
    throw didNotRun(
      `the pinned version \`expo@${pin}\` is absent from the registry — the catalog names a ` +
        'version npm does not have',
    );
  }

  const threshold = minAgeDays * DAY_MS;
  const mature = [];
  for (const version of Object.keys(versions)) {
    if (!STABLE_VERSION.test(version)) continue;
    if (versions[version]?.deprecated) continue;
    const published = time[version];
    if (typeof published !== 'string') continue;
    const publishedMs = Date.parse(published);
    if (Number.isNaN(publishedMs)) continue;
    if (nowMs - publishedMs >= threshold) mature.push(version);
  }

  const pinMajor = Number(pin.split('.')[0]);
  const pinMinor = Number(pin.split('.')[1]);

  let patch = null;
  for (const version of mature) {
    if (Number(version.split('.')[0]) !== pinMajor) continue;
    if (compareVersions(version, pin) <= 0) continue;
    if (patch === null || compareVersions(version, patch) > 0) patch = version;
  }

  const higherMajors = [
    ...new Set(
      mature.map((version) => Number(version.split('.')[0])).filter((major) => major > pinMajor),
    ),
  ].sort((a, b) => a - b);

  let major = null;
  let majorsSkipped = 0;
  if (higherMajors.length > 0) {
    const newest = higherMajors[higherMajors.length - 1];
    majorsSkipped = higherMajors.length - 1;
    for (const version of mature) {
      if (Number(version.split('.')[0]) !== newest) continue;
      if (major === null || compareVersions(version, major) > 0) major = version;
    }
  }

  return {
    pin,
    patch,
    minorBump: patch !== null && Number(patch.split('.')[1]) > pinMinor,
    major,
    majorsSkipped,
    adoptable: patch !== null || major !== null,
  };
}

// ---------------------------------------------------------------------------
// The issue
// ---------------------------------------------------------------------------

/**
 * The decision fields that constitute the issue's identity and its content.
 *
 * @param {{ selection: ReturnType<typeof selectCandidates>,
 *           workspaceFile: string, catalogName: string }} options
 */
function markerFor({ selection, workspaceFile, catalogName }) {
  return {
    'workspace-file': workspaceFile,
    'catalog-name': catalogName,
    pin: selection.pin,
    patch: selection.patch,
    major: selection.major,
  };
}

/**
 * Parse the HTML marker out of an issue body.
 *
 * Returns `null` for anything that is not this producer's marker — a body with no
 * marker at all, a marker that is not JSON, or a marker missing either identity field.
 * Every one of those is an issue this job must IGNORE rather than adopt, and since the
 * producer label was dropped that is how EVERY other issue in the repository looks.
 *
 * @param {string} body
 * @returns {{ 'workspace-file': string, 'catalog-name': string,
 *             pin?: string, patch?: string|null, major?: string|null } | null}
 */
export function parseMarker(body) {
  const text = String(body ?? '');
  const open = text.indexOf(MARKER_PREFIX);
  if (open === -1) return null;
  const close = text.indexOf('-->', open);
  if (close === -1) return null;
  const raw = text.slice(open + MARKER_PREFIX.length, close).trim();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  if (typeof parsed['workspace-file'] !== 'string') return null;
  if (typeof parsed['catalog-name'] !== 'string') return null;
  return parsed;
}

/**
 * Remove the volatile provenance region so two bodies stating the same VERDICT compare
 * equal. See {@link PROVENANCE_OPEN}.
 *
 * @param {string} body
 * @returns {string}
 */
export function stripProvenance(body) {
  const text = String(body ?? '');
  const open = text.indexOf(PROVENANCE_OPEN);
  if (open === -1) return text.trim();
  const close = text.indexOf(PROVENANCE_CLOSE, open);
  if (close === -1) return text.slice(0, open).trim();
  return (text.slice(0, open) + text.slice(close + PROVENANCE_CLOSE.length)).trim();
}

/**
 * Render the whole issue. Pure: same inputs, same bytes.
 *
 * THE BODY MUST NOT CALL A MAJOR A REFRESH, and that is a measured constraint rather
 * than a stylistic one. `expo@57.0.15` blesses 123 packages, 22 of them at EXACT
 * versions and all 22 third-party. Across `57.0.9 → 57.0.15` — seven consecutive
 * patches — 41 blessed entries moved and NOT ONE of the 22 exact ones did. A patch
 * clears zero of them; a major is the only event that clears any, and it clears few
 * (`56.0.20 → 57.0.15` moved 5 of 22; across three majors and ~11 months, 5 never moved
 * at all). Overselling a major here is how someone takes one expecting a refresh.
 *
 * @param {{ selection: ReturnType<typeof selectCandidates>, workspaceFile: string,
 *           catalogName: string, publishedAt?: Record<string, string>,
 *           provenance?: { checkedAt?: string, runUrl?: string, registryModified?: string } }} options
 * @returns {{ title: string, body: string, marker: object }}
 */
export function renderIssue({
  selection,
  workspaceFile,
  catalogName,
  publishedAt = {},
  provenance = {},
}) {
  const marker = markerFor({ selection, workspaceFile, catalogName });
  const headline = selection.patch ?? selection.major ?? selection.pin;
  const title = `Expo SDK ${headline} is adoptable (\`${catalogName}\` pins ${selection.pin})`;

  const lines = [];
  if (selection.patch) {
    lines.push(
      `**\`expo@${selection.patch}\` is adoptable.** It is at least ` +
        `${ADOPTION_MIN_AGE_DAYS} days old, it is newer than the pinned ` +
        `\`${selection.pin}\`, and it is on the same major, so it is an ordinary SDK ` +
        'patch adoption.',
    );
  }
  if (selection.major) {
    lines.push('');
    lines.push(
      `**A newer major is also adoptable: \`expo@${selection.major}\`.**` +
        (selection.majorsSkipped > 0
          ? ` ${selection.majorsSkipped} intermediate major${
              selection.majorsSkipped === 1 ? '' : 's'
            } sit between the pin and this one; this is the NEWEST mature major, ` +
            'deliberately not the next.'
          : ''),
    );
    lines.push('');
    lines.push(
      'Read what a major actually buys, and do not read more into it. Expo blesses ~123 ' +
        'packages per SDK, 22 of them at exact third-party versions. A PATCH clears none ' +
        'of those 22; a major is the only event that clears ANY, and it clears few — ' +
        '`56.0.20 → 57.0.15` moved 5 of 22, and across three majors and roughly eleven ' +
        'months 5 never moved at all. A major is not a dependency refresh.',
    );
  }
  if (selection.minorBump) {
    lines.push('');
    lines.push(
      `⚠️ **This is a MINOR bump, not a patch** — \`${selection.pin}\` → ` +
        `\`${selection.patch}\` crosses a minor. Expo moves blessed natives across ` +
        'minors, so expect `bundledNativeModules.json` to have moved and expect the ' +
        'derived pins to move with it.',
    );
  }
  if (!selection.adoptable) {
    lines.push(
      `Nothing to adopt: no stable \`expo\` release newer than \`${selection.pin}\` is ` +
        `yet ${ADOPTION_MIN_AGE_DAYS} days old.`,
    );
  }

  const published = Object.entries(publishedAt)
    .filter(([version]) => version === selection.patch || version === selection.major)
    .map(([version, at]) => `- \`expo@${version}\` published \`${at}\``);

  const body = [
    ...lines,
    ...(published.length > 0 ? ['', ...published] : []),
    '',
    '## How to adopt it',
    '',
    'Run `portfolio/how-to/mobile/sdk-upgrade.md`. **Do not hand-edit the catalog.** The ' +
      'native pins under `expo` are DERIVED from the SDK\'s own ' +
      '`bundledNativeModules.json`, not chosen, and moving `expo` without re-deriving ' +
      'them is what turns expo-doctor red.',
    '',
    '## How to track the work',
    '',
    'This issue is a **machine-maintained status notice**, not a tracked item ' +
      '(`portfolio/rules/work-tracking.md` §1). Its entire body is recomputed from the ' +
      'registry on every run, so anything written into it is overwritten — it carries no ' +
      '`Groomed` date, it is not on the project board, and it is never assigned. When you ' +
      'decide to do the upgrade, capture it yourself with `pnpm issues:capture`; that ' +
      'issue is the tracked one.',
    '',
    '## How to snooze it',
    '',
    'Close this issue. A human closing it is a snooze and it is honoured: it is not ' +
      'reopened on the same fact, only when a STRICTLY newer patch or major appears. A bot ' +
      'arguing with a human is a bot people mute.',
    '',
    PROVENANCE_OPEN,
    '',
    '---',
    '',
    ...provenanceLines({ workspaceFile, catalogName, provenance }),
    PROVENANCE_CLOSE,
    '',
    `${MARKER_PREFIX} ${JSON.stringify(marker)} -->`,
    '',
  ].join('\n');

  return { title, body, marker };
}

function provenanceLines({ workspaceFile, catalogName, provenance }) {
  const lines = [
    `Subject: \`${workspaceFile}\` → \`catalogs.${catalogName}.expo\`. ` +
      `Threshold: ≥ ${ADOPTION_MIN_AGE_DAYS} days ` +
      '(`portfolio/rules/mobile/tech-stack.md`).',
  ];
  if (provenance.checkedAt) {
    lines.push(
      `Verdict last written \`${provenance.checkedAt}\`` +
        (provenance.runUrl ? ` by ${provenance.runUrl}` : '') +
        '. **This timestamp is not a heartbeat** — it records the last time the verdict ' +
        'CHANGED, not the last time the job ran, because an unchanged verdict makes no ' +
        'GitHub write at all. Liveness is the `gco-doctor` conformance rule plus the ' +
        "notifier's own skipped-run detection, never this issue's state or its dates.",
    );
  }
  if (provenance.registryModified) {
    lines.push(`Registry \`modified\`: \`${provenance.registryModified}\`.`);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// The lifecycle
// ---------------------------------------------------------------------------

/**
 * Decide what to do with the sticky issue.
 *
 * `candidates` is the RAW list of the repository's issues — nothing narrows it. This
 * function does the matching, by parsing each candidate's marker and comparing
 * `workspace-file` and `catalog-name` against the subject. Anything that does not match is
 * IGNORED — never adopted, never fatal. Only a duplicate MARKER match is fatal.
 *
 * `ignored` is every candidate that did not match. It is still returned, and is still what
 * the unit tests read to prove a human's issue was neither adopted nor destroyed — but it
 * is now most of the repository, so `main` no longer prints it. A run that announced
 * "ignored 312 issues" every morning would be saying nothing.
 *
 * | existing | verdict            | action                                            |
 * |----------|--------------------|---------------------------------------------------|
 * | none     | nothing to do      | NOOP — no write at all; the summary records it     |
 * | none     | adoptable          | CREATE — one notification, ever                    |
 * | open     | nothing to do      | CLOSE, with a comment                              |
 * | open     | adoptable, same    | NOOP — the steady state, zero writes               |
 * | open     | adoptable, changed | UPDATE — title + body, NO comment                  |
 * | closed   | nothing to do      | NOOP                                               |
 * | closed   | adoptable, not new | NOOP — the close was a snooze and it holds         |
 * | closed   | adoptable, newer   | REOPEN + update + a comment naming what is new     |
 *
 * Updates edit the BODY and never comment: GitHub does not notify on a body edit, it
 * does on a comment. Comments happen on exactly three transitions — create, close,
 * reopen.
 *
 * @param {{ candidates?: Array<{ number: number, state: string, title: string, body: string }>,
 *           existing?: { number: number, state: string, title: string, body: string } | null,
 *           desired: { adoptable: boolean, title: string, body: string, marker: object },
 *           subject: { workspaceFile: string, catalogName: string } }} options
 * @returns {{ action: 'NOOP'|'CREATE'|'UPDATE'|'CLOSE'|'REOPEN', issue: object|null,
 *             reason: string, comment: string|null, ignored: number[] }}
 */
export function reconcile({ candidates, existing, desired, subject }) {
  const list = Array.isArray(candidates)
    ? candidates
    : existing
      ? [existing]
      : [];

  const matched = [];
  const ignored = [];
  for (const candidate of list) {
    const marker = parseMarker(candidate?.body);
    if (
      marker &&
      marker['workspace-file'] === subject.workspaceFile &&
      marker['catalog-name'] === subject.catalogName
    ) {
      matched.push({ ...candidate, marker });
    } else {
      ignored.push(candidate?.number);
    }
  }

  if (matched.length > 1) {
    throw didNotRun(
      `${matched.length} issues carry a marker for \`${subject.workspaceFile}\` → ` +
        `\`${subject.catalogName}\`: #${matched.map((issue) => issue.number).join(', #')}. ` +
        'Exactly one status notice may exist per producer per subject; close the ' +
        'duplicates by hand. Refusing to guess which one is live.',
    );
  }

  const issue = matched[0] ?? null;

  if (issue === null) {
    return desired.adoptable
      ? {
          action: 'CREATE',
          issue: null,
          reason: 'no status notice exists for this subject and a release is adoptable',
          comment: null,
          ignored,
        }
      : {
          action: 'NOOP',
          issue: null,
          reason: 'nothing to adopt and no status notice exists — the quiet path',
          comment: null,
          ignored,
        };
  }

  if (issue.state === 'open') {
    if (!desired.adoptable) {
      return {
        action: 'CLOSE',
        issue,
        reason: 'the pin is current again',
        comment:
          'The pin is now current — no stable `expo` release newer than it has reached ' +
          `${ADOPTION_MIN_AGE_DAYS} days. Closing.`,
        ignored,
      };
    }
    const unchanged =
      issue.title === desired.title &&
      stripProvenance(issue.body) === stripProvenance(desired.body);
    return unchanged
      ? {
          action: 'NOOP',
          issue,
          reason: 'the open notice already states this verdict — the steady state, zero writes',
          comment: null,
          ignored,
        }
      : {
          action: 'UPDATE',
          issue,
          reason: 'the verdict changed; editing the body notifies nobody',
          comment: null,
          ignored,
        };
  }

  if (!desired.adoptable) {
    return {
      action: 'NOOP',
      issue,
      reason: 'nothing to adopt and the notice is already closed',
      comment: null,
      ignored,
    };
  }

  const newer = strictlyNewer(desired.marker, issue.marker);
  if (newer.length === 0) {
    return {
      action: 'NOOP',
      issue,
      reason:
        'the notice was closed on this same fact — a human closing it is a snooze and it holds',
      comment: null,
      ignored,
    };
  }

  return {
    action: 'REOPEN',
    issue,
    reason: `strictly newer than the snoozed verdict: ${newer.join(', ')}`,
    comment: `Reopening — ${newer.join('; ')} since this was snoozed.`,
    ignored,
  };
}

/**
 * Which of the two candidate slots is strictly newer than what the marker recorded.
 * A slot that was empty and is now filled counts as newer.
 *
 * @param {object} desired
 * @param {object} recorded
 * @returns {string[]}
 */
function strictlyNewer(desired, recorded) {
  const found = [];
  for (const [slot, label] of [
    ['patch', 'a newer patch'],
    ['major', 'a newer major'],
  ]) {
    const next = desired?.[slot];
    const previous = recorded?.[slot];
    if (typeof next !== 'string') continue;
    if (typeof previous !== 'string') {
      found.push(`${label} (\`expo@${next}\`)`);
      continue;
    }
    if (compareVersions(next, previous) > 0) {
      found.push(`${label} (\`expo@${previous}\` → \`expo@${next}\`)`);
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// H2 — skipped-run detection that must not latch
// ---------------------------------------------------------------------------

/**
 * Is the schedule still firing?
 *
 * THIS COMPARES AGAINST THE NEWEST **COMPLETED** SCHEDULED RUN, WHATEVER ITS
 * CONCLUSION, and the "whatever its conclusion" is the whole correction. Asking for the
 * newest run with `status=success` and then exiting 1 is SELF-PERPETUATING: a run that
 * exits 1 is not a success, so the next run also sees no success inside the window and
 * also fails, forever, until someone mutes or deletes the job — the exact outcome this
 * check exists to prevent. Liveness is *did the scheduler fire*, not *did the job pass*;
 * this check is the only thing reporting the latter anyway.
 *
 * NO PRIOR SCHEDULED RUN ⇒ PASS. On installation day there is no comparand, and the
 * natural reading ("infinitely old") fails the notifier on the day it ships.
 *
 * `cancel-in-progress: true` INTERACTS WITH THIS, and the corrected form is what closes
 * the gap: a `workflow_dispatch` dry run cancels an in-flight scheduled run, and a
 * cancelled run records no success — but it does record a COMPLETION, which is what
 * this reads.
 *
 * It cannot detect a cron that stopped and never resumed; nothing self-reported can.
 * That residual is H3, deferred with its reasoning as gco-devkit#300.
 *
 * @param {{ runs: Array<{ run_started_at?: string, created_at?: string }>, nowMs: number,
 *           maxAgeMs?: number }} options
 * @returns {{ ok: boolean, reason: string, newestAt: string|null, ageMs: number|null }}
 */
export function checkScheduleLiveness({ runs, nowMs, maxAgeMs = LIVENESS_MAX_AGE_MS }) {
  const stamps = (Array.isArray(runs) ? runs : [])
    .map((run) => Date.parse(run?.run_started_at ?? run?.created_at ?? ''))
    .filter((ms) => !Number.isNaN(ms));

  if (stamps.length === 0) {
    return {
      ok: true,
      reason:
        'no prior COMPLETED scheduled run exists — installation day has no comparand, and ' +
        '"infinitely old" would fail the notifier on the day it ships',
      newestAt: null,
      ageMs: null,
    };
  }

  const newest = Math.max(...stamps);
  const ageMs = nowMs - newest;
  const newestAt = new Date(newest).toISOString();
  return ageMs <= maxAgeMs
    ? {
        ok: true,
        reason: `the newest completed scheduled run started ${hours(ageMs)} ago`,
        newestAt,
        ageMs,
      }
    : {
        ok: false,
        reason:
          `the newest COMPLETED scheduled run started ${hours(ageMs)} ago, past the ` +
          `${hours(maxAgeMs)} bound (three cron periods). The schedule appears to have ` +
          'stopped firing. GitHub emails the workflow file\'s last committer on a failed ' +
          'scheduled run — that email is the signal.',
        newestAt,
        ageMs,
      };
}

function hours(ms) {
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

/** Backoff schedule for a registry read: three attempts, then give up loudly. */
const REGISTRY_BACKOFF_MS = [2_000, 8_000, 30_000];

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The whole run. Deliberately thin — it wires the pure functions above to the two
 * networks and the clock, and holds no selection or lifecycle logic of its own.
 *
 * `fetch`, `sleep` and `now` are injected at the MODULE boundary rather than through
 * the environment, so production carries no injection point at all. `dry-run` is the
 * one production instrument, and it can only make this job do LESS.
 *
 * @param {{ env?: object, fetch?: typeof globalThis.fetch, log?: Function,
 *           now?: () => number, sleep?: (ms: number) => Promise<void>,
 *           cwd?: string }} [overrides]
 * @returns {Promise<number>}
 */
export async function main({
  env = process.env,
  fetch = globalThis.fetch,
  log = console.log,
  now = Date.now,
  sleep = defaultSleep,
  cwd = process.cwd(),
} = {}) {
  const summary = [];
  const say = (line) => {
    log(line);
    summary.push(line);
  };

  try {
    const workspaceFile = env.INPUT_WORKSPACE_FILE || 'pnpm-workspace.yaml';
    const catalogName = env.INPUT_CATALOG_NAME || 'expo';
    const dryRun = String(env.INPUT_DRY_RUN ?? '').toLowerCase() === 'true';
    const nowMs = now();

    const apiBase = (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
    const serverBase = (env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/+$/, '');
    const repository = env.GITHUB_REPOSITORY || '';
    const token = env.GITHUB_TOKEN || '';
    if (!repository.includes('/')) {
      throw didNotRun('GITHUB_REPOSITORY is unset or malformed; the job cannot address a repo');
    }
    if (token === '') {
      throw didNotRun('GITHUB_TOKEN is unset; the job cannot read or write issues');
    }

    // ---- the pin -------------------------------------------------------
    const resolved = path.resolve(cwd, workspaceFile);
    let text;
    try {
      text = await readFile(resolved, 'utf8');
    } catch (error) {
      throw didNotRun(`${resolved}: the workspace file could not be read (${error.code ?? error})`);
    }
    const pin = readCatalogPin({ text, catalogName, file: workspaceFile });
    say(`Pin: \`${workspaceFile}\` → \`catalogs.${catalogName}.expo\` = **${pin.version}** (line ${pin.line})`);

    // ---- the registry --------------------------------------------------
    const packument = await fetchPackument({ fetch, sleep, log });
    const selection = selectCandidates({ packument, pin: pin.version, nowMs });
    say(
      selection.adoptable
        ? `Verdict: **adoptable** — patch \`${selection.patch ?? 'none'}\`, ` +
            `major \`${selection.major ?? 'none'}\` (${selection.majorsSkipped} skipped)`
        : `Verdict: **nothing to do** — no stable release newer than ${pin.version} has ` +
            `reached ${ADOPTION_MIN_AGE_DAYS} days`,
    );

    const gh = githubClient({ fetch, apiBase, token, repository });

    // ---- the candidates ------------------------------------------------
    // No label probe precedes this any more, and there is nothing left for one to probe:
    // the producer label was retired, the listing names no label, and the CREATE below
    // sends no `labels` array — so there is no path on which this job mints a label as a
    // side effect of issue creation, which is the only thing the probe ever guarded.
    const candidates = await listCandidates({ gh });

    // ---- the verdict ---------------------------------------------------
    const runUrl =
      env.GITHUB_RUN_ID && repository
        ? `${serverBase}/${repository}/actions/runs/${env.GITHUB_RUN_ID}`
        : undefined;
    const desired = renderIssue({
      selection,
      workspaceFile,
      catalogName,
      publishedAt: packument.time ?? {},
      provenance: {
        checkedAt: new Date(nowMs).toISOString(),
        runUrl,
        registryModified: packument.time?.modified,
      },
    });
    const plan = reconcile({
      candidates,
      desired: { ...desired, adoptable: selection.adoptable },
      subject: { workspaceFile, catalogName },
    });

    // `plan.ignored` is deliberately NOT narrated. While the producer label narrowed the
    // list it named the handful of issues someone had mislabelled, which was worth seeing;
    // unnarrowed it names every other issue in the repository, and a daily line reading
    // "ignored 312 issue(s)" is noise that makes the line beneath it harder to find. What
    // the job DID is on the next line, and what it refused to guess at is an exit 2.
    say(`Action: **${plan.action}** — ${plan.reason}`);

    if (dryRun && plan.action !== 'NOOP') {
      say('`dry-run: true` — no GitHub write was made.');
    } else {
      await applyPlan({ gh, plan, desired, say });
    }

    // ---- H2 ------------------------------------------------------------
    const liveness = await checkLivenessOverApi({ gh, env, nowMs, say });

    await writeSummary({ env, summary });

    if (liveness === false) return EXIT_UPSTREAM;
    return 0;
  } catch (error) {
    const code = error instanceof NotifierError ? error.exitCode : EXIT_UPSTREAM;
    const kind = code === EXIT_DID_NOT_RUN ? 'did not run' : 'ran, upstream failure';
    log(`::error title=Expo adoptable notifier (${kind})::${error.message}`);
    summary.push(`**FAILED (${kind}, exit ${code})** — ${error.message}`);
    await writeSummary({ env, summary });
    return code;
  }
}

/**
 * One registry request per run, retried three times before it becomes a loud exit 1.
 *
 * The backoff is paid BETWEEN attempts and never after the last one — sleeping 30 s to
 * then give up anyway would hold a runner slot for nothing.
 */
async function fetchPackument({ fetch, sleep, log }) {
  let lastStatus = null;
  const backoff = async (attempt) => {
    if (attempt < REGISTRY_BACKOFF_MS.length - 1) await sleep(REGISTRY_BACKOFF_MS[attempt]);
  };
  for (let attempt = 0; attempt < REGISTRY_BACKOFF_MS.length; attempt += 1) {
    let response;
    try {
      // The FULL packument. The abbreviated one carries no `time` map — measured — and
      // cannot answer an age question at all.
      response = await fetch(REGISTRY_URL, { headers: { accept: 'application/json' } });
    } catch (error) {
      lastStatus = `network: ${error.message ?? error}`;
      await backoff(attempt);
      continue;
    }
    if (response.status === 404) {
      throw didNotRun('the registry returned 404 for `expo` — the packument could not be read');
    }
    if (response.status === 429) {
      log(`::warning::registry 429; Retry-After: ${response.headers?.get?.('retry-after') ?? 'absent'}`);
      lastStatus = '429';
      await backoff(attempt);
      continue;
    }
    if (!response.ok) {
      lastStatus = String(response.status);
      await backoff(attempt);
      continue;
    }
    try {
      return await response.json();
    } catch {
      throw didNotRun('the registry returned 200 with a body that is not JSON');
    }
  }
  throw upstream(
    `the registry could not be read after ${REGISTRY_BACKOFF_MS.length} attempts ` +
      `(last: ${lastStatus})`,
  );
}

/**
 * Every issue in the repository, paged, narrowed by nothing.
 *
 * REST list, never the search API: the search index lags minutes to hours, and a stale
 * index here means a duplicate notice. Pull requests are dropped — `/issues` returns them
 * too — but they are still PAGED through, so a repository with a long pull request history
 * pays for it here.
 *
 * A SHORT PAGE IS THE END. Reading until a page comes back short is what makes the scan
 * complete, and completeness is the whole point: `reconcile` decides "no notice exists,
 * create one" from this list, so a truncated scan does not quietly do less — it opens a
 * second notice on top of a notice that already exists. Running out of pages is therefore
 * an exit 2, which stops the job without writing, rather than a silent truncation.
 */
async function listCandidates({ gh }) {
  const candidates = [];
  for (let page = 1; page <= CANDIDATE_MAX_PAGES; page += 1) {
    const listed = await gh(
      `/issues?state=all&per_page=${CANDIDATE_PAGE_SIZE}&page=${page}`,
    );
    if (!listed.ok) {
      throw upstream(
        `GitHub returned ${listed.status} listing the repository's issues` +
          (listed.status === 403 ? ' — 403 usually means a missing `issues` scope' : ''),
      );
    }
    const items = Array.isArray(listed.body) ? listed.body : [];
    for (const item of items) {
      if (item?.pull_request !== undefined) continue;
      candidates.push({
        number: item.number,
        state: item.state,
        title: item.title ?? '',
        body: item.body ?? '',
      });
    }
    if (items.length < CANDIDATE_PAGE_SIZE) return candidates;
  }
  throw didNotRun(
    `the repository's issue list did not end within ${CANDIDATE_MAX_PAGES} pages of ` +
      `${CANDIDATE_PAGE_SIZE}. The scan has to be complete — this job decides whether to ` +
      'OPEN a notice from it, so a partial list opens a second one beside the first. ' +
      'Refusing on an incomplete scan.',
  );
}

/** A thin REST client bound to one repository. Returns `{ ok, status, body }`. */
function githubClient({ fetch, apiBase, token, repository }) {
  return async function request(route, init = {}) {
    const url = route.startsWith('http') ? route : `${apiBase}/repos/${repository}${route}`;
    const response = await fetch(url, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { ok: response.ok, status: response.status, body };
  };
}

/** Perform exactly the writes the plan names, and no others. */
async function applyPlan({ gh, plan, desired, say }) {
  const write = async (route, init, what) => {
    let result = await gh(route, init);
    if (!result.ok && result.status >= 500) {
      // One retry. The next daily run is idempotent, so a partial write self-heals.
      result = await gh(route, init);
    }
    if (!result.ok) throw upstream(`GitHub returned ${result.status} on ${what}`);
    return result;
  };

  if (plan.action === 'NOOP') return;

  if (plan.action === 'CREATE') {
    const created = await write(
      '/issues',
      {
        // NO `labels`. GitHub creates a label named in this array if the repository lacks
        // it, so a `labels` array here is a label-minting instrument; the notice is
        // identified by the marker in its body and needs none.
        method: 'POST',
        body: JSON.stringify({ title: desired.title, body: desired.body }),
      },
      'creating the status notice',
    );
    say(`Created #${created.body?.number}.`);
    return;
  }

  const number = plan.issue.number;

  if (plan.action === 'UPDATE') {
    await write(
      `/issues/${number}`,
      { method: 'PATCH', body: JSON.stringify({ title: desired.title, body: desired.body }) },
      `updating #${number}`,
    );
    say(`Updated #${number} (body edit — GitHub notifies nobody).`);
    return;
  }

  if (plan.action === 'CLOSE') {
    await write(
      `/issues/${number}/comments`,
      { method: 'POST', body: JSON.stringify({ body: plan.comment }) },
      `commenting on #${number}`,
    );
    await write(
      `/issues/${number}`,
      { method: 'PATCH', body: JSON.stringify({ state: 'closed' }) },
      `closing #${number}`,
    );
    say(`Closed #${number}.`);
    return;
  }

  // REOPEN
  await write(
    `/issues/${number}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ title: desired.title, body: desired.body, state: 'open' }),
    },
    `reopening #${number}`,
  );
  await write(
    `/issues/${number}/comments`,
    { method: 'POST', body: JSON.stringify({ body: plan.comment }) },
    `commenting on #${number}`,
  );
  say(`Reopened #${number}.`);
}

/**
 * H2 over the workflow-runs API.
 *
 * THE SCOPE THIS NEEDS IS `actions: read`, and a caller that omits it gets `none` —
 * declaring a `permissions:` block sets every unlisted scope to `none`, and a called
 * workflow can only NARROW its caller's token. When that happens the API answers 403
 * and liveness is **NOT EVALUATED**, which is reported as loudly as a failure without
 * being one: turning a caller's missing scope, or a GitHub incident, into a daily
 * failure email would be an outage rather than a control, and H1 — a `gco-doctor`
 * conformance rule that is offline and is a REQUIRED check — independently guarantees
 * the scheduled caller exists.
 *
 * @returns {Promise<boolean|null>} false = stale (exit 1); true = live; null = not evaluated
 */
async function checkLivenessOverApi({ gh, env, nowMs, say }) {
  // `GITHUB_WORKFLOW_REF` is `owner/repo/.github/workflows/<file>@refs/heads/main`.
  const ref = env.GITHUB_WORKFLOW_REF ?? '';
  const file = /\.github\/workflows\/([^@]+)/.exec(ref)?.[1];
  if (!file) {
    say('H2 liveness: **not evaluated** — `GITHUB_WORKFLOW_REF` names no workflow file.');
    return null;
  }

  const result = await gh(
    `/actions/workflows/${encodeURIComponent(file)}/runs` +
      '?status=completed&event=schedule&per_page=1',
  );
  if (!result.ok) {
    say(
      `H2 liveness: **not evaluated** — GitHub returned ${result.status} for the workflow-runs ` +
        'API. 403 here means the caller did not grant `actions: read`; add it alongside ' +
        '`contents: read` and `issues: write`. H1 (the offline `gco-doctor` rule) still ' +
        'guarantees a scheduled caller exists.',
    );
    return null;
  }

  const liveness = checkScheduleLiveness({ runs: result.body?.workflow_runs ?? [], nowMs });
  say(`H2 liveness: **${liveness.ok ? 'live' : 'STALE'}** — ${liveness.reason}`);
  if (!liveness.ok) {
    say(
      'The full job above still ran and its verdict stands; this exit 1 reports the ' +
        'SCHEDULE, not the verdict.',
    );
  }
  return liveness.ok;
}

/** Append the run's decision to the job summary. Never fails the job. */
async function writeSummary({ env, summary }) {
  const target = env.GITHUB_STEP_SUMMARY;
  if (!target) return;
  const { appendFile } = await import('node:fs/promises');
  try {
    await appendFile(target, `## Expo adoptable notifier\n\n${summary.join('\n\n')}\n`);
  } catch {
    // The log above is the evidence source; a summary append is a convenience.
  }
}

/* istanbul ignore next -- entry-point guard: exercised by real runs, not by vitest */
if (process.argv[1] && process.argv[1].endsWith('expo-adoptable.mjs')) {
  process.exitCode = await main();
}
