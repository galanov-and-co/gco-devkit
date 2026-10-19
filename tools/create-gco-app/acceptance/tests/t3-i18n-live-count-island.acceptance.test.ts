/**
 * The live-count island (phase-7-cldr-data.md steps 4 and 5, D13 option B): an island that formats a live count at
 * runtime, copied into a fresh Tier 0 frontend (`maxTier: 0`) on three default-language pages. The page's language
 * decides its format data at build (PD-44). `hy` is off the browser allowlist for the number set:
 * - the compiled `hy` page's island formats the declared type only, through step 5's compiled formatter (PD-80):
 *   no FormatJS module, and the page stays under the 25 KB `/*` script budget;
 * - the second `hy` page's island also formats an undeclared percent, so its number set formats through FormatJS
 *   alone (PD-81): `hy`'s number data and the `NumberFormat` polyfill, with its own budget entry.
 * `de` is on the allowlist, so its island bundles neither. No island holds the root-pattern assert.
 *
 * Its own scaffold, not a shared one: it adds a dependency and pages, and its controls rebuild in place.
 */
import { lstat, mkdir, readFile, readlink, rm, symlink, writeFile, cp } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  cleanupDir,
  frontendDir,
  generateViaCreate,
  getScenario,
  requireCapabilities,
  outsideAnyRepositoryOptions,
  runCommand,
  type CommandResult,
  type RunOptions,
  type GeneratedScaffold,
} from '../harness/index.js';
import {
  assertLiveCountGraph,
  installLiveCountIsland,
  latestPageWeightReport,
  BUDGETED_PAGE,
  LIVE_COUNT_MODULE,
  LIVE_COUNT_PAGES,
  liveCountIslandGraph,
  liveCountPagePath,
  setLiveCountBudget,
  writeLiveCountFormatData,
  type IslandGraph,
  type LiveCountPage,
} from '../harness/live-count-island.js';
import { pseudoFill } from '../harness/pseudo-fill.js';

// It builds and measures; it needs no container or browser, so it asks for the two tools it runs.
const gate = requireCapabilities('node', 'pnpm');
const LOCALE = 'en';

async function run(
  cwd: string,
  command: string,
  args: string[],
  label: string,
  options: Pick<RunOptions, 'env' | 'unsetEnv'> = {},
): Promise<CommandResult> {
  const result = await runCommand(command, args, { cwd, timeout: 15 * 60_000, ...options });
  if (result.exitCode !== 0) throw new Error(`${label} failed:\n${result.output.slice(-3000)}`);
  return result;
}

