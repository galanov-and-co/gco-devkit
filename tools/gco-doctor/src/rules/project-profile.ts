import fs from 'node:fs';
import path from 'node:path';

import type { Rule, RuleResult } from '../types.js';

/**
 * project-profile — advisory checks that a project is wired for the wiki-native
 * model (centralized `gco-wiki` corpus, no local `docs/` tree).
 *
 * Every check is **warn severity by design**: pre-wiki projects and the devkit
 * itself still carry a `docs/` tree and lack wiki wiring, and must not hard-fail.
 * The rule nudges toward the target state without breaking existing repos.
 *
 * Checks:
 *   1. No local `docs/` directory (knowledge lives in the wiki corpus).
 *   2. A `gco-wiki` checkout is reachable (workspace walk-up or `GCO_WIKI_PATH`)
 *      and the project's `<name>` section exists within it.
 *   3. `.claude/settings.json` wires the wiki as an additional directory
 *      (`permissions.additionalDirectories` referencing `gco-wiki`).
 */

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolve a reachable `gco-wiki` checkout for a project at `projectRoot`.
 * Mirrors the seeder / MCP server resolution: workspace walk-up FIRST (a sibling
 * `gco-wiki` checkout under a shared root such as `~/Code/gco/`), then the
 * `GCO_WIKI_PATH` env override (checkout root or the `.../wiki` corpus dir).
 * Returns the checkout root (the dir containing `wiki/`), or null.
 */
export function findWikiCheckout(projectRoot: string): string | null {
  let dir = path.dirname(path.resolve(projectRoot));
  for (;;) {
    const candidate = path.join(dir, 'gco-wiki');
    if (isDir(path.join(candidate, 'wiki'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  const envPath = process.env['GCO_WIKI_PATH'];
  if (envPath && envPath.length > 0) {
    const abs = path.resolve(envPath);
    if (isDir(path.join(abs, 'wiki'))) return abs;
    if (path.basename(abs) === 'wiki' && isDir(abs)) return path.dirname(abs);
  }

  return null;
}

/** Whether `.claude/settings.json` wires the wiki as an additional directory. */
function hasWikiWiring(projectRoot: string): boolean {
  const settingsPath = path.join(projectRoot, '.claude', 'settings.json');
  let raw: string;
  try {
    raw = fs.readFileSync(settingsPath, 'utf8');
  } catch {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  const permissions = (parsed as { permissions?: unknown }).permissions;
  const dirs = (permissions as { additionalDirectories?: unknown } | undefined)
    ?.additionalDirectories;
  if (!Array.isArray(dirs)) return false;
  return dirs.some((d) => typeof d === 'string' && d.includes('gco-wiki'));
}

export const projectProfileRule: Rule = {
  name: 'project-profile',
  run(projectRoot, manifest) {
    const results: RuleResult[] = [];

    // 1. No local docs/ tree — knowledge belongs in the wiki corpus.
    if (isDir(path.join(projectRoot, 'docs'))) {
      results.push({
        resource: 'project',
        file: 'docs/',
        message: 'Local `docs/` directory present — project knowledge now lives in the gco-wiki corpus',
        action: 'Move docs into the gco-wiki `<name>/` section and remove the local docs/ tree',
        severity: 'warn',
      });
    }

    // 2. gco-wiki checkout reachable + this project's section present.
    const checkout = findWikiCheckout(projectRoot);
    if (!checkout) {
      results.push({
        resource: 'project',
        file: '.gco.spec.json',
        message: 'No gco-wiki checkout reachable (workspace walk-up or GCO_WIKI_PATH)',
        action:
          'Clone gco-wiki beside this project (git clone https://github.com/galanov-and-co/gco-wiki) or set GCO_WIKI_PATH',
        severity: 'warn',
      });
    } else if (!isDir(path.join(checkout, 'wiki', manifest.name))) {
      results.push({
        resource: 'project',
        file: '.gco.spec.json',
        message: `gco-wiki checkout found but no "${manifest.name}" section exists in it`,
        action: `Seed the project section under ${path.join(checkout, 'wiki', manifest.name)}/`,
        severity: 'warn',
      });
    }

    // 3. Wiki wiring in .claude/settings.json.
    if (!hasWikiWiring(projectRoot)) {
      results.push({
        resource: 'project',
        file: '.claude/settings.json',
        message: 'Wiki wiring absent — permissions.additionalDirectories does not reference gco-wiki',
        action: 'Add "../gco-wiki" to permissions.additionalDirectories in .claude/settings.json',
        severity: 'warn',
      });
    }

    return Promise.resolve(results);
  },
};
