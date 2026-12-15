/**
 * The proof-of-work readers against what the checks really print.
 *
 * Every `fixtures/proof-of-work/*.txt` was captured from a run-tier run
 * (paths shortened to `/tmp/acceptance-app`): the check that did its work, and
 * the same check after a red run left it doing nothing — a broken test in place
 * of a coverage drop, an emptied script, a tool pointed at no files. Each reader
 * must find its proof in the first and none in the second; the second is the
 * shape the row's earlier needle could not tell apart.
 */

import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CI_STEP_PROOFS, ciStepProofsFor, type CiStepContext, type CiStepRef } from './ci-step-proofs.js';
import type { CommandResult } from './exec.js';
import {
  astroCheckSummary,
  collectedTestFiles,
  countStylelintFiles,
  eslintMessages,
  goCoverageGateBreach,
  goProfileFileBlocks,
  goTestFailures,
  builtHtmlPages,
  istanbulFileStatements,
  lintCssDigest,
  manifestCoverageSummary,
  readLighthouseRuns,
  readSeoReport,
  readUnitCoverageFile,
  stylelintWarnings,
  vitestThresholdBreaches,
} from './run.js';

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, 'fixtures', 'proof-of-work', name), 'utf-8');

describe('coverage-drop attribution', () => {
  it('reads every refused metric from the website and worker threshold lines', () => {
    expect(vitestThresholdBreaches(fixture('vitest-coverage-drop-website.txt'))).toEqual([
      { metric: 'lines', actual: 87.03, threshold: 90 },
      { metric: 'statements', actual: 83.06, threshold: 90 },
      { metric: 'branches', actual: 79.86, threshold: 90 },
    ]);
    expect(vitestThresholdBreaches(fixture('vitest-coverage-drop-worker.txt'))).toContainEqual(
      expect.objectContaining({ threshold: 90 }),
    );
  });

  it('finds no breach in a broken-test run, though it carries the echoed --coverage flag', () => {
    for (const name of ['vitest-broken-test-website.txt', 'vitest-broken-test-worker.txt']) {
      const output = fixture(name);
      expect(/coverage|threshold/i.test(output), name).toBe(true);
      expect(vitestThresholdBreaches(output), name).toEqual([]);
    }
  });

  it("reads the Go gate's verdict line, and none from a broken-test run", () => {
    expect(goCoverageGateBreach(fixture('go-test-cover-drop.txt'))).toEqual({
      actual: 54,
      threshold: 90,
    });
    const broken = fixture('go-broken-test.txt');
    expect(/coverage|below 90/i.test(broken)).toBe(true);
    expect(goCoverageGateBreach(broken)).toBeUndefined();
  });

  it('names each failed Go test with its log lines, and none in a passing run', () => {
    expect(goTestFailures(fixture('go-broken-test.txt'))).toEqual([
      '--- FAIL: TestT3NegativeFailure (0.00s)\n' +
        '    t3_negative_test.go:6: T3 Phase-3 negative — deliberately failing Go test',
    ]);
    expect(
      goTestFailures(
        '--- FAIL: TestA (1.00s)\n' +
          '    --- FAIL: TestA/GET (0.50s)\n' +
          '        a_test.go:9: want 1, got 2\n' +
          '    --- PASS: TestA/HEAD (0.00s)\n' +
          'FAIL\n',
      ),
    ).toEqual(['--- FAIL: TestA (1.00s)', '    --- FAIL: TestA/GET (0.50s)\n        a_test.go:9: want 1, got 2']);
    expect(goTestFailures(fixture('go-test-cover-drop.txt'))).toEqual([]);
  });

  it('attributes the drop to a file from an istanbul report', () => {
    const report = {
      '/tmp/app/src/utils/seo.ts': { s: { 0: 3, 1: 1 } },
      '/tmp/app/src/utils/t3-uncovered.ts': { s: { 0: 0, 1: 0, 2: 0 } },
    };
    expect(istanbulFileStatements(report, 't3-uncovered.ts')).toEqual({
      file: '/tmp/app/src/utils/t3-uncovered.ts',
      statements: 3,
      covered: 0,
    });
    expect(istanbulFileStatements(report, 'uncovered.ts')).toBeUndefined();
    expect(istanbulFileStatements(undefined, 't3-uncovered.ts')).toBeUndefined();
  });

  it('attributes the drop to a file from a Go cover profile', () => {
    const profile = [
      'mode: atomic',
      'example.com/app/modules/health/handler.go:10.2,12.3 2 5',
      'example.com/app/modules/health/t3_uncovered.go:5.40,7.3 1 0',
      'example.com/app/modules/health/t3_uncovered.go:7.3,9.4 1 0',
    ].join('\n');
    expect(goProfileFileBlocks(profile, 't3_uncovered.go')).toEqual({ blocks: 2, covered: 0 });
    expect(goProfileFileBlocks(profile, 'missing.go')).toBeUndefined();
    expect(goProfileFileBlocks('', 't3_uncovered.go')).toBeUndefined();
  });
});

