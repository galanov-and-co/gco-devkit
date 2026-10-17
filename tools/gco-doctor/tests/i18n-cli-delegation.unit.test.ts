/**
 * The `i18n` rule on the two shapes of `.gco.spec.json`'s `i18n` block: the locales shape keeps gco-doctor 3.0.0's
 * checks, its findings byte for byte except the pseudo-locale `action`, reworded when the rule stopped citing
 * `portfolio/rules/i18n.md` §1; the maxTier shape is the i18n tool's preflight, run from the product's own install.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readManifest } from '../src/manifest.js';
import { formatResults } from '../src/output.js';
import { i18nRule } from '../src/rules/i18n.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const TOOL = path.dirname(createRequire(import.meta.url).resolve('@galanov-and-co/i18n-cli/package.json'));

const FORMATJS = ['@formatjs/intl-datetimeformat', '@formatjs/intl-numberformat', '@formatjs/intl-relativetimeformat', '@formatjs/intl-listformat'];

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const run = async (root: string) => i18nRule.run(root, await readManifest(root));

/** A synced copy of the tool's web-only fixture, with the tool installed in it or not. */
function newShapeProduct(installed: boolean): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-doctor-i18n-'));
  roots.push(root);
  fs.cpSync(path.join(TOOL, 'test/fixtures/products/web-only'), root, { recursive: true });
  const spec = JSON.parse(fs.readFileSync(path.join(root, '.gco.spec.json'), 'utf-8')) as Record<string, unknown>;
  fs.writeFileSync(path.join(root, '.gco.spec.json'), JSON.stringify({ ...spec, org: 'galanov-and-co', domain: 'demo.dev' }));
  fs.writeFileSync(path.join(root, 'package.json'), '{ "name": "web-only", "private": true }\n');
  // The preflight refuses a page whose sync-written format data has no FormatJS install or declaration (PD-110): stub
  // the tool's own install.
  for (const pkg of FORMATJS) {
    const manifest = path.join(TOOL, 'node_modules', pkg, 'package.json');
    const { version } = JSON.parse(fs.readFileSync(manifest, 'utf-8')) as { version: string };
    fs.mkdirSync(path.join(root, 'node_modules', pkg), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg, version }));
  }
  const sync = spawnSync(process.execPath, [path.join(TOOL, 'dist/cli.js'), 'sync', '--root', root], { encoding: 'utf-8' });
  expect(sync.status, sync.stderr).toBe(0);
  // Its one frontend wired for the pseudo-locale sweep, its e2e run and the scans, as a scaffold is; i18n-pseudo-wiring.unit.test.ts
  // tests that check.
  fs.mkdirSync(path.join(root, 'e2e'));
  fs.writeFileSync(path.join(root, 'e2e/i18n-sweep.e2e.test.ts'), '');
  fs.mkdirSync(path.join(root, '.github/workflows'), { recursive: true });
  // Each with the inputs its reusable declares: the e2e workflow has no pseudo scan, and runs e2e by default.
  const inputs: Record<string, string> = {
    'gco-frontend-ci.yml': 'enable-pseudo-scan: true',
    'gco-frontend-deploy-production.yml': 'enable-pseudo-scan: true',
    'gco-e2e-ci.yml': 'e2e-path: e2e',
  };
  for (const [reusable, input] of Object.entries(inputs)) {
    fs.writeFileSync(
      path.join(root, '.github/workflows', reusable),
      `jobs:\n  call:\n    uses: galanov-and-co/gco-devkit/.github/workflows/${reusable}@v1\n    with:\n      ${input}\n`,
    );
  }
  if (installed) {
    fs.mkdirSync(path.join(root, 'node_modules/@galanov-and-co'), { recursive: true });
    fs.symlinkSync(TOOL, path.join(root, 'node_modules/@galanov-and-co/i18n-cli'));
  }
  return root;
}

describe('i18n rule — the locales shape', () => {
  it('reports what gco-doctor 3.0.0 reports, with the pseudo-locale action reworded', async () => {
    // Recorded from the rule at gco-doctor-v3.0.0 (tools/gco-doctor/src/rules/i18n.ts blob 021809e1); the two
    // pseudo-locale `action` strings were reworded since, when the rule stopped citing `portfolio/rules/i18n.md` §1.
    const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'i18n-old-shape.expected.json'), 'utf-8')) as unknown;
    expect(await run(path.join(FIXTURES, 'i18n-old-shape'))).toEqual(expected);
  });
});

