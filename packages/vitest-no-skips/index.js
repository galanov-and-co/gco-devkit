/**
 * A vitest reporter that fails the run when any test is skipped that is not on
 * an explicit allowlist.
 *
 * Why this exists: an authored/conditional skip (`it.skip`, `describe.skipIf`,
 * `it.todo`) passes green in vitest and reads as benign in the summary, so a
 * skip is indistinguishable from a healthy pass. A hook that throws (e.g. a
 * `beforeAll`) marks its tests "skipped" too — its file goes red, but the
 * misleading `N skipped` summary hides which tests never actually ran. This
 * reporter makes every skip either an explicit, greppable allowlist entry or a
 * failure — nothing silently in between.
 *
 * The detection logic is exported as pure functions (`globToRegExp`,
 * `isInvoluntary`, `findOffenders`) so it is unit-tested directly: a reporter
 * that has been neutered (drops `process.exitCode`, inverts the glob match,
 * breaks the classifier) is itself the silent-vacuous-guard class this gate
 * exists to kill, so the guard must guard itself.
 *
 * @import { TestCase, TestModule } from 'vitest/node';
 */

/**
 * @typedef {object} SkipAllowEntry
 * @property {string} file      Glob matched against the test's absolute module path.
 * @property {string} fullName  Glob matched against the test's `fullName`.
 */

/**
 * @typedef {object} NoUnexpectedSkipsOptions
 * @property {SkipAllowEntry[]} [allow]  Skips permitted only when BOTH globs match.
 */

/**
 * @typedef {object} Offender
 * @property {string} file
 * @property {string} fullName
 * @property {boolean} involuntary
 */

/**
 * Convert a minimal glob into an anchored RegExp. The only metacharacter is
 * `*` (and `**`), which means "any characters, including `/`". Test `fullName`s
 * legitimately contain `/` (e.g. `generates health/health.ts`), so a `*` must
 * be allowed to span it; the sole file glob used here is `**` / `/`-prefixed,
 * so the same greedy semantics are correct for paths too. Every other
 * character — notably `.` — is escaped, so it never acts as a regex wildcard.
 *
 * @param {string} glob
 * @returns {RegExp}
 */
export function globToRegExp(glob) {
  const literals = glob
    .split(/\*+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${literals.join('.*')}$`);
}

/**
 * Classify a skipped test as involuntary (a hook killed it) vs authored.
 *
 * A test is involuntary when it was authored to run (`mode` is `run`/`only`)
 * or an ancestor suite/module failed — the shape a throwing `beforeAll`
 * produces — as opposed to an authored `it.skip` / `describe.skipIf` /
 * `it.todo` (`mode` `skip`/`todo`).
 *
 * @param {TestCase} test
 * @returns {boolean}
 */
export function isInvoluntary(test) {
  const { mode } = test.options;
  if (mode === 'run' || mode === 'only') return true;
  if (test.module.state() === 'failed') return true;
  /** @type {any} */
  let node = test.parent;
  while (node && node.type === 'suite') {
    if (typeof node.state === 'function' && node.state() === 'failed') return true;
    node = node.parent;
  }
  return false;
}

/**
 * Collect every skipped test not permitted by the allowlist. An allowlist entry
 * matches only when BOTH its `file` glob (the test's module path) and its
 * `fullName` glob match — so a future, un-gated skip added to an allowlisted
 * file still surfaces (dual-key), instead of being silently permitted.
 *
 * @param {ReadonlyArray<TestModule>} testModules
 * @param {SkipAllowEntry[]} [allow]
 * @returns {Offender[]}
 */
export function findOffenders(testModules, allow = []) {
  const compiled = allow.map((entry) => ({
    file: globToRegExp(entry.file),
    fullName: globToRegExp(entry.fullName),
  }));

  /** @type {Offender[]} */
  const offenders = [];
  for (const mod of testModules) {
    for (const test of mod.children.allTests('skipped')) {
      const file = test.module.moduleId;
      const fullName = test.fullName;
      const allowed = compiled.some(
        (a) => a.file.test(file) && a.fullName.test(fullName),
      );
      if (allowed) continue;
      offenders.push({ file, fullName, involuntary: isInvoluntary(test) });
    }
  }
  return offenders;
}

/**
 * Build the human-readable failure message naming each offender.
 *
 * @param {Offender[]} offenders
 * @returns {string}
 */
export function formatOffenders(offenders) {
  const lines = [
    '',
    `✖ vitest-no-skips: ${offenders.length} unexpected skipped test(s) (not on the allowlist):`,
  ];
  for (const offender of offenders) {
    const kind = offender.involuntary
      ? 'involuntary — a hook (e.g. beforeAll) likely threw, so these tests never ran'
      : 'authored skip (it.skip / describe.skipIf / it.todo)';
    lines.push(`  • ${offender.fullName}`);
    lines.push(`      ${offender.file}`);
    lines.push(`      ${kind}`);
  }
  lines.push(
    '',
    'A skipped test proves nothing. Fix it, or — for a deliberate, documented',
    "env-gated skip — add a { file, fullName } entry to this reporter's `allow`",
    'list in the vitest config (both globs must match).',
    '',
  );
  return lines.join('\n');
}

/**
 * @implements {import('vitest/node').Reporter}
 */
export class NoUnexpectedSkips {
  /**
   * @param {NoUnexpectedSkipsOptions} [options]
   */
  constructor(options = {}) {
    /** @type {SkipAllowEntry[]} */
    this._allow = options.allow ?? [];
  }

  /**
   * @param {ReadonlyArray<TestModule>} testModules
   * @returns {void}
   */
  onTestRunEnd(testModules) {
    const offenders = findOffenders(testModules, this._allow);
    if (offenders.length === 0) return;

    // eslint-disable-next-line no-console
    console.error(formatOffenders(offenders));
    process.exitCode = 1;
  }
}
