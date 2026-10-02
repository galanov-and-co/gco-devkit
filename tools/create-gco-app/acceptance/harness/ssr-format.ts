/**
 * The `ssr-format` fixture (phase-11-scaffolder.md step 32, decisions.md PD-84): a page that formats a number and a
 * date through the server `t` alone and hands a third formatted message to a compiled island. Its static build (the
 * twin, formatted in Node) and its SSR build (formatted in workerd per request) must print the same text. The
 * templates never emit it; `installSsrFormat` copies it into a scaffold's frontend.
 */
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { SSR_FORMAT_PATTERN_TYPES } from '../fixtures/ssr-format/frontend/pattern-types.js';
import { DEVKIT_ROOT, PACKAGE_ROOT } from './devkit-root.js';
import { runCommand } from './exec.js';

export const SSR_FORMAT_FIXTURE = path.join(PACKAGE_ROOT, 'acceptance', 'fixtures', 'ssr-format');
/** Where the island's module lands in the frontend. */
export const SSR_FORMAT_MODULE = path.join('src', 'modules', 'ssr-format');
/** The page's elements, each `<output data-ssr-format="<name>">`: the island's `label` and `live` included. */
export const SSR_FORMAT_ELEMENTS = ['count', 'date', 'label', 'live'] as const;
export type SsrFormatElement = (typeof SSR_FORMAT_ELEMENTS)[number];

type Entries = Record<string, unknown>;

/**
 * Copies the fixture in: the island and its declared type under `src/modules/ssr-format/`, the page and its meta
 * under `src/pages/[locale]/`, and the fixture's three keys merged into the product's `en` and `hy` catalogs (the
 * `hy` values are `manual`, so translation leaves them as written). Run `fillCatalogs` and `writeSsrFormatData` after.
 */
export async function installSsrFormat(projectRoot: string, frontendRoot: string): Promise<void> {
  const module = path.join(frontendRoot, SSR_FORMAT_MODULE);
  await mkdir(module, { recursive: true });
  for (const file of ['SsrFormat.svelte', 'pattern-types.ts']) {
    await cp(path.join(SSR_FORMAT_FIXTURE, 'frontend', file), path.join(module, file));
  }
  for (const file of ['ssr-format.astro', '_ssr-format.meta.ts']) {
    await cp(path.join(SSR_FORMAT_FIXTURE, 'frontend', file), path.join(frontendRoot, 'src', 'pages', '[locale]', file));
  }
  const keys = JSON.parse(await readFile(path.join(SSR_FORMAT_FIXTURE, 'i18n.json'), 'utf-8')) as Record<string, Entries>;
  for (const [language, entries] of Object.entries(keys)) {
    const catalogPath = path.join(projectRoot, 'i18n', `${language}.json`);
    const catalog = JSON.parse(await readFile(catalogPath, 'utf-8')) as Entries;
    await writeFile(catalogPath, `${JSON.stringify({ ...catalog, ...entries }, null, 2)}\n`, 'utf-8');
  }
}

/**
 * Fills every language's missing keys with this checkout's `gco-i18n` translate run on its fake client, which
 * calls no model: a static build renders every shipped language, and `t` throws on a missing key. Returns the run's
 * summary; throws on a problem.
 */
export async function fillCatalogs(projectRoot: string, scratchDir: string): Promise<string> {
  const source = path.join(DEVKIT_ROOT, 'tools', 'i18n', 'src', 'translate');
  const script = path.join(scratchDir, 'ssr-format-fill.mts');
  await writeFile(
    script,
    [
      `import { translate } from ${JSON.stringify(path.join(source, 'run.ts'))};`,
      `import { fakeClient } from ${JSON.stringify(path.join(source, 'client.ts'))};`,
      "const cell = { row: 'default', provider: 'claude', model: 'fake', effort: 'high' } as const;",
      `const result = await translate(${JSON.stringify(projectRoot)}, { client: fakeClient(), cells: { translator: cell, reviewer: cell } });`,
      'if (result.problems.length > 0) throw new Error(JSON.stringify(result.problems));',
      'console.log(JSON.stringify({ calls: result.calls, written: result.written.length }));',
    ].join('\n'),
    'utf-8',
  );
  const tsx = path.join(PACKAGE_ROOT, 'node_modules', '.bin', 'tsx');
  const result = await runCommand(tsx, [script], { cwd: projectRoot, timeout: 5 * 60_000 });
  if (result.exitCode !== 0) throw new Error(`the fake translate run failed:\n${result.output.slice(-3000)}`);
  return result.stdout.trim();
}

/**
 * Writes the island's compiled number module, `./format-data/hy.js`, with the scaffold's installed
 * `@galanov-and-co/i18n/build`, for the declared type alone. Returns the files written.
 */
export async function writeSsrFormatData(frontendRoot: string): Promise<string[]> {
  const dir = path.join(SSR_FORMAT_MODULE, 'format-data');
  const script = [
    "import { writeCompiledNumber } from '@galanov-and-co/i18n/build';",
    `console.log(JSON.stringify(writeCompiledNumber(['hy'], ${JSON.stringify(SSR_FORMAT_PATTERN_TYPES)}, ${JSON.stringify(dir)})));`,
  ].join('\n');
  const result = await runCommand('node', ['--input-type=module', '-e', script], { cwd: frontendRoot, timeout: 60_000 });
  if (result.exitCode !== 0) throw new Error(`writeCompiledNumber failed:\n${result.output.slice(-3000)}`);
  return JSON.parse(result.stdout) as string[];
}

/** Each element's text as the HTML carries it, entities and isolates included; throws naming any element absent. */
export function ssrFormatElements(html: string, label: string): Record<SsrFormatElement, string> {
  const found = {} as Record<SsrFormatElement, string>;
  for (const name of SSR_FORMAT_ELEMENTS) {
    const matches = [...html.matchAll(new RegExp(`<output data-ssr-format="${name}">([^<]*)</output>`, 'g'))];
    if (matches.length !== 1) throw new Error(`${label}: expected one ${name} element, found ${matches.length}`);
    found[name] = matches[0]?.[1] ?? '';
  }
  return found;
}

/** Throws naming every element whose SSR text differs from the static twin's, with both texts. */
export function assertSameElements(
  twin: Record<SsrFormatElement, string>,
  served: Record<SsrFormatElement, string>,
): void {
  const differ = SSR_FORMAT_ELEMENTS.filter((name) => twin[name] !== served[name]);
  if (differ.length > 0) {
    const lines = differ.map((name) => `  ${name}: static ${JSON.stringify(twin[name])}, SSR ${JSON.stringify(served[name])}`);
    throw new Error(`the SSR hy page differs from its static twin:\n${lines.join('\n')}`);
  }
}