describe('i18n rule — the maxTier shape', () => {
  it('passes a product whose tool preflight passes', async () => {
    expect(await run(newShapeProduct(true))).toEqual([]);
  });

  it("reports the tool's preflight problems, each with its file and fix, and the merge recovery once", async () => {
    const root = newShapeProduct(true);
    fs.writeFileSync(path.join(root, 'i18n/brief.md'), '');
    fs.appendFileSync(path.join(root, 'frontend/src/i18n/locales.ts'), '// edited\n');
    fs.appendFileSync(path.join(root, 'frontend/src/i18n/messages.d.ts'), '// edited\n');
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'i18n/translate.lock'), 'utf-8')) as { files: Record<string, string> };
    const recorded = ['i18n/translate.lock', ...Object.keys(lock.files).sort()].join(' ');
    const results = await run(root);
    expect(results).toEqual([
      {
        resource: 'project',
        file: 'frontend/src/i18n/locales.ts',
        message: 'edited by hand; sync owns this file.',
        action:
          'restore it (git checkout -- frontend/src/i18n/locales.ts), make the change in .gco.spec.json, then run sync. ' +
          'If this follows a merge, see the merge recovery below.',
      },
      {
        resource: 'project',
        file: 'frontend/src/i18n/messages.d.ts',
        message: 'edited by hand; sync owns this file.',
        action:
          'restore it (git checkout -- frontend/src/i18n/messages.d.ts), make the change in .gco.spec.json, then run sync. ' +
          'If this follows a merge, see the merge recovery below.',
      },
      { resource: 'project', file: 'i18n/brief.md', message: 'empty.', action: 'write the product brief.' },
      // The tool's merge recovery: one entry, last, readable on its own.
      {
        resource: 'project',
        file: 'i18n/translate.lock',
        message:
          'merge recovery, for each refusal above that follows a merge: take every file the lock records from one side, keeping the merged i18n/en.json.',
        action:
          `run git restore --source=<side> --staged --worktree -- ${recorded}, then gco-i18n sync and gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>, ` +
          'where <side> is HEAD^1 for yours or HEAD^2 for theirs once the merge is committed, HEAD or MERGE_HEAD before.',
        severity: 'warn',
      },
    ]);
    // The doctor's error count is the tool's own: three problems, and the recovery is no error.
    const tool = spawnSync(process.execPath, [path.join(TOOL, 'dist/cli.js'), 'preflight', '--root', root], { encoding: 'utf-8' });
    expect(tool.stderr.split('\n')[0]).toBe('i18n: 3 problems, nothing was changed');
    const { output } = formatResults('web-only', await readManifest(root), results);
    expect(output.split('\n').at(-1)).toBe('Summary: 3 errors, 1 warning in 1 resource');
  });

  const NOT_INSTALLED = [
    {
      resource: 'project',
      file: 'package.json',
      message:
        'the .gco.spec.json i18n block has the maxTier shape, which @galanov-and-co/i18n-cli checks, and it is not installed',
      action: 'Add @galanov-and-co/i18n-cli to the root devDependencies (pnpm add -D -w @galanov-and-co/i18n-cli)',
    },
  ];

  it('names the package when the product has not installed the tool, and runs none of the locales checks', async () => {
    expect(await run(newShapeProduct(false))).toEqual(NOT_INSTALLED);
  });

  it('does not take a tool installed above the project root for the product\'s own', async () => {
    const root = newShapeProduct(false);
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-doctor-i18n-outer-'));
    roots.push(outer);
    fs.mkdirSync(path.join(outer, 'node_modules/@galanov-and-co'), { recursive: true });
    fs.symlinkSync(TOOL, path.join(outer, 'node_modules/@galanov-and-co/i18n-cli'));
    const inner = path.join(outer, 'product');
    fs.renameSync(root, inner);
    expect(fs.existsSync(path.join(outer, 'node_modules/@galanov-and-co/i18n-cli/package.json'))).toBe(true);
    expect(await run(inner)).toEqual(NOT_INSTALLED);
  });
});
