/**
 * The `i18n` rule on `.gco.spec.json`'s `i18n` block: the maxTier shape is the i18n tool's preflight, run from the
 * product's own install; any other block, or none, fails with the refusal the tool gives.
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

const TOOL = path.dirname(createRequire(import.meta.url).resolve('@galanov-and-co/i18n-cli/package.json'));
/** Resolves FormatJS as the tool's i18n does: the release sync writes a product's data with. */
const i18nRequire = createRequire(createRequire(path.join(TOOL, 'package.json')).resolve('@galanov-and-co/i18n/build'));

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
  // The preflight refuses a page whose sync-written format data has no FormatJS install or declaration: stub
  // the release sync writes it with.
  for (const pkg of FORMATJS) {
    const manifest = path.join(path.dirname(i18nRequire.resolve(pkg)), 'package.json');
    const { version } = JSON.parse(fs.readFileSync(manifest, 'utf-8')) as { version: string };
    fs.mkdirSync(path.join(root, 'node_modules', pkg), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg, version }));
  }
  const sync = spawnSync(process.execPath, [path.join(TOOL, 'dist/cli.js'), 'sync', '--root', root], { encoding: 'utf-8' });
  expect(sync.status, sync.stderr).toBe(0);
  // Its one website wired for the pseudo-locale sweep, its e2e run and the scans, as a scaffold is; i18n-pseudo-wiring.unit.test.ts
  // tests that check.
  fs.mkdirSync(path.join(root, 'e2e'));
  fs.writeFileSync(path.join(root, 'e2e/i18n-sweep.e2e.test.ts'), '');
  fs.mkdirSync(path.join(root, '.github/workflows'), { recursive: true });
  // Each with the inputs its reusable declares: the e2e workflow has no pseudo scan, and runs e2e by default.
  const inputs: Record<string, string> = {
    'gco-website-ci.yml': 'enable-pseudo-scan: true',
    'gco-website-deploy-production.yml': 'enable-pseudo-scan: true',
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

/** A product whose `.gco.spec.json` carries `i18n` (no block when undefined), with the tool installed or not. */
function blockProduct(i18n: unknown, installed: boolean): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-doctor-i18n-block-'));
  roots.push(root);
  const spec = {
    name: 'demo',
    org: 'galanov-and-co',
    domain: 'demo.dev',
    ...(i18n === undefined ? {} : { i18n }),
    components: [{ name: 'web', type: 'website', path: 'website' }],
    databases: [],
  };
  fs.writeFileSync(path.join(root, '.gco.spec.json'), JSON.stringify(spec));
  fs.writeFileSync(path.join(root, 'package.json'), '{ "name": "demo", "private": true }\n');
  // The source catalog and the brief the tool's preflight asks of every product, so the block is all it reports.
  fs.mkdirSync(path.join(root, 'i18n'));
  fs.writeFileSync(path.join(root, 'i18n/en.json'), '{}\n');
  fs.writeFileSync(path.join(root, 'i18n/brief.md'), 'A demo product.\n');
  if (installed) {
    fs.mkdirSync(path.join(root, 'node_modules/@galanov-and-co'), { recursive: true });
    fs.symlinkSync(TOOL, path.join(root, 'node_modules/@galanov-and-co/i18n-cli'));
  }
  return root;
}

/** What `gco-i18n preflight --json` reports for the product, in the doctor's result shape. */
function toolProblems(root: string): unknown[] {
  const tool = spawnSync(process.execPath, [path.join(TOOL, 'dist/cli.js'), 'preflight', '--json', '--root', root], {
    encoding: 'utf-8',
  });
  const { problems } = JSON.parse(tool.stdout) as { problems: { file: string; key?: string; problem: string; fix: string }[] };
  return problems.map((p) => ({
    resource: 'project',
    file: p.file,
    message: p.key === undefined ? p.problem : `${p.key}: ${p.problem}`,
    action: p.fix,
  }));
}

describe('i18n rule — a block without maxTier', () => {
  const REFUSAL = [
    {
      resource: 'project',
      file: '.gco.spec.json',
      message: 'i18n: has no maxTier block; gco-i18n reads the registry shape, not a locales list.',
      action: 'replace i18n with { "defaultLocale": "en", "maxTier": <0-3> } (portfolio/rules/i18n.md).',
    },
  ];

  it.each([
    ['no i18n block', undefined],
    ['the locales shape', { defaultLocale: 'en', locales: ['en', 'en-XA'] }],
    ['a locales list beside maxTier', { defaultLocale: 'en', maxTier: 0, locales: ['en'] }],
    ['a block that is not an object', 'en'],
  ])('fails %s with the refusal gco-i18n gives, the tool installed or not', async (_, i18n) => {
    expect(toolProblems(blockProduct(i18n, false))).toEqual(REFUSAL);
    expect(await run(blockProduct(i18n, true))).toEqual(REFUSAL);
    expect(await run(blockProduct(i18n, false))).toEqual(REFUSAL);
  });
});

describe('i18n rule — the maxTier shape', () => {
  it('passes a product whose tool preflight passes', async () => {
    expect(await run(newShapeProduct(true))).toEqual([]);
  });

  it("reports the tool's preflight problems, each with its file and fix, and the merge recovery once", async () => {
    const root = newShapeProduct(true);
    fs.writeFileSync(path.join(root, 'i18n/brief.md'), '');
    fs.appendFileSync(path.join(root, 'website/src/i18n/locales.ts'), '// edited\n');
    fs.appendFileSync(path.join(root, 'website/src/i18n/messages.d.ts'), '// edited\n');
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'i18n/translate.lock'), 'utf-8')) as { files: Record<string, string> };
    const recorded = ['i18n/translate.lock', ...Object.keys(lock.files).sort()].join(' ');
    const results = await run(root);
    expect(results).toEqual([
      {
        resource: 'project',
        file: 'website/src/i18n/locales.ts',
        message: 'edited by hand; sync owns this file.',
        action:
          'restore it (git checkout -- website/src/i18n/locales.ts), make the change in .gco.spec.json, then run sync. ' +
          'If this follows a merge, see the merge recovery below.',
      },
      {
        resource: 'project',
        file: 'website/src/i18n/messages.d.ts',
        message: 'edited by hand; sync owns this file.',
        action:
          'restore it (git checkout -- website/src/i18n/messages.d.ts), make the change in .gco.spec.json, then run sync. ' +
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

  it('names the package when the product has not installed the tool, and reports nothing else', async () => {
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
