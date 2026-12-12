/**
 * UNIT — no shared resource in this repo carries a FIXED name under the system
 * temp directory, and the shared-scaffold fixture path is declared exactly once.
 *
 * WHY THIS FILE EXISTS. Two collisions of one class shipped here, and neither
 * was caught by any gate:
 *
 *   The shared-scaffolds collision — `acceptance/global-setup.ts` and `acceptance/harness/
 *     shared-scaffolds.ts` each DECLARED `path.join(tmpdir(),
 *     'cga-acceptance-shared-scaffolds.json')`, with a comment on each copy
 *     asking the reader to keep the two in lockstep by hand. `setup()` deletes
 *     that path before doing anything else — on both branches, the
 *     `GCO_SKIP_SHARED_SCAFFOLDS=1` early return included, which deletes and
 *     returns in under a second. One fixed name meant every checkout on the host
 *     aimed that `rm` at the same file, so a two-second structure-tier iteration loop in one
 *     worktree destroyed a 46-minute run-tier fixture in another. The victim
 *     failed in its own `teardown()`, naming nothing about the cause.
 *
 *   The capture-animation collision — `gco-iam/utils/tests/capture-animation.unit.test.ts` built
 *     `path.join(os.tmpdir(), 'capture-animation-test')` while every
 *     neighbouring suite used `mkdtemp`.
 *
 * Both entered the tree as a plausible-looking line in a diff about something
 * else. That is what a standing guard is for, and `harness/temp-path-guard.ts`
 * is it — this file runs it over the repo and, per
 * `devkit/how-to/update-acceptance-suite.md`, exercises every branch against
 * inlined PRE-FIX fixtures too. A positive without a negative is the
 * vacuous-pass shape the suite exists to catch.
 *
 * WHY `.unit.test.ts` AND NOT `structure-…acceptance.test.ts`. It reads DEVKIT_ROOT and
 * generates no scaffold, so under `vitest.acceptance.config.ts` it would run
 * only when someone invoked the acceptance suite by hand — and devkit's CI
 * (`devkit-ci.yml` → `pnpm -r --workspace-concurrency=1 --if-present run test`) does not. Under the
 * DEFAULT config it gates every PR. Same argument, same shape, as the sibling
 * `devkit-*.unit.test.ts` files. `harness/devkit-root.js` and
 * `harness/temp-path-guard.js` are imported DIRECTLY rather than through
 * `harness/index.js`, whose barrel pulls in `exec.ts` — a module that installs
 * SIGINT/SIGTERM and `process.on('exit')` handlers at import time.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import {
  collectSourceFiles,
  countTempdirCalls,
  findFixedTempPaths,
  maskComments,
} from '../harness/temp-path-guard.js';
import { sharedScaffoldsFixturePath } from '../harness/fixture-path.js';

// ─── Pre-fix fixtures — every one of these MUST be flagged ────────────────────

/** The shared-scaffolds collision verbatim, as both call sites carried it. */
const C5_PRE_FIX = `
import { tmpdir } from 'node:os';
import path from 'node:path';
const FIXTURE_PATH = path.join(tmpdir(), 'cga-acceptance-shared-scaffolds.json');
`;

/** The capture-animation collision verbatim. */
const C6_PRE_FIX = `
const outputDir = path.join(os.tmpdir(), 'capture-animation-test');
`;

/** The same collision written as a template hole instead of a join. */
const TEMPLATE_FORM = 'const dir = `${os.tmpdir()}/cga-acceptance-shared-scaffolds`;';

/** …and as string concatenation. */
const CONCAT_FORM = "const dir = tmpdir() + '/cga-acceptance';";

/** A call split across lines, which a line-at-a-time scan cannot see. */
const WRAPPED_FORM = `
const tmpDir = path.join(
  tmpdir(),
  'create-gco-app-fixture',
);
`;

// ─── Shapes that MUST NOT be flagged ──────────────────────────────────────────

const ALLOWED = {
  'mkdtemp with a prefix': "const d = await mkdtemp(path.join(tmpdir(), 'cga-acceptance-'));",
  'mkdtempSync with a prefix':
    "const d = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-animation-'));",
  'a name carrying a substitution':
    'const d = path.join(tmpdir(), `seed-iam-${Date.now()}.sql`);',
  'a bare tmpdir naming no child': 'const r = await run(cmd, args, { cwd: tmpdir() });',
  'a separator-only join': "const d = path.join(tmpdir(), '/');",
  'the shape described inside a comment':
    "// never write path.join(tmpdir(), 'fixed-name') — see temp-path-guard.ts\nconst d = tmpdir();",
  'the shape described inside a block comment':
    "/**\n * `path.join(tmpdir(), 'cga-acceptance-shared-scaffolds.json')` collides.\n */\nconst d = tmpdir();",
} as const;