describe('openapi:manifest:check summary', () => {
  it('reads the services it discovered and its verdict', () => {
    expect(manifestCoverageSummary(fixture('manifest-check.txt'))).toEqual({
      discovered: 4,
      covered: ['edge/workers/api', 'edge/workers/edge', 'server/server', 'server/worker'],
      missing: [],
      allCovered: true,
    });
  });

  it('reads nothing from the emptied check, whose echo names it', () => {
    const emptied = fixture('manifest-check-emptied.txt');
    expect(/manifest|coverage|config\.yaml|component/i.test(emptied)).toBe(true);
    expect(manifestCoverageSummary(emptied)).toBeUndefined();
  });
});

describe('astro check summary', () => {
  it('reads the root it checked, the file count and verdicts', () => {
    expect(astroCheckSummary(fixture('astro-check.txt'))).toEqual({
      root: '/tmp/acceptance-app/website/main',
      files: 209,
      errors: 0,
      warnings: 0,
    });
  });

  it('names the empty root it was pointed at', () => {
    expect(astroCheckSummary(fixture('astro-check-empty-root.txt'))).toEqual({
      root: '/tmp/tmp.empty',
      files: 0,
      errors: 0,
      warnings: 0,
    });
  });

  it('names an empty root inside the website, where its count barely moves', () => {
    const output = [
      '$ dotenv -- astro check --root .empty',
      '05:07:17 [check] Getting diagnostics for Astro files in /tmp/acceptance-app/website/main/.empty...',
      'Result (208 files): ',
      '- 0 errors',
      '- 0 warnings',
      '- 0 hints',
    ].join('\n');
    expect(astroCheckSummary(output)).toEqual({
      root: '/tmp/acceptance-app/website/main/.empty',
      files: 208,
      errors: 0,
      warnings: 0,
    });
  });

  it('reads nothing from an emptied script', () => {
    expect(astroCheckSummary('$ true\n')).toBeUndefined();
  });
});

describe('collected test files', () => {
  it('reads the vitest summary through the colours vitest prints under CI (job 134223500627)', () => {
    const coloured =
      '\x1b[2m Test Files \x1b[22m \x1b[1m\x1b[32m2 passed\x1b[39m\x1b[22m\x1b[90m (2)\x1b[39m\n';
    expect(collectedTestFiles(coloured)).toEqual({ passed: 2, total: 2 });
  });

  it('reads a plain vitest summary and a Jest summary', () => {
    expect(collectedTestFiles(' Test Files  1 passed (1)\n')).toEqual({ passed: 1, total: 1 });
    expect(collectedTestFiles('Test Suites: 3 passed, 3 total\n')).toEqual({ passed: 3, total: 3 });
  });

  it('returns nothing when the runner printed no summary', () => {
    expect(collectedTestFiles('No test files found, exiting with code 1\n')).toBeUndefined();
  });
});

describe('eslint JSON attribution', () => {
  const asResult = (stdout: string): CommandResult => ({
    exitCode: 1,
    stdout,
    stderr: '',
    output: stdout,
    timedOut: false,
    command: 'pnpm run lint:code --format json',
    cwd: '/tmp/acceptance-app/website/main',
  });

  it('names the file, rule and compiler code of the a11y finding', () => {
    const messages = eslintMessages(asResult(fixture('eslint-svelte-a11y.json.txt')));
    const errors = messages.filter((m) => m.severity === 2);
    expect(errors.length).toBeGreaterThan(0);
    for (const m of errors) {
      expect(m.ruleId).toBe('svelte/valid-compile');
      expect(m.message).toContain('(a11y_missing_attribute)');
      expect(m.filePath).toMatch(/\/src\/modules\/counter\/components\/Counter\.svelte$/);
    }
  });

  it('carries no a11y finding when another rule failed the copy, though `a11y` is in its paths', () => {
    const output = fixture('eslint-other-rule.json.txt');
    expect(/valid-compile|a11y|alt attribute/i.test(output)).toBe(true);
    const messages = eslintMessages(asResult(output));
    expect(messages.filter((m) => m.severity === 2).length).toBeGreaterThan(0);
    expect(messages.some((m) => m.message.includes('(a11y_missing_attribute)'))).toBe(false);
  });
});

