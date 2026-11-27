import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { carriesI18n } from '../manifest.js';
import type { Component } from '../manifest.js';
import type { RuleResult } from '../types.js';

/**
 * The bundle-input gate (`gco-i18n bundle-inputs`) refuses a Worker script built from the product's catalogs or
 * FormatJS locale data. Its own build script runs it, so a component whose build does not is built unguarded.
 *
 * It applies to each component whose build makes a Worker script: a `worker` with `"i18n": true`, and a `website`
 * on Astro's Cloudflare adapter (SSR mode). A static website deploys assets only and has no script to check; a worker
 * without the flag has no catalog to keep out.
 */
const GATE = /(?:^|[\s;&|(])gco-i18n\s+bundle-inputs(?:\s|$)/;

/**
 * `pnpm [flags] x`, `pnpm [flags] run [flags] x`, `npm [flags] run [flags] x`: the same package's script names a
 * script body runs.
 * A flag is one token (`--silent`, `--if-present`, `--reporter=silent`); a flag whose value is a separate token
 * (`--filter web build`) is read as the script name, and a filtered call runs another package's script anyway.
 */
const SCRIPT_CALL = /(?:^|[\s;&|(])(?:pnpm(?:\s+-\S+)*(?:\s+run)?|npm(?:\s+-\S+)*\s+run)(?:\s+-\S+)*\s+(\w[\w:.-]*)/g;

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/** Whether `build`, or a script it runs by name, runs the gate. */
export function buildRunsGate(scripts: Record<string, string>): boolean {
  const seen = new Set<string>();
  const queue = ['build'];
  while (queue.length > 0) {
    const name = queue.shift()!;
    if (seen.has(name)) continue;
    seen.add(name);
    if (!Object.hasOwn(scripts, name)) continue;
    const body = scripts[name]!;
    if (GATE.test(body)) return true;
    for (const call of body.matchAll(SCRIPT_CALL)) queue.push(call[1]!);
  }
  return false;
}

function buildsWorkerScript(component: Component, pkg: PackageJson): boolean {
  if (component.type === 'worker') return true;
  if (component.type !== 'website') return false;
  return '@astrojs/cloudflare' in { ...pkg.dependencies, ...pkg.devDependencies };
}

export async function bundleInputGate(projectRoot: string, components: Component[]): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  for (const component of components) {
    if ((component.type !== 'worker' && component.type !== 'website') || !carriesI18n(component)) continue;
    let pkg: PackageJson;
    try {
      pkg = JSON.parse(await readFile(path.join(projectRoot, component.path, 'package.json'), 'utf-8')) as PackageJson;
    } catch {
      continue;
    }
    if (!buildsWorkerScript(component, pkg) || buildRunsGate(pkg.scripts ?? {})) continue;
    results.push({
      resource: component.path,
      file: 'package.json',
      message:
        'the build script does not run the bundle-input gate (gco-i18n bundle-inputs), so a catalog or FormatJS locale data can reach the Worker script unchecked',
      action:
        component.type === 'worker'
          ? 'Run `gco-i18n bundle-inputs --metafile <f>` after `wrangler deploy --dry-run --metafile=<f>` in the build script'
          : "Run `gco-i18n bundle-inputs --record <f>` on the record @galanov-and-co/i18n/build's bundleInputsPlugin writes, after `astro build` in the build script",
    });
  }
  return results;
}
