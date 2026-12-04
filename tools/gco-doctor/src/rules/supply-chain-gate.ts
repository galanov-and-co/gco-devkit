import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { ProjectManifest } from '../manifest.js';
import type { Rule, RuleResult } from '../types.js';
import { expoBearingCatalogs } from './expo-notifier.js';

/**
 * supply-chain-gate — the CI half of the dependency-maturity guard.
 *
 * WHY IT LIVES HERE. `scripts/check-maturity-gate.mjs` is wired only into a project's
 * root `quality:local`, which NO CI JOB INVOKES. The portfolio's central supply-chain
 * control was therefore enforced nowhere: a re-added `@expo/*` exemption passed every
 * gate in existence. `checks / Project Standards Check` — this binary — is a REQUIRED
 * check in the repositories that carry the gate, so the guard rides a check that already
 * runs on every pull request. The `.mjs` script STAYS in each project as the
 * developer-local half; this rule is the CI half, and the two grade the same file the
 * same way on purpose.
 *
 * THREE-STATE APPLICABILITY, so the rule ships zero new failures in repositories that
 * never adopted the gate:
 *
 *   | the manifest declares a `mobile` component     | full assertions, including the
 *   |                                                | strict exclude-contents check
 *   | no mobile component, `minimumReleaseAge` (or   | assertions 1-3 and 5 only: assert
 *   | an exclude) declared                           | the gate is ARMED, then stop
 *   | neither                                        | one `warn` naming tech-stack.md §4
 *   | no `.gco.spec.json`                            | the rule never runs — `readManifest`
 *   |                                                | fails first and the CLI exits
 *
 * ASSERTION 4 IS MOBILE-SCOPED, AND THAT SCOPING IS LOAD-BEARING. The strict
 * exclude-contents check enforces `portfolio/rules/mobile/security.md` §5 — the
 * first-party scope, plus the dated security exemptions the project's own
 * `scripts/check-maturity-gate.mjs` lists (see {@link readDated}) —
 * which does not reach a non-mobile repository;
 * `portfolio/rules/tech-stack.md` §4, the portfolio-wide rule that DOES reach it, states
 * no such constraint. Worse, `checks / Project Standards Check` is required in gco-iam
 * with no bypass actors, and the sanctioned emergency-security exemption
 * (`20260814-dependency-cooldown-emergency-bump`) adds a version-pinned
 * `# gco-emergency:` exclude entry there. An unscoped strict assertion would make that
 * sanctioned waiver unmergeable behind a required check — and because this package ships
 * over npm, recovery would need a new MAJOR published and merged: weeks, during an
 * emergency. It is deliberately NOT solved by teaching this rule to skip entries carrying
 * the marker: a marker no validator checks is exactly the ungoverned waiver the gate
 * exists to eliminate. Until `20260814` lands marker acceptance together with the marker
 * grammar, the marker has no meaning here.
 *
 * FAIL-CLOSED (`portfolio/rules/devops/security-scanning.md` §1). Every unreadable,
 * empty, duplicated-key or unparseable path is reported as a run that DID NOT HAPPEN,
 * never as a clean result. The one place that reads the other way is a workspace file
 * that is absent in a repository with no mobile component: there is no pnpm workspace, so
 * there is no gate to establish, and that is the ungated `warn` state rather than a
 * could-not-run.
 *
 * DEPENDENCY-FREE PARSING, ON PURPOSE — the same trade the `expo-notifier` rule makes.
 * `gco-doctor` declares exactly one runtime dependency and this reader must agree,
 * message for message, with a `.mjs` script that has none.
 */

/** The standing entry permitted in `minimumReleaseAgeExclude` (mobile/security.md §5). */
export const PERMITTED = ['@galanov-and-co/*'];

/** 7 days, in minutes — the portfolio-wide cooldown floor (tech-stack.md §4). */
export const MINIMUM_RELEASE_AGE = 10080;

/** The file this rule grades, relative to the project root. */
const WORKSPACE = 'pnpm-workspace.yaml';

/**
 * The project's developer-local gate, relative to the project root. Its `TEMPORARY` list is
 * the ONE place a dated security exemption is declared; this rule reads it rather than
 * keeping a second copy, so the two gates cannot disagree about which entries are admitted.
 */
export const GATE_SCRIPT = 'scripts/check-maturity-gate.mjs';

