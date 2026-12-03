#!/usr/bin/env node
/**
 * Maturity-gate guard.
 *
 * Asserts that the supply-chain cooldown in `pnpm-workspace.yaml` is armed and
 * that nothing has been exempted from it beyond the first-party scope and any
 * dated security exemption still inside its window (`TEMPORARY` below).
 *
 * WHY THIS EXISTS. Exempting the Expo family wholesale lets the dependency tree
 * float to Expo's newest release and drag in packages published hours earlier.
 * The app adopts an Expo SDK only once it is >= 8 days old, at which point its
 * whole blessed closure is mature and needs no exemption at all. Without this
 * check, re-adding `@expo/*` here would pass every gate in existence.
 *
 * Widening this list is a security waiver. It is governed by
 * portfolio/rules/mobile/security.md §5, and this check is what makes an
 * ungoverned one fail.
 *
 * FAIL-CLOSED. Per portfolio/rules/devops/security-scanning.md §1 this must
 * distinguish "ran and found nothing" from "could not run": every unreadable,
 * unparseable or missing-key path exits non-zero saying the check did not run.
 * It never reports a clean result it did not establish.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const WORKSPACE = join(dirname(dirname(fileURLToPath(import.meta.url))), 'pnpm-workspace.yaml');

/** The only entry permitted in `minimumReleaseAgeExclude` (mobile/security.md §5). */
const PERMITTED = ['@galanov-and-co/*'];

/**
 * Dated security exemptions (tech-stack.md §4): an exact `name@version` younger than the window that fixes an
 * advisory osv-scan reports, as [entry, the instant it clears the window], e.g.
 * `['pkg@1.2.3', Date.parse('2026-01-31T00:00:00Z')]`. Past that instant the check fails, so the entry leaves both
 * this list and `pnpm-workspace.yaml`: the gate then admits the version on its own.
 */
const TEMPORARY = [
  // GHSA-ghv9-86vm-4v8m (cross-spawn 7.0.x, critical), fixed in 7.1.0; GHSA-w3gc-668g-rf8f, fixed in 7.1.1.
  // 7.1.2 is the newest 7.x.
  ['cross-spawn@7.1.2', Date.parse('2026-12-06T03:58:00Z')],
];

/** 7 days, in minutes — the portfolio-wide cooldown floor (tech-stack.md §4). */
const MINIMUM_RELEASE_AGE = 10080;

/**
 * Strip a YAML inline comment from a scalar, or return `null` when the scalar is
 * MALFORMED and no value can be established from it.
 *
 * A `#` opens a comment only at the start of a token or after whitespace, and
 * never inside quotes — so `'@scope/*'  # note` is the value `'@scope/*'`, while
 * a `#` with no leading space is part of the value. Getting this wrong is not
 * cosmetic: an un-stripped comment rides into the entry value and the entry then
 * fails to match the permitted list, so a correctly-written file is reported as
 * a SECURITY VIOLATION rather than as the parse problem it is.
 *
 * THE MALFORMED SHAPES RETURN `null` RATHER THAN THE RAW VALUE, and that is
 * the same defect one level down. Returning the raw text for a quoted scalar that
 * is unterminated, or followed by something that is not a comment, hands the
 * caller a string it cannot have established: the exclude-list caller then either
 * reports it as an ungoverned exemption (the misleading message this function
 * exists to prevent) or — for `'@galanov-and-co/*` with no closing quote — strips
 * the stray quote and MATCHES the permitted entry, passing a line it never read.
 * A scalar this function cannot resolve is a failure of the run
 * (`security-scanning.md` §1), so it says so and the callers exit 2.
 *
 * THE BARE BRANCH REFUSES TO BEGIN OR END ON A QUOTE, for exactly that reason and
 * in exactly the form the emitted catalog reader's bare alternatives take
 * (`mobile/tools/expo-catalog.mjs`). Written without the second half it is a
 * silent catch-all for every quoted shape that failed to OPEN: the closing quote
 * of `@galanov-and-co/*'` is not at index 0, so the value never reaches the
 * quoted branch, is returned verbatim, and the exclude-list caller's
 * `replace(/^['"]|['"]$/g, '')` then removes the stray quote and matches the
 * permitted entry — a line read as data that no workspace ever held. YAML would
 * accept that plain scalar with the quote as part of the value; erring loud on it
 * is the deliberate trade, because no entry this gate grades contains a quote and
 * a gate that resolves an unresolvable row to something plausible is the vacuity
 * class §1 is written against.
 */