/**
 * Fixtures for the `lint:css` rows. `stylelint-px-font-size.json.txt` is the
 * stderr of a real pnpm 11 `lint:css --formatter json` run (stylelint 17,
 * shared config) over a probe tree, not a full scaffold, paths normalised:
 * pnpm's `$ stylelint …` echo, the probe's three file entries
 * (`BaseLayout.astro`, `UnitsProbe.astro`, `global.css`), and `[ELIFECYCLE]`
 * glued to the closing `]`. `stylelint-config-error.txt` (an `extends` that does
 * not resolve) and `stylelint-invalid-option.json.txt` (an invalid rule option)
 * are real pnpm 12 runs over the website template's whole `src/`, normalised
 * the same way. The other three carry stylelint's real report bodies behind a
 * hand-written pnpm 10 `> main@0.0.0` echo.
 */
describe('stylelint JSON attribution', () => {
  const asResult = (output: string, exitCode = 2): CommandResult => ({
    exitCode,
    stdout: '',
    stderr: output,
    output,
    timedOut: false,
    command: 'pnpm run lint:css --formatter json',
    cwd: '/tmp/acceptance-app/website/main',
  });

  it('names the px rule and the file it fired in', () => {
    const result = asResult(fixture('stylelint-px-font-size.json.txt'));
    // Every entry is read: the echo before the report and the `[ELIFECYCLE]`
    // glued to its closing `]` stay outside the parsed span.
    expect(countStylelintFiles(result)).toBe(3);
    expect(stylelintWarnings(result)).toEqual([
      {
        source: '/tmp/acceptance-app/website/main/src/layouts/UnitsProbe.astro',
        line: 5,
        rule: 'declaration-property-unit-disallowed-list',
        text: expect.stringMatching(/^px font size: use rem/) as string,
      },
    ]);
  });

  it('reads a graded disable comment as a problem of its own', () => {
    expect(
      stylelintWarnings(asResult(fixture('stylelint-descriptionless-disable.json.txt'))),
    ).toEqual([
      {
        source: '/tmp/acceptance-app/website/main/src/layouts/UnitsProbe.astro',
        line: 5,
        rule: '--report-descriptionless-disables',
        text: 'Disable for "declaration-property-unit-disallowed-list" is missing a description',
      },
    ]);
  });

  it('keeps every problem, so a second rule cannot hide behind the first', () => {
    const rules = stylelintWarnings(
      asResult(fixture('stylelint-px-font-size-and-class-pattern.json.txt')),
    ).map((w) => w.rule);
    expect(rules).toEqual(['declaration-property-unit-disallowed-list', 'selector-class-pattern']);
  });

  it('reads no problem from a clean report, or from no report', () => {
    expect(stylelintWarnings(asResult(fixture('stylelint-clean.json.txt')))).toEqual([]);
    expect(stylelintWarnings(asResult('$ true\n'))).toEqual([]);
  });
});

