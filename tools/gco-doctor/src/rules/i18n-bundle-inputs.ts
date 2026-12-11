import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { carriesI18n } from '../manifest.js';
import type { Component } from '../manifest.js';
import type { RuleResult } from '../types.js';

/**
 * The bundle-input gate (`gco-i18n bundle-inputs`) refuses a Worker script built from the product's catalogs or
 * FormatJS locale data. Its own build script runs it, so a component whose build does not is built unguarded.
 *
 * It applies to each component whose build makes a Worker script that can carry them: a `worker` with `"i18n": true`,
 * and a `website` in SSR mode. A static website's Worker script bundles only its locale router, which imports
 * routing and no catalog or FormatJS data; a worker without the flag has no catalog to keep out.
 */
const GATE = /(?:^|[\s;&|(])gco-i18n\s+bundle-inputs(?:\s|$)/;

/**
 * `pnpm [flags] x`, `pnpm [flags] run [flags] x`, `npm [flags] run [flags] x`: the same package's script names a
 * script body runs.
 * A flag is one token (`--silent`, `--if-present`, `--reporter=silent`); a flag whose value is a separate token
 * (`--filter web build`) is read as the script name, and a filtered call runs another package's script anyway.
 */
const SCRIPT_CALL = /(?:^|[\s;&|(])(?:pnpm(?:\s+-\S+)*(?:\s+run)?|npm(?:\s+-\S+)*\s+run)(?:\s+-\S+)*\s+(\w[\w:.-]*)/g;

/**
 * A website's mode file, component-relative: a one-line re-export that `pnpm mode:static` and `pnpm mode:ssr` write,
 * read the way the website's own `scripts/frontend-mode.ts` reads it. A scaffolded website ships it naming static
 * mode. It is what the website's own build reads, so the rule reads it rather than infer the mode from the Cloudflare
 * adapter, which a project can declare in either mode.
 */
export const FRONTEND_MODE_FILE = 'src/config/frontend-mode.ts';

/** The mode a mode file's source names, or `unknown` when it names neither. */
export function frontendMode(source: string): 'static' | 'ssr' | 'unknown' {
  if (source.includes('./modes/static.ts')) return 'static';
  if (source.includes('./modes/ssr-workers.ts')) return 'ssr';
  return 'unknown';
}

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const ADAPTER = '@astrojs/cloudflare';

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

/**
 * Whether the component's build makes a Worker script the gate guards, or why that cannot be told: a worker always,
 * a website in SSR mode. A website without a mode file is outside the mode switch (built by hand, or older than it);
 * for it the Cloudflare adapter is the signal. A mode file that cannot be read, or
 * that names neither mode, cannot be told.
 */
async function buildsWorkerScript(
  projectRoot: string,
  component: Component,
  pkg: PackageJson,
): Promise<boolean | { reason: string }> {
  if (component.type === 'worker') return true;
  if (component.type !== 'website') return false;
  let source: string;
  try {
    source = await readFile(path.join(projectRoot, component.path, FRONTEND_MODE_FILE), 'utf-8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return ADAPTER in { ...pkg.dependencies, ...pkg.devDependencies };
    return { reason: `cannot be read (${code ?? String(error)})` };
  }
  const mode = frontendMode(source);
  if (mode === 'unknown') return { reason: "re-exports neither './modes/static.ts' nor './modes/ssr-workers.ts'" };
  return mode === 'ssr';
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
    const builds = await buildsWorkerScript(projectRoot, component, pkg);
    if (typeof builds === 'object') {
      results.push({
        resource: component.path,
        file: FRONTEND_MODE_FILE,
        message: `${builds.reason}, so whether the build makes a Worker script that needs the bundle-input gate cannot be told`,
        action: 'Run `pnpm mode:static` or `pnpm mode:ssr` to rewrite it, or make it a readable file; it is not hand-edited',
      });
      continue;
    }
    if (!builds || buildRunsGate(pkg.scripts ?? {})) continue;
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