/**
 * The could-not-run prefix. It is asserted verbatim by the unit tests and by the plan:
 * a reader scanning CI output has to be able to tell a gate that FOUND a violation from
 * one that never graded anything at all.
 */
const DID_NOT_RUN = 'supply-chain gate check DID NOT RUN:';

/**
 * Strip a YAML inline comment from a scalar, or return `null` when the scalar is
 * MALFORMED and no value can be established from it.
 *
 * A `#` opens a comment only at the start of a token or after whitespace, and never
 * inside quotes — so `'@scope/*'  # note` is the value `'@scope/*'`, while a `#` with no
 * leading space is part of the value. Getting this wrong is not cosmetic: an un-stripped
 * comment rides into the entry value, the entry then fails to match the permitted list,
 * and a correctly-written file is reported as a SECURITY VIOLATION rather than as the
 * parse problem it is. That was one of the three defects folded in while porting.
 *
 * THE MALFORMED SHAPES RETURN `null` RATHER THAN THE RAW VALUE, which is the same defect
 * one level down. Handing the caller a string it cannot have established makes it either
 * name an ungoverned exemption it never read, or — for `'@galanov-and-co/*` with no
 * closing quote — strip the stray quote and MATCH the permitted entry, passing a line it
 * never read. The bare branch refuses to begin or end on a quote for exactly that reason:
 * without its second half it is a silent catch-all for every quoted shape that failed to
 * OPEN. No entry this gate grades contains a quote, so erring loud is the deliberate
 * trade.
 */
