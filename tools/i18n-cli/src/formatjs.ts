/**
 * Whose FormatJS a component's data comes from (gco-devkit#893). A web page or a Worker loads the data sync writes
 * with its own install's classes, and a mobile app registers its own install's `locale-data` files, so sync reads each
 * component's FormatJS from its own directory, as Node resolves it there: data and runtime then match by construction.
 * A component that resolves no install of some package it needs (before its first install, or under a filtered one)
 * gets the tool's own install's instead; sync says so, and the preflight then holds its installs to that release.
 */
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { MOBILE_DATA_PACKAGES, browserFormatDataSets } from '@galanov-and-co/i18n/build';
import { formatDataSets } from '@galanov-and-co/i18n/registry';
import type { FormatDataSet } from '@galanov-and-co/i18n/registry';

import type { Component } from './product.js';

/** The FormatJS package each data set sync writes for a web page or a Worker comes through. */
export const SET_PACKAGES: readonly (readonly [FormatDataSet, string])[] = [
  ['date', '@formatjs/intl-datetimeformat'],
  ['number', '@formatjs/intl-numberformat'],
  ['relativeTime', '@formatjs/intl-relativetimeformat'],
  ['list', '@formatjs/intl-listformat'],
];

/** Whether sync writes `set`'s FormatJS data for `tag` into a component of `type`. */
export function writes(type: string, tag: string, set: FormatDataSet): boolean {
  if (type !== 'frontend' && type !== 'worker') return false;
  return formatDataSets(tag, 'workerd').includes(set) || (type === 'frontend' && browserFormatDataSets(tag).includes(set));
}

/** The nearest `node_modules/<pkg>` from `dir` up that holds a package.json, as its real path; undefined for none. */
function nearestInstall(dir: string, pkg: string): string | undefined {
  for (let abs = dir; ; abs = path.dirname(abs)) {
    const at = path.join(abs, 'node_modules', pkg);
    if (existsSync(path.join(at, 'package.json'))) return realpathSync(at);
    if (path.dirname(abs) === abs) return undefined;
  }
}

/**
 * `require.resolve` from a module in directory `dir`, held to the nearest install of the id's package from `dir` up,
 * as a bundler resolves it. Node alone would also take a file through `NODE_PATH`, which pnpm sets for every bin it
 * runs (its hidden hoisted install) and no bundler reads: such a file is not the component's, and is refused.
 */
export const resolveFrom =
  (dir: string) =>
  (id: string): string => {
    const pkg = id.split('/').slice(0, id.startsWith('@') ? 2 : 1).join('/');
    const install = nearestInstall(dir, pkg);
    // Real, as `install` is: under NODE_PRESERVE_SYMLINKS Node returns a pnpm install's linked path.
    const file = realpathSync(createRequire(path.join(dir, 'noop.js')).resolve(id));
    if (install === undefined || !file.startsWith(install + path.sep)) {
      throw Object.assign(new Error(`Cannot find module '${id}' in an install from ${dir}`), { code: 'MODULE_NOT_FOUND' });
    }
    return file;
  };

function installedFrom(dir: string, pkg: string): boolean {
  try {
    resolveFrom(dir)(pkg);
    return true;
  } catch {
    return false;
  }
}

/** The FormatJS packages `component` needs for `shipped`: those whose data sync writes it, or a mobile app registers. */
function needed(component: Component, shipped: readonly string[]): readonly string[] {
  if (component.type === 'mobile') return shipped.length === 0 ? [] : [...new Set(MOBILE_DATA_PACKAGES.map(([pkg]) => pkg))];
  return SET_PACKAGES.filter(([set]) => shipped.some((tag) => writes(component.type, tag, set))).map(([, pkg]) => pkg);
}

/**
 * The absolute directory sync reads `component`'s FormatJS from for `shipped`: its own, when every package it needs
 * resolves to an install from there up (`resolveFrom`); undefined when one does not, and the tool's own install is
 * read instead. A component that needs none reads its own.
 */
export function formatJsFrom(root: string, component: Component, shipped: readonly string[]): string | undefined {
  const dir = path.resolve(root, component.path);
  return needed(component, shipped).every((pkg) => installedFrom(dir, pkg)) ? dir : undefined;
}
