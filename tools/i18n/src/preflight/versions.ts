/**
 * The Versions row: the running tool must be the one the product installed, and each installed
 * `@galanov-and-co/i18n` must read the catalogs the tool compiles: the same major, and no older a minor (the same minor
 * on 0.x). The installed version (the pnpm lockfile's resolution) stands for the product's pin; a product with nothing
 * installed yet has nothing to compare.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import type { Problem } from '../problem.js';
import type { Product } from '../product.js';

const require = createRequire(import.meta.url);

const versionAt = (file: string): string | undefined =>
  existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version : undefined;

/** The version in the nearest package.json named `name` above a resolved entry file (i18n exports no `./package.json`). */
function packageVersion(entry: string, name: string): string {
  for (let dir = path.dirname(entry); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const file = path.join(dir, 'package.json');
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name?: string; version?: string };
    if (pkg.name === name) return pkg.version ?? '';
  }
  throw new Error(`no ${name} package.json above ${entry}`);
}

export const TOOL = { name: '@galanov-and-co/i18n-tool', version: versionAt(require.resolve('../../package.json')) ?? '' };
export const RUNTIME = {
  name: '@galanov-and-co/i18n',
  version: packageVersion(require.resolve('@galanov-and-co/i18n/build'), '@galanov-and-co/i18n'),
};

/** Whether a runtime at `installed` reads what one at `compiled` wrote: semver-compatible, and not older. */
export function readsCatalogsOf(installed: string, compiled: string): boolean {
  const [major, minor] = installed.split('.').map(Number);
  const [cMajor, cMinor] = compiled.split('.').map(Number);
  if (major === undefined || minor === undefined || cMajor === undefined || cMinor === undefined) return false;
  if (major !== cMajor) return false;
  return major === 0 ? minor === cMinor : minor >= cMinor;
}

export function versionProblems(product: Product): Problem[] {
  const problems: Problem[] = [];
  const installed = (dir: string, name: string): string | undefined =>
    versionAt(path.join(product.root, dir, 'node_modules', name, 'package.json'));
  const tool = installed('.', TOOL.name);
  if (tool !== undefined && tool !== TOOL.version) {
    problems.push({
      file: 'package.json',
      key: TOOL.name,
      problem: `this is gco-i18n ${TOOL.version}; the product installed ${tool}.`,
      fix: 'run the product\'s own tool: pnpm install, then pnpm exec gco-i18n.',
    });
  }
  for (const dir of ['.', ...product.components.map((c) => c.path)]) {
    const runtime = installed(dir, RUNTIME.name);
    if (runtime !== undefined && !readsCatalogsOf(runtime, RUNTIME.version)) {
      problems.push({
        file: path.posix.join(dir, 'package.json'),
        key: RUNTIME.name,
        problem: `installed ${runtime}; gco-i18n ${TOOL.version} compiles for ${RUNTIME.version}.`,
        fix: `install ${RUNTIME.name} ^${RUNTIME.version} there, or the gco-i18n release built on ${runtime}.`,
      });
    }
  }
  return problems;
}
