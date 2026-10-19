/**
 * SSR mode formats as the static build does (phase-11-scaffolder.md step 32 and Q2, decisions.md PD-84): the
 * `ssr-format` fixture's `hy` page, built static (its twin, formatted in Node at build) and then switched with
 * `pnpm mode:ssr`, built, and served in workerd by `wrangler dev`, prints its number, its date and its island's
 * first-paint text exactly as the twin does, element by element. `hy` is a Tier 1 language workerd lacks, so the
 * SSR page formats only because the server `t` loads `hy`'s catalog and format data through `ASSETS`.
 *
 * Controls: the SSR server `t` swapped for `createT` over the catalog alone, on workerd's own `Intl`, prints English
 * or root and the comparison goes red naming the element; `/_i18n/intl/hy.json` deleted from the built assets makes
 * the page a 500 whose `wrangler dev` log names `CatalogNotFoundError` and the path; the server `t` built on
 * `@galanov-and-co/i18n/workers/lean`, the `catalogFor` without the FormatJS classes that `gco-i18n sync` names only
 * for a frontend none of whose languages loads format data, is refused by the bundle-input gate an SSR build ends
 * with, and the script it refused, served, is a 500 naming `FormatClassesMissingError`.
 *
 * Its own `frontend-only` scaffold, as the `hy` E2E and live-count scopes have their own, not the shared
 * `full-multi-stack` one: it adds a page, keys and the catalogs' translations, and switches mode. Its sole frontend
 * serves at the root, where the server `t` reads `/_i18n/` through `ASSETS`.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  bootWorker,
  cleanupDir,
  commandFailureMessage,
  frontendDir,
  generateViaCreate,
  getScenario,
  requireCapabilities,
  outsideAnyRepositoryOptions,
  runCommand,
  type CommandResult,
  type RunOptions,
  type GeneratedScaffold,
  type WorkerBootResult,
} from '../harness/index.js';
import {
  assertSameElements,
  installSsrFormat,
  ssrFormatElements,
  writeSsrFormatData,
  type SsrFormatElement,
} from '../harness/ssr-format.js';
import { pseudoFill } from '../harness/pseudo-fill.js';

// It builds and serves in workerd; it needs no container or browser, so it asks for the two tools it runs.
const gate = requireCapabilities('node', 'pnpm');
const FRONTEND = 'main';
/** The page's path: the scaffold's sole frontend serves at the root. */
const PAGE = '/hy/ssr-format/';
/** Where `catalogFor` reads `hy`'s workerd format data through `ASSETS`. */
const FORMAT_DATA = '/_i18n/intl/hy.json';
const SSR_VARIANT = path.join('src', 'i18n', 'server-t', 'ssr-workers.ts');
/** Where the SSR variant takes `catalogFor` from: the module `gco-i18n sync` writes, by the languages shipped. */
const SYNCED_CATALOG_FOR = path.join('src', 'i18n', 'catalog.ts');
const SYNCED_IMPORT = "from '../catalog.ts'";
const REQUEST_LOGGED = new RegExp(`GET ${PAGE} \\d{3}`);
/** An SSR build's bundle-input gate: read a non-empty record and refused nothing; which entry it found named; the lean one refused. */
const GATE_PASSED = /bundle-inputs: [1-9]\d* inputs read from \.astro\/bundle-inputs\.json, 0 refused/;
const GATE_NAMES_FULL = 'names "@galanov-and-co/i18n/workers": "@galanov-and-co/i18n/workers/lean" is refused as an input';
const GATE_REFUSES_LEAN = 'dist/workers/lean.js is the entry without the FormatJS classes';
/** `t` wraps each interpolated value in FSI…PDI. */
const stripIsolates = (text: string): string => text.replace(/[⁨⁩]/g, '');

/**
 * Control (a)'s server `t`: the compiled catalog fetched through `ASSETS`, formatted by `createT` with
 * `formattersFor`, on workerd's own `Intl` with no format data loaded.
 */
const NATIVE_SERVER_T = [
  "import { createT, formattersFor, toLocaleTag } from '@galanov-and-co/i18n';",
  "import type { CompiledCatalog, T } from '@galanov-and-co/i18n';",
  '// @ts-expect-error — `cloudflare:workers` resolves only under the Cloudflare adapter',
  "import { env } from 'cloudflare:workers';",
  '',
  "import { USER_FACING_LOCALES } from '../locales.ts';",
  '',
  'export const SERVED_LOCALES: readonly string[] = USER_FACING_LOCALES;',
  '',
  'export async function serverT(locale: string): Promise<T> {',
  '  const tag = toLocaleTag(locale);',
  '  const response = await env.ASSETS.fetch(new Request(`https://assets.local/_i18n/${tag}.json`));',
  '  const catalog = (await response.json()) as CompiledCatalog;',
  '  return createT(catalog, { locale: tag, formatters: formattersFor(tag) });',
  '}',
  '',
].join('\n');

