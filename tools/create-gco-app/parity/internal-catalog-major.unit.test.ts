/**
 * No first-party catalog pin may sit a MAJOR behind the package it names.
 *
 * WHY THIS IS A GUARD AND NOT A TIDINESS RULE. The acceptance suite links the
 * current devkit checkout into every scaffold (`useLocalDeps`), which is right —
 * it exercises the template against the code under development. The cost is that
 * the suite NEVER INSTALLS WHAT THE CATALOG PINS. A first-party pin can therefore
 * name a major whose contract nothing in this repository has ever run, and every
 * row stays green while real projects scaffold against it.
 *
 * That is not hypothetical. `@galanov-and-co/check-stale-overrides` sat at
 * `^2.0.1` after the workspace package went to 3.0.0. 2.x reads `pnpm.overrides`
 * from the root `package.json`; pnpm 11 ignores that block and the template does
 * not emit one, so every scaffolded project ran a green override check that had
 * inspected nothing, for months, past a suite built to catch exactly that
 * (gco-devkit#501).
 *
 * A MAJOR is the line because a major is where the contract moves — exit codes,
 * the file read, the shape of the output. Minor and patch drift is left to
 * `sync:internal-deps:check`, which reports it without blocking.
 *
 * The remedy is always the same and is never to edit this file:
 *
 *   pnpm --filter @galanov-and-co/create-gco-app sync:internal-deps
 */

import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');
const CATALOG_FILE = path.join(PACKAGE_ROOT, 'dependencies/pnpm/pnpm-workspace.yaml');
const INTERNAL_DIRS = ['packages', 'tools', 'configs'] as const;
const INTERNAL_SCOPE = '@galanov-and-co/';

/** Every first-party package in this monorepo, name → its own `version`. */
async function workspaceVersions(): Promise<Map<string, string>> {
  const versions = new Map<string, string>();
  for (const dir of INTERNAL_DIRS) {
    let entries: string[];
    try {
      entries = await readdir(path.join(REPO_ROOT, dir));
    } catch {
      continue;
    }
    for (const entry of entries) {
      const pkgPath = path.join(REPO_ROOT, dir, entry, 'package.json');
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(await readFile(pkgPath, 'utf-8')) as {
        name?: string;
        version?: string;
      };
      if (pkg.name?.startsWith(INTERNAL_SCOPE) === true && typeof pkg.version === 'string') {
        versions.set(pkg.name, pkg.version);
      }
    }
  }
  return versions;
}

/** The leading integer of a version or of a `^`/`~`-prefixed range. */
function majorOf(spec: string): number {
  const match = /(\d+)/.exec(spec);
  if (match?.[1] === undefined) {
    throw new Error(`Cannot read a major from "${spec}"`);
  }
  return Number(match[1]);
}

describe('first-party catalog pins', () => {
  it('names no package a major behind its workspace version', async () => {
    const catalog = parse(await readFile(CATALOG_FILE, 'utf-8')) as {
      catalog: Record<string, string>;
    };
    const versions = await workspaceVersions();

    const pinned = Object.entries(catalog.catalog).filter(([name]) =>
      name.startsWith(INTERNAL_SCOPE),
    );

    // Non-vacuity: a catalog that stopped carrying first-party entries, or a
    // repository walk that found no packages, would make the loop below pass
    // over nothing. Both have to be non-empty for the assertion to mean
    // anything, and the exact members are not pinned — packages come and go.
    expect(pinned.length).toBeGreaterThan(0);
    expect(versions.size).toBeGreaterThan(0);

    const behind = pinned
      .filter(([name]) => versions.has(name))
      .filter(([name, range]) => majorOf(range) < majorOf(versions.get(name) ?? ''))
      .map(([name, range]) => `${name}: catalog ${range}, workspace ${versions.get(name) ?? ''}`);

    expect(
      behind,
      'A scaffolded project would install a first-party major that nothing in this ' +
        'repository runs — `useLocalDeps` links the workspace copy, so the acceptance ' +
        'suite cannot see the difference (gco-devkit#501). Fix with:\n' +
        '  pnpm --filter @galanov-and-co/create-gco-app sync:internal-deps',
    ).toEqual([]);
  });
});