describe('lint:css failure digest', () => {
  const asResult = (
    output: string,
    exitCode: number,
    cwd = '/tmp/acceptance-app/website/main',
  ): CommandResult => ({
    exitCode,
    stdout: '',
    stderr: output,
    output,
    timedOut: false,
    command: 'pnpm run lint:css --formatter json',
    cwd,
  });

  it('keeps the cause of a config error, which writes no report', () => {
    const digest = lintCssDigest(asResult(fixture('stylelint-config-error.txt'), 78));
    expect(digest).toMatch(/^exit 78, files 0, problems \[\]\n/);
    expect(digest).toContain(
      'ConfigurationError: Could not find "/tmp/acceptance-app/node_modules/@galanov-and-co/config-stylelint/nope.js"',
    );
    expect(digest, 'the echo is not the cause').not.toContain('$ stylelint');
  });

  it('keeps an invalid option, which stylelint reports outside `warnings`', () => {
    const digest = lintCssDigest(asResult(fixture('stylelint-invalid-option.json.txt'), 2));
    expect(digest).toContain(
      `invalid options ${JSON.stringify([
        {
          source: 'src/styles/global.css',
          text: 'Invalid option value "bogus" for rule "color-hex-length"',
        },
      ])}`,
    );
    expect(digest).toContain('files 5, problems []');
    expect(digest).toContain(
      'output outside the report:\n[ELIFECYCLE] Command failed with exit code 2.',
    );
    expect(digest, 'the report itself stays out of the tail').not.toContain('deprecations');
  });

  it('keeps a parse error and names sources relative to the website', () => {
    const report = JSON.stringify([
      {
        source: '/private/var/app/website/main/src/pages/[locale]/index.astro',
        warnings: [],
        parseErrors: [{ text: 'Unclosed block' }],
      },
    ]);
    const digest = lintCssDigest(asResult(report, 2, '/var/app/website/main'));
    expect(digest).toContain(
      `parse errors ${JSON.stringify([{ source: 'src/pages/[locale]/index.astro', text: 'Unclosed block' }])}`,
    );
  });

  it('names a problem by its path, and adds no tail when the report graded it', () => {
    const digest = lintCssDigest(asResult(fixture('stylelint-px-font-size.json.txt'), 2));
    expect(digest).toContain('"source":"src/layouts/UnitsProbe.astro","line":5');
    expect(digest).not.toContain('output outside the report');
  });

  it('keeps the whole output, bounded, when no report parses', () => {
    const noise = `ERR_PNPM_NO_SCRIPT Missing script: lint:css\n${'x'.repeat(4000)}\n`;
    const digest = lintCssDigest(asResult(noise, 1), 1500);
    expect(digest).toContain('exit 1, files 0, problems []');
    expect(digest).toContain('ERR_PNPM_NO_SCRIPT Missing script: lint:css');
    expect(digest).toContain('characters elided');
    expect(digest.length).toBeLessThan(1700);
  });
});

describe('report-file readers', () => {
  let dir: string | undefined;
  const scratch = async (): Promise<string> => (dir = await mkdtemp(path.join(tmpdir(), 'gco-proof-')));
  const put = async (rel: string, text: string): Promise<void> => {
    await mkdir(path.dirname(path.join(dir!, rel)), { recursive: true });
    await writeFile(path.join(dir!, rel), text);
  };
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('reads nothing from a component no check wrote into', async () => {
    const fe = await scratch();
    expect(await builtHtmlPages(path.join(fe, 'dist'))).toEqual([]);
    expect(await readSeoReport(fe)).toBeUndefined();
    expect(await readLighthouseRuns(fe, 0)).toEqual([]);
    expect(await readUnitCoverageFile(fe, 't3-uncovered.ts')).toBeUndefined();
  });

  it('lists the built pages seo:check validates, skipping dot-dirs', async () => {
    const fe = await scratch();
    await put('dist/en/index.html', '<html></html>');
    await put('dist/en/about/index.html', '<html></html>');
    await put('dist/.vite/index.html', '<html></html>');
    await put('dist/sitemap-0.xml', '<urlset/>');
    expect(await builtHtmlPages(path.join(fe, 'dist'))).toEqual([
      path.join('en', 'about', 'index.html'),
      path.join('en', 'index.html'),
    ]);
  });

  it("reads seo:check's saved summary", async () => {
    const fe = await scratch();
    const summary = { totalFiles: 3, totalIssues: 0, totalWarnings: 1, timestamp: '2026-11-15T00:00:00.000Z' };
    await put('.seo/seo-validation-latest.json', JSON.stringify({ summary, results: [] }));
    expect(await readSeoReport(fe)).toEqual(summary);
  });

  it('reads only the Lighthouse results saved since the run began', async () => {
    const fe = await scratch();
    const lhr = (url: string) =>
      JSON.stringify({ requestedUrl: url, categories: { performance: { score: 0.98 }, seo: { score: null } } });
    await put('.lighthouseci/lhr-1000-208.json', lhr('http://localhost:4321/en/old'));
    await put('.lighthouseci/lhr-2000-311.json', lhr('http://localhost:4321/en/'));
    await put('.lighthouseci/lhr-3000-417.json', lhr('http://localhost:4321/en/about/'));
    await put('.lighthouseci/assertion-results.json', '[]');
    expect(await readLighthouseRuns(fe, 1500)).toEqual([
      {
        file: 'lhr-2000-311.json',
        savedAt: 2000,
        requestedUrl: 'http://localhost:4321/en/',
        scores: { performance: 0.98, seo: null },
        tbtMs: null,
        benchmarkIndex: null,
      },
      {
        file: 'lhr-3000-417.json',
        savedAt: 3000,
        requestedUrl: 'http://localhost:4321/en/about/',
        scores: { performance: 0.98, seo: null },
        tbtMs: null,
        benchmarkIndex: null,
      },
    ]);
  });

  it("reads a unit run's istanbul report", async () => {
    const fe = await scratch();
    await put(
      '.unit-tests/coverage-final.json',
      JSON.stringify({ [path.join(fe, 'src/utils/t3-uncovered.ts')]: { s: { 0: 0, 1: 0 } } }),
    );
    expect(await readUnitCoverageFile(fe, 't3-uncovered.ts')).toMatchObject({ statements: 2, covered: 0 });
  });
});

