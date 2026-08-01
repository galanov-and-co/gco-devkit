/**
 * Unit coverage for the template-formatting gate.
 *
 * The gate itself answers "are the templates prettier-clean?". These tests
 * answer the two questions that decide whether that answer means anything:
 * is it looking at every workspace the generated project will check, and is it
 * asking the same prettier the generated project will ask?
 */

import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  TEMPLATE_FORMAT_CHECK_SCRIPT,
  findTemplateFormatWorkspaces,
  resolvePrettier,
  scaffoldCatalogPrettierRange,
} from './check-template-formatting.js';

describe('findTemplateFormatWorkspaces', () => {
  it('finds every template workspace the generated project prettier-checks', async () => {
    const workspaces = await findTemplateFormatWorkspaces();

    // Pinned as a set, not a count: a template that stops declaring
    // `format:check` silently shrinks the gate, and a count would still match
    // if another one was added in the same change.
    expect(workspaces.map((w) => w.dir)).toEqual([
      'components/frontend',
      'components/mobile',
      'components/worker',
      'root/e2e',
      'root/packages/openapi',
    ]);
  });

  it('runs exactly the command the templates declare', async () => {
    // The script executes a fixed argv rather than the declared string. That is
    // safe only while the two agree, so the agreement is the assertion.
    const workspaces = await findTemplateFormatWorkspaces();
    for (const workspace of workspaces) {
      expect(workspace.script, `templates/${workspace.dir}`).toBe(
        TEMPLATE_FORMAT_CHECK_SCRIPT,
      );
    }
  });

  it('excludes the project root, whose format:check is an aggregator', async () => {
    // `templates/root/package.json.eta` DOES declare `format:check` — as
    // `pnpm -r … run --if-present format:check`, which does not include the
    // workspace root itself. Prettier-checking `templates/root/**` here would
    // gate files no generated project ever checks.
    const workspaces = await findTemplateFormatWorkspaces();
    expect(workspaces.map((w) => w.dir)).not.toContain('root');
  });

  it('ignores a directory whose format:check does not run prettier', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cga-fmt-discovery-'));
    await mkdir(path.join(root, 'checked'), { recursive: true });
    await mkdir(path.join(root, 'aggregator'), { recursive: true });
    await writeFile(
      path.join(root, 'checked/package.json.eta'),
      '{ "scripts": { "format:check": "prettier --check ." } }',
    );
    await writeFile(
      path.join(root, 'aggregator/package.json'),
      '{ "scripts": { "format:check": "pnpm -r run --if-present format:check" } }',
    );

    expect((await findTemplateFormatWorkspaces(root)).map((w) => w.dir)).toEqual([
      'checked',
    ]);
  });
});

describe('prettier version agreement', () => {
  /** `3.9.6` → `[3, 9, 6]`. Missing or unparseable parts read as 0. */
  function parseVersion(version: string): [number, number, number] {
    const [major = 0, minor = 0, patch = 0] = version
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0);
    return [major, minor, patch];
  }

  /** True when `version` satisfies a `^x.y.z` range. No semver dependency needed. */
  function satisfiesCaret(version: string, range: string): boolean {
    if (!range.startsWith('^')) return version === range;
    const [major, minor, patch] = parseVersion(version);
    const [rMajor, rMinor, rPatch] = parseVersion(range.slice(1));
    if (major !== rMajor) return false;
    if (minor !== rMinor) return minor > rMinor;
    return patch >= rPatch;
  }

  it('runs a prettier the scaffold catalog would also install', async () => {
    // The one that bit: devkit's lockfile held prettier 3.8.3 (deduped from
    // another workspace package) while a scaffold created the same day resolved
    // 3.9.6, and the two disagree about the SAME template file in opposite
    // directions. The gate then reported a template defect that did not exist,
    // and "fixing" it would have broken the generated project's own
    // `format:check`. A skew here is indistinguishable from a real violation in
    // the output, so it has to be an assertion rather than a habit.
    const catalogRange = await scaffoldCatalogPrettierRange();
    const { version } = resolvePrettier();
    expect(
      satisfiesCaret(version, catalogRange),
      `devkit runs prettier ${version}, outside the scaffold catalog's ` +
        `${catalogRange} — every verdict this gate reaches describes a formatter ` +
        `no generated project uses`,
    ).toBe(true);
  });

  it('would catch a skew rather than shrugging at it', () => {
    // The comparison itself must invert, or the assertion above is decoration.
    expect(satisfiesCaret('3.9.6', '^3.8.3')).toBe(true);
    expect(satisfiesCaret('3.8.3', '^3.8.3')).toBe(true);
    expect(satisfiesCaret('3.8.2', '^3.8.3')).toBe(false);
    expect(satisfiesCaret('4.0.0', '^3.8.3')).toBe(false);
    expect(satisfiesCaret('2.9.9', '^3.8.3')).toBe(false);
  });
});