export function stripInlineComment(value: string): string | null {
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

/** 1-based line number of a character offset, for `file:line` in the report. */
function lineAt(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

function offsetOf(match: RegExpMatchArray): number {
  return match.index ?? 0;
}

function issue(message: string, action: string, line?: number, file = WORKSPACE): RuleResult {
  return {
    resource: 'project',
    file,
    ...(line === undefined ? {} : { line }),
    message,
    action,
    severity: 'error',
  };
}

function didNotRun(detail: string, action: string, line?: number, file = WORKSPACE): RuleResult {
  return issue(`${DID_NOT_RUN} ${detail}`, action, line, file);
}

/**
 * The third state: no mobile component, no gate, no exclude. A `warn`, so the exit
 * status of every repository that never adopted the cooldown is unchanged.
 */
function ungated(): RuleResult {
  return {
    resource: 'project',
    file: WORKSPACE,
    message:
      'No `minimumReleaseAge` declared — this repository resolves dependencies with no ' +
      'supply-chain cooldown, so a package published minutes ago can enter the tree',
    action:
      `Declare \`minimumReleaseAge: ${MINIMUM_RELEASE_AGE}\` (7 days) in ${WORKSPACE}, then ` +
      `\`minimumReleaseAgeExclude:\` with the first-party scope as an indented block item — ` +
      `\`- '${PERMITTED.join("'\`, \`- '")}'\`. NOT the flow form \`[...]\`: this rule's reader ` +
      'refuses flow sequences, so the inline spelling this text used to suggest produced a ' +
      'file the very next run reported as unparseable. See portfolio/rules/tech-stack.md §4.',
    severity: 'warn',
  };
}

/**
 * Positive evidence that the check graded what it claims to protect
 * (`security-scanning.md` §1: assert paths scanned, not a zero exit alone).
 *
 * It goes to stdout rather than into a `RuleResult`, because a `RuleResult` is an ISSUE —
 * the runner counts it and the summary reports it. There is no "note" channel, and
 * inventing one to carry a single line would change the shape every other rule returns.
 */
function emitEvidence(line: string): void {
  console.log(line);
}

type ExcludeRead = { ok: true; entries: string[] } | { ok: false; problem: RuleResult };

/**
 * Read `minimumReleaseAgeExclude:` and its indented `- entry` items.
 *
 * Blank lines and INDENTED comments are skipped; a non-indented line ends the block. A
 * COMMENT AT COLUMN 0 IS NEITHER, AND IT IS REFUSED RATHER THAN GUESSED. Real YAML does
 * not let a comment end anything at any column, so "a non-indented line ends the block,
 * comments included" would silently drop every entry after such a comment — and an
 * `@expo/*` exemption hidden behind one would pass green. Skipping it instead makes the
 * block's extent depend on a line whose indentation carries no meaning. Neither is
 * acceptable in a gate, so a column-0 comment is remembered and a block that CONTINUES
 * after one is a could-not-run naming the line. Nothing is read past it and nothing is
 * dropped behind it.
 */
function readExclude(source: string, matches: RegExpMatchArray[]): ExcludeRead {
  const first = matches[0];
  if (first === undefined) {
    return {
      ok: false,
      problem: didNotRun(
        'no top-level `minimumReleaseAgeExclude` key — expected the first-party scope to be listed',
        `Add \`minimumReleaseAgeExclude:\` to ${WORKSPACE} listing \`${PERMITTED.join(', ')}\` and nothing else.`,
      ),
    };
  }
  // The SAME duplicate guard the age key carries, and this is the key that needs it more:
  // this one carries the security waiver, so a second key is the one place a re-added
  // exemption could hide from this reader. The key is matched GENERALLY and its value
  // validated separately — a pattern anchored on the block spelling alone does not count
  // an inline second key (`minimumReleaseAgeExclude: ['@expo/*']`) at all.
  if (matches.length > 1) {
    return {
      ok: false,
      problem: didNotRun(
        `${matches.length} top-level \`minimumReleaseAgeExclude\` keys — pnpm cannot load this file. ` +
          `Values found: ${matches.map((m) => JSON.stringify(m[1])).join(', ')}`,
        'pnpm refuses a file with duplicate map keys, so there is no effective exemption list to ' +
          'grade. Remove the duplicates.',
        lineAt(source, offsetOf(matches[1]!)),
      ),
    };
  }

  const startLine = lineAt(source, offsetOf(first));
  const inline = stripInlineComment(first[1] ?? '');
  if (inline === null) {
    return {
      ok: false,
      problem: didNotRun(
        `\`minimumReleaseAgeExclude\` does not read as a YAML scalar: ${JSON.stringify(first[1])}`,
        'Fix the line: the quoted value is unterminated, is followed by something that is not a ' +
          'comment, or is a bare value carrying a stray quote at one end.',
        startLine,
      ),
    };
  }
  // The block form carries nothing after the colon but a comment. Anything else is a flow
  // sequence this reader does not parse, and reading zero entries out of it would report
  // "no exemptions" for a file that plainly lists several.
  if (inline !== '') {
    return {
      ok: false,
      problem: didNotRun(
        `\`minimumReleaseAgeExclude\` carries an inline value: ${JSON.stringify(inline)}`,
        'This check reads the BLOCK form only (`key:` then indented `- entry` lines). It will not ' +
          'guess at a flow sequence, and it will not report an empty exemption list for a file ' +
          'that plainly has one. Rewrite it in block form.',
        startLine,
      ),
    };
  }

  const entries: string[] = [];
  let dedentedComment: string | null = null;
  const consumed = offsetOf(first) + (first[0]?.length ?? 0);
  const rest = source.slice(consumed).split('\n');
  let lineNumber = startLine;
  for (const line of rest) {
    lineNumber += 1;
    if (line.trim() === '') continue; // a blank line does not end a YAML block
    const comment = line.trimStart().startsWith('#');
    if (!/^[ \t]/.test(line)) {
      if (!comment) break; // a real dedent to column 0 ends the block
      dedentedComment = line;
      continue;
    }
    if (dedentedComment !== null) {
      return {
        ok: false,
        problem: didNotRun(
          `minimumReleaseAgeExclude continues after a comment at column 0. The comment: ` +
            `${JSON.stringify(dedentedComment)}; the line after it: ${JSON.stringify(line)}`,
          'YAML keeps the block open across that comment, so this reader would have to as well — ' +
            "and then the block's extent depends on a line whose column means nothing. Indent the " +
            'comment to the block, or move it below the block. This check refuses to guess.',
          lineNumber,
        ),
      };
    }
    if (comment) continue;
    const item = /^[ \t]+-[ \t]+(.*?)[ \t]*$/.exec(line);
    if (item === null) {
      return {
        ok: false,
        problem: didNotRun(
          `unparseable line in minimumReleaseAgeExclude: ${JSON.stringify(line)}`,
          'Write each exemption as an indented `- \'<entry>\'` item.',
          lineNumber,
        ),
      };
    }
    const scalar = stripInlineComment(item[1] ?? '');
    if (scalar === null) {
      return {
        ok: false,
        problem: didNotRun(
          `unreadable entry in minimumReleaseAgeExclude: ${JSON.stringify(line)}`,
          'Its quoted scalar is unterminated, is followed by something that is not a comment, or ' +
            'is a bare value carrying a stray quote at one end. That is a MALFORMED ENTRY, not an ' +
            'ungoverned exemption: this check reports the line it could not read rather than ' +
            'naming a security violation it never established.',
          lineNumber,
        ),
      };
    }
    if (scalar === '') {
      return {
        ok: false,
        problem: didNotRun(
          `empty entry in minimumReleaseAgeExclude: ${JSON.stringify(line)}`,
          'Remove the empty item or give it a value.',
          lineNumber,
        ),
      };
    }
    entries.push(scalar.replace(/^['"]|['"]$/g, ''));
  }

  if (entries.length === 0) {
    return {
      ok: false,
      problem: didNotRun(
        'minimumReleaseAgeExclude parsed to zero entries — expected the first-party scope',
        `List \`${PERMITTED.join(', ')}\` under \`minimumReleaseAgeExclude:\` as an indented \`- '<entry>'\` item.`,
        startLine,
      ),
    };
  }
  return { ok: true, entries };
}

/** One dated security exemption: an exact `name@version` and the instant it clears the window. */
interface DatedRow {
  entry: string;
  instant: string;
  clears: number;
  line: number;
}

/** What `run` found at {@link GATE_SCRIPT}: its text, nothing, or a read error. */
type ScriptSource =
  { kind: 'source'; text: string } | { kind: 'absent' } | { kind: 'error'; message: string };

type DatedRead = { ok: true; rows: DatedRow[] } | { ok: false; problem: RuleResult };

/** An exact `name@version`: an optional scope, a name, and a full semver with no range operator. */
const EXACT_ENTRY =
  /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** `  ['<name>@<version>', Date.parse('<instant>')],` with an optional trailing `//` comment. */
const DATED_ROW =
  /^[ \t]+\[(['"])([^'"]*)\1,[ \t]*Date\.parse\((['"])([^'"]*)\3\)\],?[ \t]*(?:\/\/.*)?$/;

/**
 * Read the dated security exemptions from the project's own {@link GATE_SCRIPT}.
 *
 * The script's `TEMPORARY` array is the list `check-maturity-gate.mjs` admits from, so it is
 * the list this rule admits from too: a second copy here would be a second place to forget.
 * It is read ONLY when the exclude carries an exact `name@version` beyond {@link PERMITTED}
 * — `pending` names those entries; anything else beyond it is refused unread. A first-party-only exclude needs no dated list, so it passes whatever
 * the script holds or lacks: a script scaffolded before the list existed, or one still in an
 * older shape, keeps the result it had. Once an entry needs admitting, the reading is exact:
 * a missing script, a missing `TEMPORARY`, or any shape this strict reader does not know is
 * a could-not-run, never a pass and never an empty list. Reading zero rows out of a block
 * that holds some would turn every listed exemption into a finding the reader never
 * established, and reading rows out of a shape it does not know would admit entries on a
 * guess.
 *
 * Accepted forms, and only these: `const TEMPORARY = [];` on one line, or
 * `const TEMPORARY = [` then one row per line —
 * `['<name>@<exact version>', Date.parse('<ISO instant>')],` — with blank lines and `//`
 * comment lines between rows, closed by `];` at column 0.
 */
export function readDated(script: ScriptSource, pending: string[]): DatedRead {
  const blocked = ` Until it reads, ${pending.map((entry) => `\`${entry}\``).join(', ')} cannot be admitted.`;
  const fail = (detail: string, action: string, line?: number): DatedRead => ({
    ok: false,
    problem: didNotRun(detail, action + blocked, line, GATE_SCRIPT),
  });
  const shape =
    "`const TEMPORARY = [` then one `['<name>@<exact version>', Date.parse('<ISO instant>')],` " +
    'row per line, closed by `];` — or `const TEMPORARY = [];`';
  if (script.kind === 'absent') {
    return fail(
      `${GATE_SCRIPT} is missing, so there is no dated list to admit an exclude entry from`,
      `Restore ${GATE_SCRIPT} with the dated security exemptions declared as ${shape}, as the ` +
        'create-gco-app template does, or remove the entry.',
    );
  }
  if (script.kind === 'error') {
    return fail(
      `cannot read ${GATE_SCRIPT} — ${script.message}`,
      `Make ${GATE_SCRIPT} readable, its dated security exemptions declared as ${shape}. Its ` +
        '`TEMPORARY` list decides which dated security exemptions are admitted.',
    );
  }

  const lines = script.text.replace(/\r\n/g, '\n').split('\n');
  const declarations = lines.flatMap((line, index) =>
    /^const TEMPORARY\b/.test(line) ? [index] : [],
  );
  const [start] = declarations;
  if (start === undefined || declarations.length > 1) {
    return fail(
      `${GATE_SCRIPT} carries ${declarations.length} top-level \`const TEMPORARY\` declarations — expected exactly one`,
      `Declare the dated security exemptions once, as ${shape}, as the create-gco-app template does.`,
      declarations[1] === undefined ? undefined : declarations[1] + 1,
    );
  }
  const head = lines[start] ?? '';
  if (/^const TEMPORARY = \[\];[ \t]*$/.test(head)) return { ok: true, rows: [] };
  if (!/^const TEMPORARY = \[[ \t]*$/.test(head)) {
    return fail(
      `the \`TEMPORARY\` declaration in ${GATE_SCRIPT} is not in the form this check reads: ${JSON.stringify(head)}`,
      `Write it as ${shape}, as the create-gco-app template does.`,
      start + 1,
    );
  }

  const rows: DatedRow[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (/^\];[ \t]*$/.test(line)) return { ok: true, rows };
    if (line.trim() === '' || line.trimStart().startsWith('//')) continue;
    const row = DATED_ROW.exec(line);
    const entry = row?.[2] ?? '';
    if (row === null || !EXACT_ENTRY.test(entry)) {
      return fail(
        `unreadable row in the \`TEMPORARY\` list of ${GATE_SCRIPT}: ${JSON.stringify(line)}`,
        `Write each dated security exemption as \`['<name>@<exact version>', Date.parse('<ISO instant>')],\`: ` +
          'an exact version, never a range or a glob. This check reports the row it could not read ' +
          'rather than guessing which exemption it declares.',
        index + 1,
      );
    }
    const instant = row[4] ?? '';
    rows.push({ entry, instant, clears: Date.parse(instant), line: index + 1 });
  }
  return fail(
    `the \`TEMPORARY\` list in ${GATE_SCRIPT} is never closed`,
    `Close the array with \`];\` at column 0, so the list reads as ${shape}.`,
    start + 1,
  );
}

/**
 * Grade a workspace file that was read successfully.
 *
 * `policesExclude` is NOT `hasMobile`, and the difference is the whole of gco-devkit#320's
 * first Must Fix. The manifest does not control `pnpm-workspace.yaml`: pnpm honours
 * `minimumReleaseAgeExclude` whatever `.gco.spec.json` says, so keying the exclude-contents
 * check on a declared `mobile` component let a workspace keep `@expo/*`, `expo-*` and
 * `react-native` exempt simply by declaring its component as a worker. Measured: identical
 * workspace files, only the manifest differing, gave exit 1 naming all three with a mobile
 * component and exit 0 with a worker one — while the exemptions were live in both trees.
 *
 * It was also an internal contradiction. `expo-notifier` keys on `catalogs.<name>.expo`, so
 * the same second tree had one rule demanding a scheduled SDK notifier while this one
 * declined to police the SDK's own exemption list. Both rules now answer "is this an Expo
 * project?" with ONE detector — {@link expoBearingCatalogs}, imported rather than
 * re-implemented — so they cannot drift apart again.
 */
function grade(source: string, script: ScriptSource, hasMobile: boolean): RuleResult[] {
  // A named catalog pinning `expo` is a stronger signal than the manifest, because it is
  // the file the exemption actually lives in.
  const hasExpoCatalog = expoBearingCatalogs(source).length > 0;
  const policesExclude = hasMobile || hasExpoCatalog;
  // `minimumReleaseAge: <value>` — a top-level scalar. Match the KEY generally and
  // validate the VALUE separately: a value-shaped regex cannot tell "absent" from
  // "present but wrong", and those need different messages and different fixes. It is
  // also what makes the string-form duration reachable at all — a `(\d+)` pattern reports
  // `"10 years"` as "not armed at all", which is the wrong problem.
  const ageMatches = [...source.matchAll(/^minimumReleaseAge:[ \t]*(.*?)[ \t]*$/gm)];
  const excludeMatches = [...source.matchAll(/^minimumReleaseAgeExclude:[ \t]*(.*?)[ \t]*$/gm)];

  // Applicability, decided before any assertion: a repository with no mobile component
  // that declares neither half of the gate has not adopted it, and this rule must not
  // change its exit status.
  if (!hasMobile && ageMatches.length === 0 && excludeMatches.length === 0) return [ungated()];

  // 1. Unreadable, empty or unparseable → the run did not happen. (An EMPTY file declares
  //    nothing, so a non-mobile repository has already been answered above as ungated;
  //    reaching here means a mobile component whose gate cannot be established.)
  if (source.trim() === '') {
    return [
      didNotRun(
        `${WORKSPACE} is empty`,
        `Restore the workspace file: a mobile project declares the cooldown gate in ${WORKSPACE}.`,
      ),
    ];
  }

  // 2. An exclude present with NO `minimumReleaseAge`. Not mobile-scoped: an exemption
  //    list under no gate is inert wherever it is written, and it reads to every future
  //    maintainer as if packages were being deliberately exempted from a cooldown that
  //    does not exist.
  if (ageMatches.length === 0) {
    const firstExclude = excludeMatches[0];
    if (firstExclude !== undefined) {
      return [
        issue(
          '`minimumReleaseAgeExclude` is declared with no `minimumReleaseAge` — the exclude is ' +
            'INERT. Nothing is gated, so nothing is being exempted, and the list reads as ' +
            'mitigation that is not running',
          `Declare \`minimumReleaseAge: ${MINIMUM_RELEASE_AGE}\` (7 days) alongside it, or delete the ` +
            'exclude list. See portfolio/rules/tech-stack.md §4.',
          lineAt(source, offsetOf(firstExclude)),
        ),
      ];
    }
    return [
      issue(
        'no top-level `minimumReleaseAge` key — the cooldown gate is not armed at all',
        `Declare \`minimumReleaseAge: ${MINIMUM_RELEASE_AGE}\` (7 days) in ${WORKSPACE}. ` +
          'See portfolio/rules/tech-stack.md §4.',
      ),
    ];
  }

  // 3. The gate's value.
  const first = ageMatches[0] as RegExpMatchArray;
  // A duplicated key is not a style problem, and it is not a last-wins ambiguity either:
  // `pnpm install` REFUSES a workspace carrying duplicate map keys (pnpm 11.15.1 exits 1
  // with `[ERROR] duplicated mapping key`). The file does not load, so there is no
  // effective value and grading any copy would report on a configuration that does not
  // exist. That is a could-not-run, not a finding — and a first-match-wins reader would
  // have quietly graded the wrong copy.
  if (ageMatches.length > 1) {
    return [
      didNotRun(
        `${ageMatches.length} top-level \`minimumReleaseAge\` keys — pnpm cannot load this file. ` +
          `Values found: ${ageMatches.map((m) => JSON.stringify(m[1])).join(', ')}`,
        'pnpm refuses a file with duplicate map keys, so there is no effective value to grade. ' +
          'Remove the duplicates.',
        lineAt(source, offsetOf(ageMatches[1] as RegExpMatchArray)),
      ),
    ];
  }
  const ageLine = lineAt(source, offsetOf(first));
  const rawAge = stripInlineComment(first[1] ?? '');
  if (rawAge === null) {
    return [
      didNotRun(
        `\`minimumReleaseAge\` does not read as a YAML scalar: ${JSON.stringify(first[1])}`,
        'The quoted value is unterminated, is followed by something that is not a comment, or is ' +
          'a bare value carrying a stray quote at one end, so this check cannot establish what ' +
          'pnpm honours. That is a MALFORMED ENTRY — fix the line.',
        ageLine,
      ),
    ];
  }
  // Duration STRINGS are the dangerous case, and they are not equivalent to each other:
  // pnpm honours `"7 days"` but SILENTLY IGNORES `"10 years"` — the gate then goes off
  // entirely while the file still reads as if it were armed. Only the integer-minutes
  // form is safe, so refuse strings rather than parsing them. Do NOT loosen the pattern
  // above to accept them.
  if (!/^\d+$/.test(rawAge)) {
    return [
      issue(
        `\`minimumReleaseAge\` is \`${rawAge}\`, which is not integer minutes. The gate may or may ` +
          'not be armed — pnpm honours some duration strings ("7 days") and SILENTLY IGNORES ' +
          'others ("10 years"), which disables the cooldown completely while this file still ' +
          'looks armed',
        `Use integer minutes: ${MINIMUM_RELEASE_AGE} for 7 days.`,
        ageLine,
      ),
    ];
  }
  const age = Number(rawAge);
  if (age < MINIMUM_RELEASE_AGE) {
    return [
      issue(
        `minimumReleaseAge is ${age} min; the floor is ${MINIMUM_RELEASE_AGE} min (7 days)`,
        `Raise it to at least ${MINIMUM_RELEASE_AGE}. See portfolio/rules/tech-stack.md §4.`,
        ageLine,
      ),
    ];
  }

  // Not an Expo project: the gate is ARMED and that is the whole of the check here. The
  // exclude's CONTENTS are deliberately not policed — see the header. THE SCOPING IS STILL
  // LOAD-BEARING after the widening: `checks / Project Standards Check` is required in
  // gco-iam, whose `pnpm-workspace.yaml` declares no `catalogs:` key at all, so the
  // sanctioned version-pinned `# gco-emergency:` waiver the 20260814 plan adds there stays
  // out of scope — which is the reason this branch exists.
  if (!policesExclude) {
    emitEvidence(
      `✓ supply-chain gate armed at ${age} min (${age / 1440} days); ` +
        'minimumReleaseAgeExclude contents not policed — no mobile component in .gco.spec.json ' +
        'and no named catalog pinning `expo` (mobile/security.md §5 does not reach this ' +
        'repository)',
    );
    return [];
  }

  // 4. Expo projects only — the exclude's contents.
  const read = readExclude(source, excludeMatches);
  if (!read.ok) return [read.problem];
  const { entries } = read;

  if (new Set(entries).size !== entries.length) {
    return [
      issue(
        'minimumReleaseAgeExclude contains duplicate entries',
        'Remove repeated entries so each exemption is declared once.',
        lineAt(source, offsetOf(excludeMatches[0] as RegExpMatchArray)),
      ),
    ];
  }

  const excludeLine = lineAt(source, offsetOf(excludeMatches[0] as RegExpMatchArray));
  const beyond = (extra: string[]): RuleResult[] => [
    issue(
      `minimumReleaseAgeExclude carries ${extra.length} entr${extra.length === 1 ? 'y' : 'ies'} ` +
        `beyond the first-party scope: ${extra.map((entry) => `\`${entry}\``).join(', ')}. ` +
        `Each one exempts a package from the ${MINIMUM_RELEASE_AGE}-minute supply-chain cooldown`,
      'Remove them. The Expo family is deliberately NOT exempt: adopt an SDK only once it is ' +
        '>= 8 days old, at which point its whole blessed closure is mature and needs no ' +
        'exemption. Widening this list is a security waiver governed by ' +
        'portfolio/rules/mobile/security.md §5; the one other form it admits is a dated security ' +
        `exemption (portfolio/rules/tech-stack.md §4), an exact \`name@version\` listed with its ` +
        `removal instant in \`TEMPORARY\` in ${GATE_SCRIPT}. If you arrived here from ` +
        'ERR_PNPM_NO_MATURE_MATCHING_VERSION, it has two causes, and widening this list fixes ' +
        'neither: an exact catalog pin whose target is younger than the gate, fixed by lowering ' +
        'that pin (the `expo` target among them); or an exact-pinned transitive child still ' +
        'inside its release window, fixed by re-running the install once that window has ' +
        'passed, never by changing the catalog.',
      excludeLine,
    ),
  ];

  // An entry that is not an exact `name@version` — a glob, a bare name, a range — can never
  // be a dated exemption, whatever the script holds, so it is refused without reading the
  // script. Only an exact entry needs the dated list, and only then is it read (see
  // {@link readDated}): a first-party-only exclude passes whatever the script holds or lacks.
  const pending = entries.filter((entry) => !PERMITTED.includes(entry));
  const undatable = pending.filter((entry) => !EXACT_ENTRY.test(entry));
  if (undatable.length > 0) return beyond(undatable);
  const dated: DatedRead =
    pending.length === 0 ? { ok: true, rows: [] } : readDated(script, pending);
  if (!dated.ok) return [dated.problem];

  // Admit a listed entry only while `now` is provably before its instant. A missing, mistyped
  // or non-ISO instant parses to NaN, and `now >= NaN` is false: graded that way, such an
  // entry would never mature and its exemption would stand forever. So a non-finite instant
  // is a could-not-run, exactly as the template's script exits 2 on one.
  const unparsed = dated.rows.filter((row) => !Number.isFinite(row.clears));
  if (unparsed.length > 0) {
    return [
      didNotRun(
        `unparseable removal instant for: ${unparsed.map((row) => `${row.entry} (${JSON.stringify(row.instant)})`).join(', ')}`,
        "Give each dated security exemption an ISO instant `Date.parse` reads, e.g. `Date.parse('2026-01-31T00:00:00Z')`.",
        unparsed[0]?.line,
        GATE_SCRIPT,
      ),
    ];
  }
  const now = Date.now();
  const matured = dated.rows.filter((row) => entries.includes(row.entry) && !(now < row.clears));
  if (matured.length > 0) {
    return [
      issue(
        'dated security exemption past its removal instant: ' +
          matured
            .map((row) => `\`${row.entry}\` (cleared ${new Date(row.clears).toISOString()})`)
            .join(', '),
        `Delete it from both \`TEMPORARY\` in ${GATE_SCRIPT} and \`minimumReleaseAgeExclude\` in ${WORKSPACE}: ` +
          'the released version has cleared the window, so the gate now admits it on its own.',
        excludeLine,
      ),
    ];
  }

  const admitted = new Set(dated.rows.map((row) => row.entry));
  const extra = pending.filter((entry) => !admitted.has(entry));
  const missing = PERMITTED.filter((entry) => !entries.includes(entry));

  if (extra.length > 0) return beyond(extra);
  if (missing.length > 0) {
    return [
      issue(
        `minimumReleaseAgeExclude is missing the first-party scope: ${missing.join(', ')}`,
        'First-party packages publish to a private registry and are consumed the day they are ' +
          `cut — gating them would gate the very releases this repository upgrades to. Add ${missing.join(', ')}.`,
        excludeLine,
      ),
    ];
  }

  // 5. Positive evidence — the armed value AND the permitted entry, NAMED, not counted. A
  //    count alone cannot tell `@galanov-and-co/*` from `@expo/*`, so it is not evidence.
  emitEvidence(
    `✓ supply-chain gate armed at ${age} min (${age / 1440} days); ` +
      `minimumReleaseAgeExclude carries exactly ${entries.length} permitted ` +
      `entr${entries.length === 1 ? 'y' : 'ies'}: ${entries.join(', ')}`,
  );
  return [];
}

/** Read {@link GATE_SCRIPT}, telling an absent script (no dated list) from an unreadable one. */
async function readScript(projectRoot: string): Promise<ScriptSource> {
  try {
    return { kind: 'source', text: await readFile(path.join(projectRoot, GATE_SCRIPT), 'utf-8') };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' };
    return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
  }
}

export const supplyChainGateRule: Rule = {
  name: 'supply-chain-gate',
  async run(projectRoot: string, manifest: ProjectManifest): Promise<RuleResult[]> {
    const hasMobile = manifest.spec.components.some((component) => component.type === 'mobile');
    const workspaceFile = path.join(projectRoot, WORKSPACE);

    let source: string;
    try {
      source = await readFile(workspaceFile, 'utf-8');
    } catch (error) {
      // ABSENT is not the same as UNREADABLE. No pnpm workspace at all means no gate to
      // establish, which is the ungated `warn` state — a Go-only or Terraform-only
      // repository must not be reddened by a pnpm rule. A mobile component without a
      // workspace file, and any other read error, IS a could-not-run: the file exists (or
      // must) and this check cannot say what it holds.
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' && !hasMobile) return [ungated()];
      return [
        didNotRun(
          `cannot read ${WORKSPACE} — ${error instanceof Error ? error.message : String(error)}`,
          `Restore ${WORKSPACE} and make it readable. This check reports what it could not read ` +
            'rather than a clean result it never established (security-scanning.md §1).',
        ),
      ];
    }

    // CRLF is normalised once, here, rather than tolerated per-regex. Every line pattern
    // anchors on `[ \t]*$` and `.` does not match a carriage return, so on a Windows
    // checkout a perfectly valid `  - '@galanov-and-co/*'` would read as unparseable — a
    // could-not-run on a file that is not merely readable but correct. `\r` carries no
    // YAML meaning, so refusing it is refusing a spelling, not refusing an ambiguity.
    return grade(source.replace(/\r\n/g, '\n'), await readScript(projectRoot), hasMobile);
  },
};