/**
 * The ONE file that holds known-bad code on purpose — this one. Its fixtures are
 * JS strings, so they survive comment masking and the repo scan would (rightly)
 * flag them.
 *
 * The exemption is a single exact path, never a pattern: a `*.unit.test.ts`
 * glob would exempt every test in the repo, which is where both collisions'
 * shapes actually lived. Both scans below assert they SAW this file before
 * dropping it, so renaming it turns the exemption into a failure rather than
 * into silent coverage loss.
 */
const GUARD_FIXTURE_FILE =
  'tools/create-gco-app/acceptance/tests/devkit-temp-path-isolation.unit.test.ts';

// ─── Suite ────────────────────────────────────────────────────────────────────

describe('devkit — no fixed-name path under the shared system temp dir', () => {
  // ── The guard fires on every pre-fix shape ─────────────────────────────────

  it('negative — flags the shared-scaffolds collision exactly as it shipped', () => {
    const findings = findFixedTempPaths(C5_PRE_FIX);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.shape).toBe('join');
    expect(findings[0]!.line).toBe(4);
    expect(findings[0]!.excerpt).toContain('cga-acceptance-shared-scaffolds.json');
  });

  it('negative — flags the capture-animation collision exactly as it shipped', () => {
    const findings = findFixedTempPaths(C6_PRE_FIX);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.shape).toBe('join');
    expect(findings[0]!.excerpt).toContain('capture-animation-test');
  });

  it('negative — flags the template and concatenation spellings of the same bug', () => {
    expect(findFixedTempPaths(TEMPLATE_FORM).map((f) => f.shape)).toEqual(['template']);
    expect(findFixedTempPaths(CONCAT_FORM).map((f) => f.shape)).toEqual(['concat']);
  });

  it('negative — flags a call wrapped across lines, and reports the real line', () => {
    const findings = findFixedTempPaths(WRAPPED_FORM);
    expect(findings).toHaveLength(1);
    // Line 3 is `tmpdir(),` — not line 2, where the statement starts. A
    // line-at-a-time scanner sees neither the callee nor the literal here.
    expect(findings[0]!.line).toBe(3);
  });

  // ── …and stays silent on the shapes that are fine ──────────────────────────

  it.each(Object.entries(ALLOWED))('allows %s', (_label, source) => {
    expect(findFixedTempPaths(source)).toEqual([]);
  });

  it('comment masking preserves every offset, so reported lines are real lines', () => {
    const source = "// path.join(tmpdir(), 'x')\nconst a = 1;\n/* two\n   lines */\nconst b = 2;\n";
    const masked = maskComments(source);
    expect(masked).toHaveLength(source.length);
    expect(masked.split('\n')).toHaveLength(source.split('\n').length);
    expect(masked).toContain('const a = 1;');
    expect(masked).not.toContain('path.join');
  });

  it('masking does not mistake a `//` inside a string for a comment', () => {
    const source = "const url = 'https://example.com';\nconst d = path.join(tmpdir(), 'fixed');";
    expect(findFixedTempPaths(source)).toHaveLength(1);
  });

  it('a regex literal holding quotes does not derail everything after it', () => {
    // The bug this asserts against was real and self-inflicted: `temp-path-guard.ts`
    // itself contains /^`([^`]*)`$/, and without a regex state the masker entered a
    // template it never left — which mis-masked the REST OF THE FILE and reported the
    // module's own docstring as a violation. The failure mode that matters is the
    // opposite one: everything downstream of the derailment goes UNSCANNED.
    const source = [
      "const quoted = /^'([^']*)'$/;",
      'const backticked = /^`([^`]*)`$/;',
      'const dq = /^"([^"]*)"$/;',
      "const d = path.join(tmpdir(), 'fixed-after-the-regexes');",
    ].join('\n');
    const findings = findFixedTempPaths(source);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.line).toBe(4);
  });

  it('a parenthesis inside a string literal does not derail the paren walk', () => {
    // The walk that finds the enclosing call counts brackets. Run over
    // comment-masked text, a `)` inside a STRING counts as a real one, the walk
    // lands on the wrong call, and the finding is silently dropped. The
    // structural mask blanks literal bodies for the walk only.
    const source = "log('a) b', path.join(tmpdir(), 'fixed'));";
    const findings = findFixedTempPaths(source);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.excerpt).toContain('fixed');
  });

  it('a division is not read as a regex', () => {
    const source = [
      'const seconds = Math.round((Date.now() - start) / 1000);',
      'const half = total / 2;',
      "const d = path.join(tmpdir(), 'fixed-after-the-divisions');",
    ].join('\n');
    expect(findFixedTempPaths(source).map((f) => f.line)).toEqual([3]);
  });

  // ── The repo itself ────────────────────────────────────────────────────────

  it('the whole devkit repo is clean — and the scan really looked at it', async () => {
    const files = await collectSourceFiles(DEVKIT_ROOT);
    const violations: string[] = [];
    let tempdirCallSites = 0;
    let sawFixtureFile = false;

    for (const file of files) {
      const rel = path.relative(DEVKIT_ROOT, file);
      if (rel === GUARD_FIXTURE_FILE) {
        sawFixtureFile = true;
        continue;
      }
      const source = await readFile(file, 'utf-8');
      if (!source.includes('tmpdir')) continue;
      tempdirCallSites += countTempdirCalls(source);
      for (const finding of findFixedTempPaths(source)) {
        violations.push(`${rel}:${finding.line} (${finding.shape}) ${finding.excerpt}`);
      }
    }

    expect(sawFixtureFile, `${GUARD_FIXTURE_FILE} was not walked — the exemption is stale`).toBe(
      true,
    );

    // No-op proof, and the reason it is two assertions rather than one: an empty
    // `violations` list is what a scan of the WRONG directory returns, what a
    // masking bug that blanks the whole file returns, and what a renamed import
    // returns. Both floors are far below the real counts (hundreds of files,
    // dozens of call sites), so they fail on collapse rather than on drift.
    expect(files.length, 'the walk found no source files at all').toBeGreaterThan(200);
    expect(
      tempdirCallSites,
      'the scanner found no tmpdir() call site anywhere — it is not seeing the code',
    ).toBeGreaterThan(15);

    expect(
      violations,
      'a fixed name under the shared system temp dir is one path for every checkout ' +
        'on the host. Use mkdtemp — see acceptance/harness/temp-path-guard.ts.',
    ).toEqual([]);
  });

  // ── The shared-scaffolds fix: one definition, both call sites importing it ─

  it('the shared-scaffold fixture name is written in exactly one file', async () => {
    const files = await collectSourceFiles(DEVKIT_ROOT);
    const declaring: string[] = [];
    for (const file of files) {
      const rel = path.relative(DEVKIT_ROOT, file);
      if (rel === GUARD_FIXTURE_FILE) continue;
      const source = await readFile(file, 'utf-8');
      if (maskComments(source).includes('cga-acceptance-shared-scaffolds')) {
        declaring.push(rel);
      }
    }
    expect(declaring).toEqual(['tools/create-gco-app/acceptance/harness/fixture-path.ts']);
  });

  it('both the writer and the reader import that one definition', async () => {
    const cases = [
      'tools/create-gco-app/acceptance/global-setup.ts',
      'tools/create-gco-app/acceptance/harness/shared-scaffolds.ts',
    ];
    for (const rel of cases) {
      const source = await readFile(path.join(DEVKIT_ROOT, rel), 'utf-8');
      expect(source, `${rel} must import the shared fixture path`).toContain(
        'SHARED_SCAFFOLDS_FIXTURE_PATH',
      );
      expect(maskComments(source), `${rel} must not rebuild the path itself`).toMatch(
        /from '\.{1,2}\/(?:harness\/)?fixture-path\.js'/,
      );
    }
  });

  it('the fixture path is namespaced by the workspace, so two checkouts are two files', () => {
    const a = sharedScaffoldsFixturePath('/w/gco-devkit');
    const b = sharedScaffoldsFixturePath('/w/gco-devkit-worktree-feat-x');
    // Same basename in two parents is the case that matters: it is how Compose
    // defaulted two worktrees into one project, and a basename-only
    // namespace would reproduce it here.
    const c = sharedScaffoldsFixturePath('/other/gco-devkit');

    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
    expect(path.basename(a)).not.toBe(path.basename(c));
    expect(sharedScaffoldsFixturePath('/w/gco-devkit')).toBe(a);
    // Stable under a trailing separator / non-normalised form — globalSetup and
    // the worker forks must derive the same string or the fixture is unreadable.
    expect(sharedScaffoldsFixturePath('/w/gco-devkit/')).toBe(a);
    expect(sharedScaffoldsFixturePath('/w/./gco-devkit')).toBe(a);
  });

  it('the destructive `rm`s can only ever name this workspace fixture', async () => {
    const source = await readFile(
      path.join(DEVKIT_ROOT, 'tools/create-gco-app/acceptance/global-setup.ts'),
      'utf-8',
    );
    const code = maskComments(source);
    const rms = [...code.matchAll(/\brm\(([^)]*)\)/g)].map((m) => m[1]!.trim());

    // TWO, and the exact count is the assertion: `setup()`'s entry `rm`, which runs on
    // both branches (in the `GCO_SKIP_SHARED_SCAFFOLDS=1` early return, the cheapest
    // command on the box, it is the one that did the damage), and teardown's. A third
    // `rm` naming anything else is a new destructive reach and must fail here rather
    // than in someone's run.
    expect(rms.length, 'expected exactly the two fixture rm() calls').toBe(2);
    for (const args of rms) {
      expect(args, `rm(${args}) does not target the namespaced fixture`).toMatch(
        /^FIXTURE_PATH\s*,/,
      );
    }
    // …and FIXTURE_PATH is the imported constant, not a locally rebuilt path.
    expect(code).toMatch(
      /import\s*\{\s*SHARED_SCAFFOLDS_FIXTURE_PATH\s+as\s+FIXTURE_PATH\s*\}/,
    );
  });
});
