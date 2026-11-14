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
import { CI_STEP_PROOFS, ciStepProofsFor, type CiStepRef } from './ci-step-proofs.js';
import type { CommandResult } from './exec.js';
import {
  astroCheckSummary,
  eslintMessages,
  goCoverageGateBreach,
  goProfileFileBlocks,
  builtHtmlPages,
  istanbulFileStatements,
  manifestCoverageSummary,
  readLighthouseRuns,
  readSeoReport,
  readUnitCoverageFile,
  vitestThresholdBreaches,
} from './run.js';

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, 'fixtures', 'proof-of-work', name), 'utf-8');

describe('coverage-drop attribution', () => {
  it('reads every refused metric from the frontend and worker threshold lines', () => {
    expect(vitestThresholdBreaches(fixture('vitest-coverage-drop-frontend.txt'))).toEqual([
      { metric: 'lines', actual: 87.03, threshold: 90 },
      { metric: 'statements', actual: 83.06, threshold: 90 },
      { metric: 'branches', actual: 79.86, threshold: 90 },
    ]);
    expect(vitestThresholdBreaches(fixture('vitest-coverage-drop-worker.txt'))).toContainEqual(
      expect.objectContaining({ threshold: 90 }),
    );
  });

  it('finds no breach in a broken-test run, though it carries the echoed --coverage flag', () => {
    for (const name of ['vitest-broken-test-frontend.txt', 'vitest-broken-test-worker.txt']) {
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
      root: '/tmp/acceptance-app/frontend/main',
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

  it('names an empty root inside the frontend, where its count barely moves', () => {
    const output = [
      '$ dotenv -- astro check --root .empty',
      '05:07:17 [check] Getting diagnostics for Astro files in /tmp/acceptance-app/frontend/main/.empty...',
      'Result (208 files): ',
      '- 0 errors',
      '- 0 warnings',
      '- 0 hints',
    ].join('\n');
    expect(astroCheckSummary(output)).toEqual({
      root: '/tmp/acceptance-app/frontend/main/.empty',
      files: 208,
      errors: 0,
      warnings: 0,
    });
  });

  it('reads nothing from an emptied script', () => {
    expect(astroCheckSummary('$ true\n')).toBeUndefined();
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
    cwd: '/tmp/acceptance-app/frontend/main',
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
    await put('.lighthouseci/lhr-1000.json', lhr('http://localhost:4321/en/old'));
    await put('.lighthouseci/lhr-2000.json', lhr('http://localhost:4321/en/'));
    await put('.lighthouseci/assertion-results.json', '[]');
    expect(await readLighthouseRuns(fe, 1500)).toEqual([
      {
        file: 'lhr-2000.json',
        savedAt: 2000,
        requestedUrl: 'http://localhost:4321/en/',
        scores: { performance: 0.98, seo: null },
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
  const cases: { step: CiStepRef; ran: string; emptied: string }[] = [
    {
      step: { kind: 'project-script', check: 'db:check', dir: 'edge/d1/audit' },
      ran: 'ci-db-check-d1.txt',
      emptied: 'ci-db-check-d1-emptied.txt',
    },
    {
      step: { kind: 'project-script', check: 'db:check', dir: 'server/postgres/main' },
      ran: 'ci-db-check-postgres.txt',
      emptied: 'ci-db-check-postgres-emptied.txt',
    },
    {
      step: { kind: 'project-script', check: 'stack:down', dir: '.' },
      ran: 'ci-stack-down.txt',
      emptied: 'ci-stack-down-emptied.txt',
    },
    {
      step: { kind: 'make', check: 'quality', dir: 'server/server' },
      ran: 'ci-make-quality.txt',
      emptied: 'ci-make-quality-emptied.txt',
    },
    {
      step: { kind: 'project-script', check: 'i18n:sync', dir: 'frontend/main' },
      ran: 'ci-i18n-sync.txt',
      emptied: 'ci-i18n-sync-emptied.txt',
    },
    {
      step: { kind: 'project-script', check: 'build:check', dir: 'packages/openapi' },
      ran: 'ci-build-check.txt',
      emptied: 'ci-build-check-emptied.txt',
    },
    {
      step: { kind: 'project-script', check: 'openapi:manifest:check', dir: '.' },
      ran: 'manifest-check.txt',
      emptied: 'manifest-check-emptied.txt',
    },
    {
      step: { kind: 'project-script', check: 'scan:semgrep', dir: '.' },
      ran: 'ci-scan-semgrep.txt',
      emptied: 'ci-scan-semgrep-emptied.txt',
    },
  ];

  it.each(cases)('$step.check @ $step.dir: proven by its run, not by its emptied step', (c) => {
    const proofs = ciStepProofsFor(c.step);
    expect(proofs).toHaveLength(1);
    expect(proofs[0]!.proves(fixture(c.ran))).toBe(true);
    expect(proofs[0]!.proves(fixture(c.emptied))).toBe(false);
  });

  it('every proof is exercised above', () => {
    const used = new Set(cases.flatMap((c) => ciStepProofsFor(c.step)));
    expect(CI_STEP_PROOFS.filter((p) => !used.has(p)).map((p) => p.expects)).toEqual([]);
  });

  it('a step nobody declared has no proof, so its slot fails by name', () => {
    expect(ciStepProofsFor({ kind: 'project-script', check: 'brand-new:check', dir: '.' })).toEqual([]);
  });
});
