import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { checkGitClass } from '../src/check/index.js';
import { readLock } from '../src/lock/format.js';
import { DATA_PACKAGES } from '../src/preflight/versions.js';
import { LOCK_FILE, SETS_FILE, SPEC_FILE } from '../src/product.js';
import { copyFixture, lines, omitAllBut, readJson, runCheck, runPreflight, runSync, write, writeJson } from './helpers.js';

const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const run = (...args: string[]): { status: number | null; stdout: string; stderr: string } => {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

interface Spec {
  i18n: Record<string, unknown>;
  components: Record<string, unknown>[];
}

/** A Worker with no `i18n` key, beside the fixture's api Worker, which opts in with `"i18n": true`. */
const PLAIN = { name: 'cron', type: 'worker', path: 'workers/cron' };

/** The web-mobile-worker fixture with the plain Worker added; its directory holds a source file and nothing else. */
function withPlainWorker(): string {
  const root = copyFixture('web-mobile-worker');
  const spec = readJson<Spec>(root, SPEC_FILE);
  writeJson(root, SPEC_FILE, { ...spec, components: [...spec.components, PLAIN] });
  mkdirSync(path.join(root, PLAIN.path, 'src'), { recursive: true });
  write(root, `${PLAIN.path}/src/index.ts`, 'export default {};\n');
  return root;
}

/** Every file under `dir` of `root`, product-relative. */
const filesUnder = (root: string, dir: string): string[] =>
  readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .sort();

describe('a Worker without "i18n": true', () => {
  it('gets no sync output, built directory or lock hash; the api Worker beside it with the flag is synced', () => {
    const root = withPlainWorker();
    runSync(root);
    expect(filesUnder(root, PLAIN.path)).toEqual([`${PLAIN.path}/src/index.ts`]);
    expect(Object.keys(readLock(path.join(root, LOCK_FILE)).files).filter((file) => file.startsWith(`${PLAIN.path}/`))).toEqual([]);
    for (const file of ['src/i18n/locales.ts', 'src/i18n/catalog.ts', 'src/i18n/messages.d.ts', 'public/.assetsignore', 'public/_i18n/en.json']) {
      expect(existsSync(path.join(root, 'workers/api', file)), file).toBe(true);
    }
    // The fixture is not translated, so check is red; nothing it reports is the plain Worker's.
    expect(runCheck(root).filter((problem) => problem.file.startsWith(`${PLAIN.path}/`))).toEqual([]);
  });

  it('stays in the resolved sets with the product set, as every Worker was listed before the flag', () => {
    const root = withPlainWorker();
    runSync(root);
    const sets = readJson<{ components: Record<string, unknown>; product: string[] }>(root, SETS_FILE);
    expect(Object.keys(sets.components).sort()).toEqual(['api', 'app', 'cron', 'web']);
    expect(sets.components['cron']).toEqual({ indexed: sets.product, shipped: sets.product });
  });

  it('is not held to a FormatJS install: an absent plain Worker passes the Versions row an absent i18n Worker fails', () => {
    // Tier 1 brings languages workerd has no data for, so an i18n Worker needs FormatJS packages of its own.
    const root = withPlainWorker();
    const spec = readJson<Spec>(root, SPEC_FILE);
    writeJson(root, SPEC_FILE, { ...spec, i18n: { ...spec.i18n, maxTier: 1, omit: omitAllBut(1, 'az', 'hy') } });
    rmSync(path.join(root, 'node_modules'), { recursive: true });
    rmSync(path.join(root, 'workers'), { recursive: true });
    const refused = lines(runPreflight(root, 'sync'));
    expect(refused.filter((line) => line.startsWith(`${PLAIN.path}/`))).toEqual([]);
    expect(refused.filter((line) => line.startsWith('workers/api/package.json'))).toHaveLength(DATA_PACKAGES.length);
  });

  it('exits 2 when sync --component names it, saying gco-i18n skips it', () => {
    const root = withPlainWorker();
    expect(run('sync', '--component', 'cron', '--root', root)).toEqual({
      status: 2,
      stdout: '',
      stderr: `gco-i18n sync: "cron" is a Worker without "i18n": true in ${SPEC_FILE}, which gco-i18n skips; its components are web, app, api, cron.\n`,
    });
    expect(existsSync(path.join(root, SETS_FILE))).toBe(false);
  });

  it('lists it among the components when sync --component names one the spec lacks, and names both kinds at once', () => {
    const root = withPlainWorker();
    expect(run('sync', '--component', 'crn', '--root', root)).toEqual({
      status: 2,
      stdout: '',
      stderr: `gco-i18n sync: ${SPEC_FILE} has no component "crn"; its components are web, app, api, cron.\n`,
    });
    expect(run('sync', '--component', 'crn', '--component', 'cron', '--root', root)).toEqual({
      status: 2,
      stdout: '',
      stderr:
        `gco-i18n sync: ${SPEC_FILE} has no component "crn"; "cron" is a Worker without "i18n": true in ${SPEC_FILE}, ` +
        'which gco-i18n skips; its components are web, app, api, cron.\n',
    });
    expect(existsSync(path.join(root, SETS_FILE))).toBe(false);
  });
});

describe('check --class scope-shrink against a base the old major synced', () => {
  it('passes when the base lists every Worker, one that does not opt in among them, with the product set', () => {
    // The old major's sync listed every Worker in the resolved sets, with the product set (en, fr, ru here).
    const root = withPlainWorker();
    const oldShape = readFileSync(path.join(import.meta.dirname, 'fixtures', 'resolved-sets', 'old-major.json'), 'utf8');
    git(root, 'init', '-q', '-b', 'main');
    write(root, SETS_FILE, oldShape);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'the old major');
    git(root, 'switch', '-q', '-c', 'work');
    runSync(root);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'sync');
    expect(lines(checkGitClass(root, 'scope-shrink', { base: 'main' }))).toEqual([]);
  });
});
