/**
 * The live-count island (phase-7-cldr-data.md step 4, D13 option B): an island that formats a live count at
 * runtime, copied into a fresh single-locale frontend on an `hy` and a `de` page. The page's language decides
 * its format data at build (PD-44): `hy` is off the browser allowlist for the number set, so its island bundles
 * `hy`'s number data and the `NumberFormat` polyfill; `de` is on it, so its island bundles neither. The island
 * never holds the root-pattern assert. The `hy` page needs its own budget entry, as a React island does.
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
  runCommand,
  type CommandResult,
  type GeneratedScaffold,
} from '../harness/index.js';
import {
  assertLiveCountGraph,
  installLiveCountIsland,
  latestPageWeightReport,
  LIVE_COUNT_LANGUAGES,
  LIVE_COUNT_MODULE,
  liveCountIslandGraph,
  liveCountPagePath,
  setLiveCountBudget,
  writeLiveCountFormatData,
  type IslandGraph,
  type LiveCountLanguage,
} from '../harness/live-count-island.js';

// It builds and measures; it needs no container or browser, so it asks for the two tools it runs.
const gate = requireCapabilities('node', 'pnpm');
const LOCALE = 'en';

async function run(cwd: string, command: string, args: string[], label: string): Promise<CommandResult> {
  const result = await runCommand(command, args, { cwd, timeout: 15 * 60_000 });
  if (result.exitCode !== 0) throw new Error(`${label} failed:\n${result.output.slice(-3000)}`);
  return result;
}

describe('T3 — the live-count island’s format data follows the browser allowlist [T3]', () => {
  let scaffold: GeneratedScaffold;
  let root: string;

  /** Rebuilds, runs the page-weight gate, and returns its result with each page's island graph. */
  async function measure(): Promise<{ gate: CommandResult; graphs: Record<LiveCountLanguage, IslandGraph> }> {
    await rm(path.join(root, 'dist'), { recursive: true, force: true });
    await rm(path.join(root, '.performance'), { recursive: true, force: true });
    await run(root, 'pnpm', ['run', 'build'], 'build');
    const pageWeight = await runCommand('pnpm', ['run', 'performance:page-weight'], { cwd: root, timeout: 5 * 60_000 });
    const report = await latestPageWeightReport(root);
    const graphs = {} as Record<LiveCountLanguage, IslandGraph>;
    for (const language of LIVE_COUNT_LANGUAGES) {
      graphs[language] = await liveCountIslandGraph(root, report, liveCountPagePath(LOCALE, language));
    }
    return { gate: pageWeight, graphs };
  }

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario('frontend-only'), {
      generateLockfile: true,
      i18n: { defaultLocale: LOCALE, locales: [LOCALE] },
    });
    root = path.join(scaffold.projectDir, frontendDir('main'));
    await installLiveCountIsland(root, LOCALE);
    await run(scaffold.projectDir, 'pnpm', ['install'], 'install');
    await writeLiveCountFormatData(root);
  }, 30 * 60_000);

  afterAll(async () => {
    if (!gate.skip && scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(gate.skip)(`hy bundles its number data and NumberFormat, de bundles neither, within budget (${gate.reason})`, async () => {
    const { gate: pageWeight, graphs } = await measure();
    for (const language of LIVE_COUNT_LANGUAGES) {
      const { transferSize, pageScriptTransferSize, files } = graphs[language];
      console.log(`live-count ${language}: island ${transferSize} B, page javascript ${pageScriptTransferSize} B (transfer), files ${files.join(' ')}`);
      assertLiveCountGraph(graphs[language], language);
    }
    expect(pageWeight.exitCode, pageWeight.output.slice(-3000)).toBe(0);
    // Optional evidence: the graphs, module by module, for a run that records its measurements.
    const evidence = process.env['GCO_LIVE_COUNT_EVIDENCE_DIR'];
    if (evidence) await writeFile(path.join(evidence, 'island-graphs.json'), `${JSON.stringify(graphs, null, 2)}\n`, 'utf-8');
  });

  it.skipIf(gate.skip)('control: without its budget entry, the hy page breaches the script budget', async () => {
    await setLiveCountBudget(root, LOCALE, false);
    try {
      const { gate: pageWeight } = await measure();
      expect(pageWeight.exitCode).not.toBe(0);
      expect(pageWeight.output).toMatch(new RegExp(`${liveCountPagePath(LOCALE, 'hy')}[\\s\\S]*script`));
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