async function run(
  cwd: string,
  command: string,
  args: string[],
  label: string,
  options: Pick<RunOptions, 'env' | 'unsetEnv'> = {},
): Promise<CommandResult> {
  const timeout = 15 * 60_000;
  const result = await runCommand(command, args, { cwd, timeout, ...options });
  if (result.exitCode !== 0) throw new Error(commandFailureMessage(label, result, timeout));
  return result;
}

/** Every file under `dir`, relative to it. */
async function filesUnder(dir: string, prefix = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const relative = path.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...(await filesUnder(dir, relative)));
    else files.push(relative);
  }
  return files;
}

describe('T3 — the ssr-format hy page served in workerd prints as its static twin [T3]', () => {
  let scaffold: GeneratedScaffold;
  let frontend: string;
  let twin: Record<SsrFormatElement, string>;
  const evidence = process.env['GCO_SSR_FORMAT_EVIDENCE_DIR'];

  async function record(name: string, text: string): Promise<void> {
    if (evidence) await writeFile(path.join(evidence, name), text, 'utf-8');
  }

  /** `pnpm run build`, which must pass; its output. */
  async function build(label: string): Promise<string> {
    // Astro's `outDir` is cacheable: clear it so every page and asset read below is this build's.
    await rm(path.join(frontend, 'dist'), { recursive: true, force: true });
    return (await run(frontend, 'pnpm', ['run', 'build'], label)).output;
  }

  async function serve(label: string): Promise<WorkerBootResult> {
    // wrangler's request line for the page follows whatever the Worker logged while serving it.
    const boot = await bootWorker({ cwd: frontend, requestPath: PAGE, awaitOutput: REQUEST_LOGGED });
    await record(`${label}.wrangler-dev.log`, boot.output);
    expect(boot.started, boot.output.slice(-3000)).toBe(true);
    return boot;
  }

  /** The built asset `hy`'s workerd format data is served from, wherever the adapter puts the client assets. */
  async function builtFormatData(): Promise<string> {
    const dist = path.join(frontend, 'dist');
    const matches = (await filesUnder(dist)).filter((file) => `/${file.split(path.sep).join('/')}`.endsWith(FORMAT_DATA));
    expect(matches, `${FORMAT_DATA} under ${dist}`).toHaveLength(1);
    return path.join(dist, matches[0] ?? '');
  }

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario('frontend-only'), { generateLockfile: true });
    frontend = path.join(scaffold.projectDir, frontendDir(FRONTEND));
    await installSsrFormat(scaffold.projectDir, frontend);
    await run(scaffold.projectDir, 'pnpm', ['install'], 'install', outsideAnyRepositoryOptions(scaffold.projectDir));
    console.log(`ssr-format catalogs: ${JSON.stringify(await pseudoFill(scaffold.projectDir, scaffold.scenarioDir))}`);
    console.log(`ssr-format data: ${(await writeSsrFormatData(frontend)).join(' ')}`);
    await build('static build');
    const html = await readFile(path.join(frontend, 'dist', 'hy', 'ssr-format', 'index.html'), 'utf-8');
    twin = ssrFormatElements(html, 'the static twin');
    await record('static-twin.json', `${JSON.stringify(twin, null, 2)}\n`);
  }, 30 * 60_000);

  afterAll(async () => {
    if (!gate.skip && scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(gate.skip)(`the static twin prints hy and imports no cloudflare:workers (${gate.reason})`, async () => {
    // Not vacuous: Node formats hy in Armenian conventions, which workerd's own Intl does not.
    // `U+00A0` groups the digits.
    expect(stripIsolates(twin.count)).toBe('1\u00a0234\u00a0567,5');
    expect(stripIsolates(twin.date)).toBe('15 հունվարի, 2026 թ.');
    expect(stripIsolates(twin.label)).toBe('Ընդամենը՝ 1\u00a0234\u00a0567');
    // First paint: the island formats its own count only after hydration.
    expect(twin.live).toBe('');
    const dist = path.join(frontend, 'dist');
    const files = await filesUnder(dist);
    expect(files.length).toBeGreaterThan(0);
    const importers: string[] = [];
    for (const file of files.filter((name) => /\.(?:m?js|html)$/.test(name))) {
      if ((await readFile(path.join(dist, file), 'utf-8')).includes('cloudflare:workers')) importers.push(file);
    }
    expect(importers, 'static output importing cloudflare:workers').toEqual([]);
  });

  it.skipIf(gate.skip)('pnpm mode:ssr, built and served in workerd, prints the twin’s number, date and island text', async () => {
    await run(frontend, 'pnpm', ['mode:ssr'], 'mode:ssr');
    const built = await build('SSR build');
    await record('ssr.build.log', built);
    // An SSR build ends with the bundle-input gate. `hy` loads format data, so the classes are inputs it accepts.
    expect(built).toMatch(GATE_PASSED);
    expect(built).toContain(GATE_NAMES_FULL);
    const boot = await serve('ssr');
    expect(boot.response?.status, boot.output.slice(-3000)).toBe(200);
    const served = ssrFormatElements(boot.response?.body ?? '', 'the SSR page');
    await record('ssr.json', `${JSON.stringify(served, null, 2)}\n`);
    assertSameElements(twin, served);
  });

  it.skipIf(gate.skip)(`control: ${FORMAT_DATA} deleted from the assets is a 500 naming CatalogNotFoundError and the path`, async () => {
    expect(existsSync(path.join(frontend, 'wrangler.toml'))).toBe(true);
    const file = await builtFormatData();
    const parked = `${file}.parked`;
    await rename(file, parked);
    try {
      const boot = await serve('control-missing-format-data');
      const status = boot.response?.status;
      await record('control-missing-format-data.status', `${String(status)}\n`);
      expect(boot.output).toMatch(new RegExp(`CatalogNotFoundError: .*${FORMAT_DATA.replace(/\./g, '\\.')}`));
      expect(boot.response?.body ?? '').not.toMatch(/1,234,567|January/);
      expect(status, boot.output.slice(-3000)).toBe(500);
    } finally {
      await rename(parked, file);
    }
  });

  it.skipIf(gate.skip)('control: the lean catalogFor is refused by the build, and what it refused is a 500 naming FormatClassesMissingError, never English', async () => {
    // `hy` loads format data in workerd, so sync named the entry with the FormatJS classes, and the row above served it.
    expect(await readFile(path.join(frontend, SYNCED_CATALOG_FOR), 'utf-8')).toContain("from '@galanov-and-co/i18n/workers';");
    const variant = path.join(frontend, SSR_VARIANT);
    const source = await readFile(variant, 'utf-8');
    expect(source).toContain(SYNCED_IMPORT);
    // The variant, not the synced module: `pnpm build` runs `gco-i18n sync` first, which would write that one back.
    await writeFile(variant, source.replace(SYNCED_IMPORT, "from '@galanov-and-co/i18n/workers/lean'"), 'utf-8');
    try {
      await rm(path.join(frontend, 'dist'), { recursive: true, force: true });
      const refused = await runCommand('pnpm', ['run', 'build'], { cwd: frontend, timeout: 15 * 60_000 });
      await record('control-lean-catalog-for.build.log', refused.output);
      expect(refused.output).toContain(GATE_REFUSES_LEAN);
      expect(refused.output).toContain(GATE_NAMES_FULL);
      expect(refused.exitCode, refused.output.slice(-3000)).not.toBe(0);
      // The gate runs after `astro build`, so the script it refused is built: served, it is what the gate keeps from
      // a deploy.
      const boot = await serve('control-lean-catalog-for');
      const status = boot.response?.status;
      await record('control-lean-catalog-for.status', `${String(status)}\n`);
      expect(boot.output).toMatch(/FormatClassesMissingError: hy loads FormatJS format data for [A-Za-z, ]+ in workerd/);
      expect(boot.response?.body ?? '').not.toMatch(/1,234,567|January/);
      expect(status, boot.output.slice(-3000)).toBe(500);
    } finally {
      await writeFile(variant, source, 'utf-8');
    }
  });

  it.skipIf(gate.skip)('control: the server t on workerd’s own Intl prints English or root, red naming the element', async () => {
    const variant = path.join(frontend, SSR_VARIANT);
    const source = await readFile(variant, 'utf-8');
    expect(source).toContain('catalogFor(');
    await writeFile(variant, NATIVE_SERVER_T, 'utf-8');
    try {
      await build('SSR build, native server t');
      const boot = await serve('control-native-intl');
      expect(boot.response?.status, boot.output.slice(-3000)).toBe(200);
      const served = ssrFormatElements(boot.response?.body ?? '', 'the SSR page, native server t');
      let red = '';
      try {
        assertSameElements(twin, served);
      } catch (error) {
        red = (error as Error).message;
      }
      await record('control-native-intl.red.txt', `${red}\n`);
      expect(red).toMatch(/^ {2}count: static .*, SSR "⁨1,234,567\.5⁩"$/m);
      expect(red).toMatch(/^ {2}date: static /m);
    } finally {
      await writeFile(variant, source, 'utf-8');
    }
  });
});
