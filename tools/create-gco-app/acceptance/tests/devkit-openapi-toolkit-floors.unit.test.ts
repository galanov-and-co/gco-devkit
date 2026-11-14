/**
 * The template catalog must never declare a LOWER floor than
 * `@galanov-and-co/openapi-toolkit` declares for a package both of them name.
 *
 * WHY. A scaffold gets two copies of these packages: the toolkit's own, resolved
 * through the toolkit's published `dependencies`, and a DIRECT one from the
 * template's default `catalog:` — and the direct copy is the one a scaffolded
 * project's `pnpm exec orval` / `redocly` runs. Raising the toolkit's floor past
 * an advisory (gco-devkit#378) moves only the toolkit's copy; a catalog floor left
 * behind keeps every new scaffold's direct copy free to sit on the vulnerable
 * version the toolkit just moved off. The floors live in two files that no
 * other gate compares, so the drift is silent.
 *
 * The intersection is pinned by name, so a change that empties the comparison
 * (a renamed catalog key, a parser that reads nothing) fails here instead of
 * passing over zero pairs. A range in either place that is not `^x.y.z` is an
 * offender rather than a skip: a floor this test cannot read is not a floor it
 * has checked.
 *
 * A devkit-owned unit test rather than a structure-tier acceptance test: it reads
 * `DEVKIT_ROOT` only and never a generated scaffold, so it belongs where the
 * default `pnpm test` gates it on every pull request
 * (`devkit/how-to/update-acceptance-suite.md`, "Tiering"). It imports the LEAF
 * harness module for the root path, never `harness/index.ts`, whose barrel
 * installs process-level signal handlers at import time.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const TOOLKIT_MANIFEST = path.join(DEVKIT_ROOT, 'packages/openapi-toolkit/package.json');
const TEMPLATE_WORKSPACE = path.join(
  DEVKIT_ROOT,
  'tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml',
);

type Version = readonly [number, number, number];

/** The floor of a `^MAJOR.MINOR.PATCH` range, or `null` for any other shape. */
function caretFloor(range: string): Version | null {
  const match = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isBelow(a: Version, b: Version): boolean {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}

async function toolkitDependencies(): Promise<Record<string, string>> {
  const manifest = JSON.parse(await readFile(TOOLKIT_MANIFEST, 'utf-8')) as {
    dependencies?: Record<string, string>;
  };
  return manifest.dependencies ?? {};
}

async function templateCatalog(): Promise<Record<string, string>> {
  const workspace = parseYaml(await readFile(TEMPLATE_WORKSPACE, 'utf-8')) as {
    catalog?: Record<string, string>;
  };
  return workspace.catalog ?? {};
}

describe('template catalog floors vs openapi-toolkit floors', () => {
  it('compares exactly the packages both declare', async () => {
    const toolkit = await toolkitDependencies();
    const catalog = await templateCatalog();

    const shared = Object.keys(toolkit)
      .filter((name) => Object.hasOwn(catalog, name))
      .sort();

    expect(shared).toEqual(['@redocly/cli', 'orval', 'tsx']);
  });

  it('never declares a catalog floor below the toolkit floor', async () => {
    const toolkit = await toolkitDependencies();
    const catalog = await templateCatalog();

    const offenders: string[] = [];
    for (const name of Object.keys(toolkit).sort()) {
      if (!Object.hasOwn(catalog, name)) continue;
      const toolkitRange = toolkit[name] ?? '';
      const catalogRange = catalog[name] ?? '';
      const toolkitFloor = caretFloor(toolkitRange);
      const catalogFloor = caretFloor(String(catalogRange));
      if (toolkitFloor === null || catalogFloor === null) {
        offenders.push(`${name} unreadable: catalog ${catalogRange}, toolkit ${toolkitRange}`);
      } else if (isBelow(catalogFloor, toolkitFloor)) {
        offenders.push(`${name} catalog ${catalogRange} < toolkit ${toolkitRange}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
