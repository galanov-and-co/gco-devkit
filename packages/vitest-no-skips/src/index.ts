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
 * The vitest test-model shapes the code reads are declared here as small local
 * structural interfaces (`TestModuleNode`, `TestCaseNode`, `SuiteNode`) rather
 * than imported from `vitest/node`. This is deliberate — see `onTestRunEnd`:
 * baking a specific vitest peer's nominal `TestModule` into this package's
 * public types would clash with a consumer that resolves a different peer.
 */

/** A skip is permitted only when BOTH globs of an allowlist entry match. */
export interface SkipAllowEntry {
  /** Glob matched against the test's absolute module path. `*` spans `/`. */
  file: string;
  /** Glob matched against the test's `fullName`. `*` spans `/`. */
  fullName: string;
}

export interface NoUnexpectedSkipsOptions {
  /** Skips permitted only when BOTH the `file` and `fullName` globs match. */
  allow?: SkipAllowEntry[];
}

export interface Offender {
  file: string;
  fullName: string;
  involuntary: boolean;
}

/**
 * A suite (or module) node on a test's ancestor chain — only `type`, the
 * optional `state()` reader, and the `parent` link are read.
 */
export interface SuiteNode {
  readonly type: string;
  state?(): string;
  readonly parent?: SuiteNode;
}

/** A test module — only its id, run state, and skipped-test iterator are read. */
export interface TestModuleNode {
  readonly moduleId: string;
  state(): string;
  readonly children: { allTests(filter: 'skipped'): Iterable<TestCaseNode> };
}

/** A single test case — only the fields the classifier and collector read. */
export interface TestCaseNode {
  readonly fullName: string;
  readonly options: { readonly mode: string };
  readonly module: TestModuleNode;
  readonly parent: SuiteNode;
}

/**
 * Convert a minimal glob into an anchored RegExp. The only metacharacter is
 * `*` (and `**`), which means "any characters, including `/`". Test `fullName`s
 * legitimately contain `/` (e.g. `generates health/health.ts`), so a `*` must
 * be allowed to span it; the sole file glob used here is `**` / `/`-prefixed,
 * so the same greedy semantics are correct for paths too. Every other
 * character — notably `.` — is escaped, so it never acts as a regex wildcard.
 */
export function globToRegExp(glob: string): RegExp {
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
 */
export function isInvoluntary(test: TestCaseNode): boolean {
  const { mode } = test.options;
  if (mode === 'run' || mode === 'only') return true;
  if (test.module.state() === 'failed') return true;
  let node: SuiteNode | undefined = test.parent;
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
 */
export function findOffenders(
  testModules: readonly TestModuleNode[],
  allow: SkipAllowEntry[] = [],
): Offender[] {
  const compiled = allow.map((entry) => ({
    file: globToRegExp(entry.file),
    fullName: globToRegExp(entry.fullName),
  }));

  const offenders: Offender[] = [];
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
 */
export function formatOffenders(offenders: Offender[]): string {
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

export class NoUnexpectedSkips {
  private readonly _allow: SkipAllowEntry[];

  constructor(options: NoUnexpectedSkipsOptions = {}) {
    this._allow = options.allow ?? [];
  }

  /**
   * `testModules` is intentionally typed `readonly unknown[]` rather than
   * vitest's `TestModule[]`: the workspace resolves more than one vitest peer
   * instance (one per `@types/node` version), so importing `TestModule` into
   * this shared package's public signature would bake in one instance's nominal
   * type and clash with a consumer built against another. The looser type stays
   * structurally assignable to every consumer's own `Reporter`; internally we
   * narrow to the local `TestModuleNode` shape (only the fields the code reads).
   */
  onTestRunEnd(testModules: readonly unknown[]): void {
    const offenders = findOffenders(
      testModules as readonly TestModuleNode[],
      this._allow,
    );
    if (offenders.length === 0) return;

    // eslint-disable-next-line no-console
    console.error(formatOffenders(offenders));
    process.exitCode = 1;
  }
}