describe('T3 — the live-count island’s format data follows the browser allowlist [T3]', () => {
  let scaffold: GeneratedScaffold;
  let root: string;

  /** Rebuilds, runs the page-weight gate, and returns its result with each page's island graph. */
  async function measure(): Promise<{ gate: CommandResult; graphs: Record<LiveCountPage, IslandGraph> }> {
    await rm(path.join(root, 'dist'), { recursive: true, force: true });
    await rm(path.join(root, '.performance'), { recursive: true, force: true });
    await run(root, 'pnpm', ['run', 'build'], 'build');
    const pageWeight = await runCommand('pnpm', ['run', 'performance:page-weight'], { cwd: root, timeout: 5 * 60_000 });
    const report = await latestPageWeightReport(root);
    const graphs = {} as Record<LiveCountPage, IslandGraph>;
    for (const page of LIVE_COUNT_PAGES) {
      graphs[page] = await liveCountIslandGraph(root, report, liveCountPagePath(LOCALE, page));
    }
    return { gate: pageWeight, graphs };
  }

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario('frontend-only'), {
      generateLockfile: true,
      i18n: { defaultLocale: LOCALE, maxTier: 0 },
    });
    root = path.join(scaffold.projectDir, frontendDir('main'));
    await installLiveCountIsland(root, LOCALE);
    await run(scaffold.projectDir, 'pnpm', ['install'], 'install', outsideAnyRepositoryOptions(scaffold.projectDir));
    // The pseudo-filled fixture: whatever this scaffold's set or fixture keys leave untranslated is filled, since a
    // tree short of a key fails its build closed.
    const fill = await pseudoFill(scaffold.projectDir, scaffold.scenarioDir);
    console.log(`[t3-i18n-live-count-island] pseudo-filled: ${fill.calls} fake calls, ${fill.written} catalogs written`);
    await writeLiveCountFormatData(root);
  }, 30 * 60_000);

  afterAll(async () => {
    if (!gate.skip && scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(gate.skip)(`the compiled hy page holds no FormatJS, the FormatJS hy page holds hy's data and NumberFormat, de neither, within budget (${gate.reason})`, async () => {
    const { gate: pageWeight, graphs } = await measure();
    for (const page of LIVE_COUNT_PAGES) {
      const { transferSize, pageScriptTransferSize, files } = graphs[page];
      console.log(`live-count ${page}: island ${transferSize} B, page javascript ${pageScriptTransferSize} B (transfer), files ${files.join(' ')}`);
      assertLiveCountGraph(graphs[page], page);
    }
    expect(pageWeight.exitCode, pageWeight.output.slice(-3000)).toBe(0);
    // The compiled page carries no budget entry of its own: it stays under the scaffold's `/*` script budget, 25 KB.
    const budgets = JSON.parse(await readFile(path.join(root, 'performance-budgets.json'), 'utf-8')) as {
      path: string;
      resourceSizes: { resourceType: string; budget: number }[];
    }[];
    expect(budgets.map((entry) => entry.path)).not.toContain(liveCountPagePath(LOCALE, 'hy'));
    const scriptDefault = budgets.find((entry) => entry.path === '/*')?.resourceSizes.find((r) => r.resourceType === 'script')?.budget;
    expect(scriptDefault).toBe(25);
    expect(graphs.hy.pageScriptTransferSize).toBeGreaterThan(0);
    expect(graphs.hy.pageScriptTransferSize).toBeLessThanOrEqual(25 * 1024);
    // Optional evidence: the graphs, module by module, for a run that records its measurements.
    const evidence = process.env['GCO_LIVE_COUNT_EVIDENCE_DIR'];
    if (evidence) await writeFile(path.join(evidence, 'island-graphs.json'), `${JSON.stringify(graphs, null, 2)}\n`, 'utf-8');
  });

  it.skipIf(gate.skip)('control: without its budget entry, the FormatJS hy page breaches the script budget', async () => {
    await setLiveCountBudget(root, LOCALE, false);
    try {
      const { gate: pageWeight } = await measure();
      expect(pageWeight.exitCode).not.toBe(0);
      expect(pageWeight.output).toMatch(new RegExp(`${liveCountPagePath(LOCALE, BUDGETED_PAGE)}[\\s\\S]*script`));
    } finally {
      await setLiveCountBudget(root, LOCALE, true);
    }
  });

  it.skipIf(gate.skip)('control: the root-pattern assert imported into the island turns the chunk-graph test red, naming it', async () => {
    const island = path.join(root, LIVE_COUNT_MODULE, 'LiveCount.svelte');
    const source = await readFile(island, 'utf-8');
    const anchor = "  import { onMount } from 'svelte';\n";
    expect(source).toContain(anchor);
    await writeFile(
      island,
      source.replace(anchor, `${anchor}  import { catalogFor } from '@galanov-and-co/i18n/workers';\n  console.debug(catalogFor);\n`),
      'utf-8',
    );
    try {
      const { graphs } = await measure();
      expect(() => assertLiveCountGraph(graphs.hy, 'hy')).toThrow(/holds the root-pattern assert: .*root-pattern\.[jt]s/);
    } finally {
      await writeFile(island, source, 'utf-8');
    }
  });

  it.skipIf(gate.skip)('control: an allowlist row for de without the number set bundles FormatJS into the de island', async () => {
    // The scaffold links this checkout's package, so the edit goes into a shadow copy: its published files and
    // manifest, with the original's `node_modules`, linked in place of the package for this control only.
    const link = path.join(root, 'node_modules', '@galanov-and-co', 'i18n');
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    const target = path.resolve(path.dirname(link), await readlink(link));
    const shadow = path.join(scaffold.scenarioDir, 'i18n-shadow');
    await mkdir(shadow, { recursive: true });
    const manifest = JSON.parse(await readFile(path.join(target, 'package.json'), 'utf-8')) as { files: string[] };
    for (const entry of [...manifest.files, 'package.json']) {
      await cp(path.join(target, entry), path.join(shadow, entry), { recursive: true });
    }
    await symlink(path.join(target, 'node_modules'), path.join(shadow, 'node_modules'));
    const data = path.join(shadow, 'dist', 'registry', 'data.generated.js');
    const rows = await readFile(data, 'utf-8');
    const row = '"de": ["plural", "number", ';
    expect(rows.split(row)).toHaveLength(2);
    await writeFile(data, rows.replace(row, '"de": ["plural", '), 'utf-8');
    await rm(link);
    await symlink(shadow, link);
    try {
      await writeLiveCountFormatData(root);
      const { graphs } = await measure();
      expect(() => assertLiveCountGraph(graphs.de, 'de')).toThrow(/de island bundles FormatJS.*@formatjs/);
    } finally {
      await rm(link);
      await symlink(target, link);
      await writeLiveCountFormatData(root);
    }
  });
});