describe('CI step proofs', () => {
  // `notProven`: the step emptied (`$ true`), emptied with its echo still naming
  // the tool (`$ : <command>`), where the tool has one, its output when it read
  // nothing, and, for a proof of several parts, the tool's output with each part
  // missing. None may satisfy the proof.
  const cases: { step: CiStepRef; ran: string; notProven: string[]; context?: CiStepContext }[] = [
    {
      step: { kind: 'project-script', check: 'db:check', dir: 'edge/d1/audit' },
      ran: 'ci-db-check-d1.txt',
      notProven: [
        'ci-db-check-d1-emptied.txt',
        'ci-db-check-d1-echo.txt',
        'ci-db-check-d1-bare-drizzle-kit.txt',
        'ci-db-check-d1-second-schema-fails.txt',
      ],
      // What the slot counted before the captured run: one snapshot in `public`.
      context: { d1Snapshots: { public: 1 } },
    },
    {
      step: { kind: 'project-script', check: 'db:check', dir: 'server/postgres/main' },
      ran: 'ci-db-check-postgres.txt',
      notProven: ['ci-db-check-postgres-emptied.txt', 'ci-db-check-postgres-echo.txt'],
    },
    {
      step: { kind: 'project-script', check: 'stack:down', dir: '.' },
      ran: 'ci-stack-down.txt',
      notProven: ['ci-stack-down-emptied.txt', 'ci-stack-down-echo.txt'],
      context: { composeNetwork: 'acceptance-app_default' },
    },
    {
      step: { kind: 'make', check: 'quality', dir: 'server/server' },
      ran: 'ci-make-quality.txt',
      notProven: [
        'ci-make-quality-emptied.txt',
        'ci-make-quality-echo.txt',
        'ci-make-quality-no-test-cover.txt',
        'ci-make-quality-no-codegen-check.txt',
      ],
    },
    {
      step: { kind: 'project-script', check: 'db:check-base', dir: 'edge/workers/tenant' },
      ran: 'ci-db-check-base.txt',
      notProven: [
        'ci-db-check-base-emptied.txt',
        'ci-db-check-base-echo.txt',
        'ci-db-check-base-not-a-pull-request.txt',
        'ci-db-check-base-compared-none.txt',
      ],
    },
    {
      step: { kind: 'project-script', check: 'i18n:sync', dir: 'edge/workers/api' },
      ran: 'ci-i18n-sync.txt',
      notProven: ['ci-i18n-sync-emptied.txt', 'ci-i18n-sync-echo.txt'],
    },
    {
      step: { kind: 'project-script', check: 'build:check', dir: 'packages/openapi' },
      ran: 'ci-build-check.txt',
      notProven: [
        'ci-build-check-emptied.txt',
        'ci-build-check-echo.txt',
        'ci-build-check-zero-spec.txt',
        'ci-build-check-out-of-date.txt',
      ],
    },
    {
      step: { kind: 'project-script', check: 'openapi:manifest:check', dir: '.' },
      ran: 'manifest-check.txt',
      notProven: [
        'manifest-check-true.txt',
        'manifest-check-emptied.txt',
        'manifest-check-zero.txt',
        'manifest-check-missing.txt',
      ],
    },
  ];

  it.each(cases)('$step.check @ $step.dir: proven by its run, never by a step that did nothing', (c) => {
    const proofs = ciStepProofsFor(c.step);
    expect(proofs).toHaveLength(1);
    const context = c.context ?? {};
    expect(proofs[0]!.proves(fixture(c.ran), context)).toBe(true);
    for (const name of c.notProven) {
      expect(proofs[0]!.proves(fixture(name), context), name).toBe(false);
    }
  });

  it('build:check is not proven by a config with no spec, whose verdict line is the same', () => {
    const [proof] = ciStepProofsFor({ kind: 'project-script', check: 'build:check', dir: 'packages/openapi' });
    const zeroSpec = fixture('ci-build-check-zero-spec.txt');
    expect(zeroSpec).toMatch(/^generated OpenAPI artifacts are up to date$/m);
    expect(proof!.proves(zeroSpec, {})).toBe(false);
  });

  it('stack:down is proven only by removing the network the slot created', () => {
    const [proof] = ciStepProofsFor({ kind: 'project-script', check: 'stack:down', dir: '.' });
    const ran = fixture('ci-stack-down.txt');
    expect(proof!.proves(ran, { composeNetwork: 'acceptance-app_default' })).toBe(true);
    expect(proof!.proves(ran, { composeNetwork: 'acceptance-ci-1234-abcdef_default' })).toBe(false);
    expect(proof!.proves(ran, {})).toBe(false);
  });

  it('make quality is not proven by sqlc-check, which prints its verdict over zero files', () => {
    const [proof] = ciStepProofsFor({ kind: 'make', check: 'quality', dir: 'server/server' });
    const withoutSqlc = fixture('ci-make-quality.txt').replace(/^read_replica\.sql files hold reads only\n/m, '');
    expect(proof!.proves(withoutSqlc, {})).toBe(true);
    const sqlcOnly = 'read_replica.sql files hold reads only\n';
    expect(proof!.proves(sqlcOnly, {})).toBe(false);
  });

  it('make quality needs both halves: each target cut alone still exits 0 with the other line', () => {
    const [proof] = ciStepProofsFor({ kind: 'make', check: 'quality', dir: 'server/server' });
    // Captured: `quality` with `test-cover` cut, as a run printed it (exit 0).
    const noTestCover = fixture('ci-make-quality-no-test-cover.txt');
    expect(noTestCover).toMatch(/^generated code is up to date$/m);
    expect(proof!.proves(noTestCover, {})).toBe(false);
    // `openapi-codegen-check` is `@`-silent but for its verdict, so cutting it
    // leaves the run's output less that one line.
    const noCodegenCheck = fixture('ci-make-quality-no-codegen-check.txt');
    expect(noCodegenCheck).toMatch(/^ok\s+\S+\s+\S+\s+coverage: /m);
    expect(proof!.proves(noCodegenCheck, {})).toBe(false);
  });

  // Each fixture below is a real run with one proven part missing. It must
  // still hold the other parts, or it would not prove that part is checked.
  it("d1 db:check needs one `Everything's fine` per `drizzle-kit check:` line, and that line", () => {
    const [proof] = ciStepProofsFor({ kind: 'project-script', check: 'db:check', dir: 'edge/d1/audit' });
    // Captured: the step as bare `drizzle-kit check`, without d1-migrate (exit 0).
    // Every schema is given a snapshot, so only the part under test can fail.
    const snapshots = { d1Snapshots: { public: 1, 'zz-capture': 1 } };
    const bare = fixture('ci-db-check-d1-bare-drizzle-kit.txt');
    expect(bare).toMatch(/^Everything's fine\b/m);
    expect(bare).not.toMatch(/^drizzle-kit check: /m);
    expect(proof!.proves(bare, snapshots)).toBe(false);
    // Captured: a second schema whose drizzle config is empty, checked after `public` passed.
    const secondFails = fixture('ci-db-check-d1-second-schema-fails.txt');
    expect(secondFails.match(/^drizzle-kit check: \S+$/gm)).toHaveLength(2);
    expect(secondFails.match(/^Everything's fine\b/gm)).toHaveLength(1);
    expect(proof!.proves(secondFails, snapshots)).toBe(false);
  });

  it('d1 db:check needs a migration snapshot in every schema drizzle-kit checked', () => {
    const [proof] = ciStepProofsFor({ kind: 'project-script', check: 'db:check', dir: 'edge/d1/audit' });
    // Captured: the step over `public` with no migration (the slot counted 0 snapshots).
    const zero = fixture('ci-db-check-d1-zero-migrations.txt');
    // drizzle-kit prints the same lines over no migration as over one, so the
    // output alone cannot tell them apart: the slot's count is what does.
    expect(zero.match(/^drizzle-kit check: \S+$/gm)).toEqual(['drizzle-kit check: public']);
    expect(zero.match(/^Everything's fine\b/gm)).toHaveLength(1);
    expect(proof!.proves(zero, { d1Snapshots: { public: 1 } })).toBe(true);
    expect(proof!.proves(zero, { d1Snapshots: { public: 0 } })).toBe(false);
    expect(proof!.proves(zero, {})).toBe(false);
    // A count for another schema does not stand in for the one checked.
    expect(proof!.proves(zero, { d1Snapshots: { main: 1 } })).toBe(false);
  });

  it('d1 db:check is not proven when one of two passing schemas has no snapshot', () => {
    const [proof] = ciStepProofsFor({ kind: 'project-script', check: 'db:check', dir: 'edge/d1/audit' });
    // Derived from the captured pass: a second schema, `other`, checked and fine as well.
    const ran = fixture('ci-db-check-d1.txt');
    const twoSchemas = ran.replace(
      /^(drizzle-kit check: public\n[\s\S]*?^Everything's fine\b.*\n)/m,
      '$1' + ran.slice(ran.indexOf('drizzle-kit check: public')).replaceAll('public', 'other'),
    );
    expect(twoSchemas.match(/^drizzle-kit check: \S+$/gm)).toEqual([
      'drizzle-kit check: public',
      'drizzle-kit check: other',
    ]);
    expect(twoSchemas.match(/^Everything's fine\b/gm)).toHaveLength(2);
    expect(proof!.proves(twoSchemas, { d1Snapshots: { public: 1, other: 1 } })).toBe(true);
    expect(proof!.proves(twoSchemas, { d1Snapshots: { public: 1, other: 0 } })).toBe(false);
    expect(proof!.proves(twoSchemas, { d1Snapshots: { public: 0, other: 1 } })).toBe(false);
  });

  it('build:check needs the up-to-date verdict as well as the bundles', () => {
    const [proof] = ciStepProofsFor({ kind: 'project-script', check: 'build:check', dir: 'packages/openapi' });
    // Captured: a dist file drifted, so the build ran and the verdict is the out-of-date one.
    const outOfDate = fixture('ci-build-check-out-of-date.txt');
    expect(outOfDate).toMatch(/^(?:📦 )?Created a bundle for \S+ at \S+/m);
    expect(outOfDate).not.toMatch(/^generated OpenAPI artifacts are up to date$/m);
    expect(proof!.proves(outOfDate, {})).toBe(false);
  });

  it('openapi:manifest:check needs a service discovered, and every one covered', () => {
    const [proof] = ciStepProofsFor({ kind: 'project-script', check: 'openapi:manifest:check', dir: '.' });
    // Captured: no service to discover; the verdict still prints.
    const zero = fixture('manifest-check-zero.txt');
    expect(manifestCoverageSummary(zero)).toEqual({ discovered: 0, covered: [], missing: [], allCovered: true });
    expect(proof!.proves(zero, {})).toBe(false);
    // Captured: a worker the config does not list.
    const missing = manifestCoverageSummary(fixture('manifest-check-missing.txt'));
    expect(missing).toMatchObject({ discovered: 5, missing: ['edge/workers/zz-capture'], allCovered: false });
    expect(proof!.proves(fixture('manifest-check-missing.txt'), {})).toBe(false);
  });

  it('every proof is exercised above', () => {
    const used = new Set(cases.flatMap((c) => ciStepProofsFor(c.step)));
    expect(CI_STEP_PROOFS.filter((p) => !used.has(p)).map((p) => p.expects)).toEqual([]);
  });

  it('a step nobody declared has no proof, so its slot fails by name', () => {
    expect(ciStepProofsFor({ kind: 'project-script', check: 'brand-new:check', dir: '.' })).toEqual([]);
  });
});