function stripInlineComment(value) {
  const quote = value[0];
  if (quote === "'" || quote === '"') {
    const close = value.indexOf(quote, 1);
    if (close === -1) return null; // unterminated quote — there is no value here
    const rest = value.slice(close + 1).trim();
    if (rest !== '' && !rest.startsWith('#')) return null; // junk after the closing quote
    return value.slice(0, close + 1);
  }
  const hash = value.search(/(?:^|[ \t])#/);
  const bare = (hash === -1 ? value : value.slice(0, hash)).trim();
  if (/^['"]|['"]$/.test(bare)) return null; // a bare scalar carries no quote at either end
  return bare;
}

function die(message) {
  console.error(`✗ maturity-gate check DID NOT RUN: ${message}`);
  process.exit(2);
}

function fail(message) {
  console.error(`✗ maturity-gate check FAILED: ${message}`);
  process.exit(1);
}

let source;
try {
  source = readFileSync(WORKSPACE, 'utf8');
} catch (error) {
  die(`cannot read ${WORKSPACE} — ${error.message}`);
}
if (source.trim() === '') die(`${WORKSPACE} is empty`);

// CRLF is normalised once, here, rather than tolerated per-regex. Every line
// pattern below anchors on `[ \t]*$`, and JavaScript's `.` does not match a
// carriage return, so on a Windows checkout the item pattern returns null for a
// perfectly valid `  - '@galanov-and-co/*'` and the gate exits 2 — a
// COULD-NOT-RUN on a file that is not merely readable but correct. Fail-closed
// is the right default and this is the wrong place to spend it: `\r` carries no
// YAML meaning, so refusing to read it is refusing a spelling, not refusing an
// ambiguity. The emitted catalog reader in `mobile/tools/expo-catalog.mjs`
// already tolerates it (its patterns use `\s`), and both files claim the same
// fail-closed reading, so they have to agree on what is actually unreadable.
source = source.replace(/\r\n/g, '\n');

// `minimumReleaseAge: <value>` — a top-level scalar. Match the KEY generally and
// validate the VALUE separately: a value-shaped regex cannot tell "absent" from
// "present but wrong", and those need different messages and different fixes.
const ageMatches = [...source.matchAll(/^minimumReleaseAge:[ \t]*(.*?)[ \t]*$/gm)];
if (ageMatches.length === 0) {
  fail('no top-level `minimumReleaseAge` key — the cooldown gate is not armed at all');
}
// A duplicated key is not a style problem, and it is not a last-wins ambiguity
// either. Two earlier versions of this comment got that wrong in different ways,
// so what follows is only what was measured. `pnpm install` on a workspace
// carrying a duplicated key REFUSES THE FILE — pnpm 11.1.2, the version this
// template pins, exits 1 printing
//
//   [ERROR] duplicated mapping key (8:1)
//
// followed by a caret snippet naming the line. That is pnpm's own YAML loader
// talking, NOT the `yaml` package the scaffolder itself depends on: `yaml@2.8.4`
// rejects the identical file with a different message ("Map keys must be
// unique"). Quoting `yaml` here was the previous error — right conclusion, wrong
// speaker. Either way the file does not load, so there is no effective value and
// grading any copy of the key would report on a configuration that does not
// exist. That is a could-not-run, not a finding.
if (ageMatches.length > 1) {
  die(
    `${ageMatches.length} top-level \`minimumReleaseAge\` keys — pnpm cannot load this file.\n` +
      `  Values found: ${ageMatches.map((m) => JSON.stringify(m[1])).join(', ')}\n` +
      `  pnpm refuses a file with duplicate map keys, so there is no effective value to grade.\n` +
      `  Remove the duplicates.`,
  );
}
const rawAge = stripInlineComment(ageMatches[0][1]);
if (rawAge === null) {
  die(
    `\`minimumReleaseAge\` does not read as a YAML scalar: ${JSON.stringify(ageMatches[0][1])}\n` +
      `  The quoted value is unterminated, is followed by something that is not a comment, or is\n` +
      `  a bare value carrying a stray quote at one end — so this check cannot establish what pnpm\n` +
      `  honours. That is a MALFORMED ENTRY — fix the line.`,
  );
}
// Duration STRINGS are the dangerous case, and they are not equivalent to each
// other: pnpm honours "7 days" but SILENTLY IGNORES "10 years" — the gate then
// goes off entirely while the file still reads as if it were armed. Only the
// integer-minutes form is safe, so refuse strings rather than parsing them.
if (!/^\d+$/.test(rawAge)) {
  fail(
    `\`minimumReleaseAge\` is \`${rawAge}\`, which is not integer minutes.\n` +
      `  The gate may or may not be armed — pnpm honours some duration strings ("7 days") and\n` +
      `  SILENTLY IGNORES others ("10 years"), which disables the cooldown completely while this\n` +
      `  file still looks armed. Use integer minutes: ${MINIMUM_RELEASE_AGE} for 7 days.`,
  );
}
const age = Number(rawAge);
if (age < MINIMUM_RELEASE_AGE) {
  fail(`minimumReleaseAge is ${age} min; the floor is ${MINIMUM_RELEASE_AGE} min (7 days)`);
}

// `minimumReleaseAgeExclude:` followed by `  - '<entry>'` items. Blank lines and
// INDENTED comments are skipped; a non-indented line ends the block.
//
// A COMMENT AT COLUMN 0 IS NEITHER, AND IT IS REFUSED RATHER THAN GUESSED. Real
// YAML does not let a comment end anything, at any column — measured: with
// `# banner` at column 0 between two items, the `yaml` package reads BOTH items.
// So "a non-indented line ends the block, comments included" would silently drop
// every entry after such a comment, and an `@expo/*` exemption hidden behind one
// would pass this gate green — measured too, on a fixture. Skipping it instead
// leaves the reader agreeing with YAML but makes the block's extent depend on a
// line whose indentation carries no meaning. Neither is acceptable in a gate, so
// the third option is taken: a column-0 comment is remembered, and if the block
// turns out to CONTINUE after one, the check exits 2 — did not run — naming the
// line. Nothing is read past it and nothing is dropped behind it.
// The SAME duplicate guard as `minimumReleaseAge` above, and this is the key that
// needed it more: this one carries the security waiver, so a second key is the
// one place a re-added exemption could hide from this reader.
//
// MATCH THE KEY GENERALLY AND VALIDATE THE VALUE SEPARATELY, exactly as the
// sibling above does. A counting pattern anchored on `[ \t]*$` only counts the
// BLOCK spelling, so a second key written inline —
// `minimumReleaseAgeExclude: ['@expo/*']` — was not counted at all and the file
// exited 0. A guard that holds for one spelling of a key is not a guard on the
// key, and the message below claims to refuse the whole file, so it has to.
const excludeMatches = [...source.matchAll(/^minimumReleaseAgeExclude:[ \t]*(.*?)[ \t]*$/gm)];
if (excludeMatches.length === 0) {
  die('no top-level `minimumReleaseAgeExclude` key — expected the first-party scope to be listed');
}
if (excludeMatches.length > 1) {
  die(
    `${excludeMatches.length} top-level \`minimumReleaseAgeExclude\` keys — pnpm cannot load this file.\n` +
      `  Values found: ${excludeMatches.map((m) => JSON.stringify(m[1])).join(', ')}\n` +
      `  pnpm refuses a file with duplicate map keys, so there is no effective exemption list to\n` +
      `  grade. This check refuses to read one of them and call the file compliant, whichever\n` +
      `  spelling each is written in. Remove the duplicates.`,
  );
}
// The block form carries nothing after the colon but a comment. Anything else is
// a flow sequence this reader does not parse, and reading zero entries out of it
// would report "no exemptions" for a file that lists several — so it is a
// could-not-run rather than a silently empty list.
const excludeInline = stripInlineComment(excludeMatches[0][1]);
if (excludeInline === null) {
  die(
    `\`minimumReleaseAgeExclude\` does not read as a YAML scalar: ${JSON.stringify(excludeMatches[0][1])}`,
  );
}
if (excludeInline !== '') {
  die(
    `\`minimumReleaseAgeExclude\` carries an inline value: ${JSON.stringify(excludeInline)}\n` +
      `  This check reads the BLOCK form only (\`key:\` then indented \`- entry\` lines). It will not\n` +
      `  guess at a flow sequence, and it will not report an empty exemption list for a file that\n` +
      `  plainly has one. Rewrite it in block form.`,
  );
}
const excludeStart = excludeMatches[0];

const entries = [];
let dedentedComment = null;
const rest = source.slice(excludeStart.index + excludeStart[0].length).split('\n');
for (const line of rest) {
  if (line.trim() === '') continue; // a blank line does not end a YAML block
  const comment = line.trimStart().startsWith('#');
  if (!/^[ \t]/.test(line)) {
    if (!comment) break; // a real dedent to column 0 ends the block
    dedentedComment = line;
    continue;
  }
  if (dedentedComment !== null) {
    die(
      `minimumReleaseAgeExclude continues after a comment at column 0.\n` +
        `  The comment: ${JSON.stringify(dedentedComment)}\n` +
        `  The line after it: ${JSON.stringify(line)}\n` +
        `  YAML keeps the block open across that comment, so this reader would have to as well —\n` +
        `  and then the block's extent depends on a line whose column means nothing. Indent the\n` +
        `  comment to the block, or move it below the block. This check refuses to guess.`,
    );
  }
  if (comment) continue;
  const item = /^[ \t]+-[ \t]+(.*?)[ \t]*$/.exec(line);
  if (!item) die(`unparseable line in minimumReleaseAgeExclude: ${JSON.stringify(line)}`);
  const scalar = stripInlineComment(item[1]);
  if (scalar === null) {
    die(
      `unreadable entry in minimumReleaseAgeExclude: ${JSON.stringify(line)}\n` +
        `  Its quoted scalar is unterminated, is followed by something that is not a comment, or\n` +
        `  is a bare value carrying a stray quote at one end.\n` +
        `  That is a MALFORMED ENTRY, not an ungoverned exemption: this check reports the line it\n` +
        `  could not read rather than naming a security violation it never established.`,
    );
  }
  if (scalar === '') die(`empty entry in minimumReleaseAgeExclude: ${JSON.stringify(line)}`);
  entries.push(scalar.replace(/^['"]|['"]$/g, ''));
}

if (entries.length === 0) {
  die('minimumReleaseAgeExclude parsed to zero entries — expected the first-party scope');
}

const now = Date.now();
// Admit a listed entry only while `now` is provably before its instant. A missing, mistyped or non-numeric instant
// is not a finite number, so it exits 2 here rather than expiring silently or, worse, admitting forever (§1).
const unparsed = TEMPORARY.filter(([, clears]) => !Number.isFinite(clears));
if (unparsed.length > 0) {
  die(`unparseable removal instant for: ${unparsed.map(([entry]) => entry).join(', ')}`);
}
const matured = TEMPORARY.filter(([entry, clears]) => entries.includes(entry) && !(now < clears));
if (matured.length > 0) {
  fail(
    `dated security exemption past its removal instant — delete it here and in pnpm-workspace.yaml:\n` +
      matured
        .map(([entry, clears]) => `    - ${entry} (cleared ${new Date(clears).toISOString()})`)
        .join('\n'),
  );
}
const dated = new Set(TEMPORARY.map(([entry]) => entry));
const extra = entries.filter((entry) => !PERMITTED.includes(entry) && !dated.has(entry));
const missing = PERMITTED.filter((entry) => !entries.includes(entry));

if (extra.length > 0) {
  fail(
    `minimumReleaseAgeExclude carries ${extra.length} entr${extra.length === 1 ? 'y' : 'ies'} ` +
      `beyond the first-party scope:\n` +
      extra.map((entry) => `    - ${entry}`).join('\n') +
      `\n\n  Each one exempts a package from the ${MINIMUM_RELEASE_AGE}-minute supply-chain cooldown.\n` +
      `  The Expo family is deliberately NOT exempt: adopt an SDK only once it is >= 8 days old\n` +
      `  and its blessed closure is mature. See portfolio/rules/mobile/security.md §5.\n\n` +
      `  If you arrived here from ERR_PNPM_NO_MATURE_MATCHING_VERSION, the fix is to lower the\n` +
      `  expo target, not to widen this list.`,
  );
}
if (missing.length > 0) {
  fail(`minimumReleaseAgeExclude is missing the first-party scope: ${missing.join(', ')}`);
}

// Positive evidence that the check graded what it claims to protect (§1).
console.log(
  `✓ maturity gate armed at ${age} min (${age / 1440} days); ` +
    `minimumReleaseAgeExclude carries ${entries.length} permitted entr${entries.length === 1 ? 'y' : 'ies'}: ${entries.join(', ')}`,
);
