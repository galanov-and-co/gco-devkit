/**
 * `hy` end to end (phase-7-cldr-data.md step 9, plan.md Phase 7 Q4, D13 option B): a date and a number in `hy`, a
 * Tier 1 language workerd and Chromium lack, formatted in the scaffold's Worker through `catalogFor`, in a page at
 * build as props, and in an island at runtime, each in Armenian conventions. The Worker and the island each carry a
 * control that formats without the data and prints something else. The props surface has none: Node prints `hy`
 * itself, so `loadFormatData('hy')` registers nothing and the props show Node's own data. A further control builds
 * the page with the compiled number module unguarded, which fails the build (PD-82).
 *
 * Its own `full-stack` scaffold, not a shared one: it adds pages, routes and a dependency.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DATE_OPTIONS, DAY_ISO, HY_COUNT, HY_DATE, HY_NUMBER } from '../fixtures/hy-e2e/values.js';
import {
  bootWorker,
  cleanupDir,
  commandFailureMessage,
  freeLoopbackPort,
  websiteDir,
  generateViaCreate,
  getScenario,
  requireLocalizedWorker,
  requireCapabilities,
  runCommand,
  withLocalizedWorker,
  workerDir,
  type CommandResult,
  type GeneratedScaffold,
} from '../harness/index.js';
import { HY_E2E_COMPILED_MODULE, installHyE2e, writeHyE2eData } from '../harness/hy-e2e.js';
import { pseudoFill } from '../harness/pseudo-fill.js';

const gate = requireCapabilities('node', 'pnpm');
const LOCALE = 'en';
const PAGE = `/${LOCALE}/hy-e2e/`;
/** `t` wraps each interpolated value in FSI…PDI. */
const stripIsolates = (text: string): string => text.replace(/[⁨⁩]/g, '');

async function run(cwd: string, command: string, args: string[], label: string): Promise<CommandResult> {
  const timeout = 15 * 60_000;
  const result = await runCommand(command, args, { cwd, timeout });
  if (result.exitCode !== 0) throw new Error(commandFailureMessage(label, result, timeout));
  return result;
}

describe('run — hy end to end: the Worker, a page as props and a runtime island print Armenian [run]', () => {
  let scaffold: GeneratedScaffold;
  let website: string;
  let worker: string;

  async function build(): Promise<CommandResult> {
    await rm(path.join(website, 'dist'), { recursive: true, force: true });
    return runCommand('pnpm', ['run', 'build'], { cwd: website, timeout: 15 * 60_000 });
  }

  async function get(requestPath: string): Promise<string> {
    const boot = await bootWorker({ cwd: worker, requestPath });
    expect(boot.started, boot.output.slice(-3000)).toBe(true);
    expect(boot.response?.status, boot.output.slice(-3000)).toBe(200);
    return boot.response!.body;
  }

  beforeAll(async () => {
    if (gate.skip) return;
    // The worker serves localized text, so it takes the i18n part (`--i18n api`).
    scaffold = await generateViaCreate(withLocalizedWorker(getScenario('full-stack'), 'api'), { generateLockfile: true });
    await requireLocalizedWorker(scaffold.projectDir, 'api');
    website = path.join(scaffold.projectDir, websiteDir('main'));
    worker = path.join(scaffold.projectDir, workerDir('api'));
    await installHyE2e(website, worker, LOCALE);
    await run(scaffold.projectDir, 'pnpm', ['install'], 'install');
    // The pseudo-filled fixture: whatever this scaffold's set or fixture keys leave untranslated is filled, since a
    // tree short of a key fails its build closed.
    const fill = await pseudoFill(scaffold.projectDir, scaffold.scenarioDir);
    console.log(`[run-i18n-hy-e2e] pseudo-filled: ${fill.calls} fake calls, ${fill.written} catalogs written`);
    const written = await writeHyE2eData(website, worker);
    console.log(`hy E2E data: ${written.join(' ')}`);
  }, 30 * 60_000);

  afterAll(async () => {
    if (!gate.skip && scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(gate.skip)(`the Worker formats hy through catalogFor; workerd alone does not (${gate.reason})`, async () => {
    expect(stripIsolates(await get('/edge/api/hy-sample'))).toBe(`${HY_NUMBER} · ${HY_DATE}`);
    // Control: the same values through workerd's own Intl.
    const native = await get('/edge/api/hy-native');
    expect(native).not.toContain(HY_DATE);
    expect(native).not.toContain(HY_NUMBER);
  });

  it.skipIf(gate.skip)('the page’s props and the island’s runtime output are Armenian in Chromium; its native Intl is not', async () => {
    const built = await build();
    expect(built.exitCode, built.output.slice(-3000)).toBe(0);
    const html = await readFile(path.join(website, 'dist', LOCALE, 'hy-e2e', 'index.html'), 'utf-8');
    expect(html).toContain(HY_NUMBER);
    expect(html).toContain(HY_DATE);

    await run(website, 'pnpm', ['exec', 'playwright', 'install', 'chromium'], 'install Chromium');
    const probe = path.join(website, '.t3-hy-e2e');
    await mkdir(probe, { recursive: true });
    const port = await freeLoopbackPort();
    await writeFile(
      path.join(probe, 'hy-e2e.spec.ts'),
      [
        "import { expect, test } from '@playwright/test';",
        '',
        "test('hy props and runtime output', async ({ page }) => {",
        `  await page.goto(${JSON.stringify(PAGE)});`,
        `  const text = (id: string) => page.locator(\`[data-e2e="\${id}"]\`);`,
        `  await expect(text('runtime-date')).toHaveText(${JSON.stringify(HY_DATE)});`,
        `  await expect(text('runtime-count')).toHaveText(${JSON.stringify(HY_COUNT)});`,
        `  await expect(text('props-number')).toHaveText(${JSON.stringify(HY_NUMBER)});`,
        `  await expect(text('props-date')).toHaveText(${JSON.stringify(HY_DATE)});`,
        // Control: the engine's own Intl, with no data loaded, does not print it.
        `  await expect(text('native-date')).not.toHaveText('');`,
        `  await expect(text('native-date')).not.toHaveText(${JSON.stringify(HY_DATE)});`,
        `  const native = await page.evaluate(() => new Intl.DateTimeFormat('hy', ${JSON.stringify(DATE_OPTIONS)}).format(new Date(${JSON.stringify(DAY_ISO)})));`,
        "  console.log(`native hy date in this engine: ${native}`);",
        '});',
        '',
      ].join('\n'),
      'utf-8',
    );
    await writeFile(
      path.join(probe, 'playwright.config.ts'),
      [
        "import { defineConfig } from '@playwright/test';",
        '',
        `const port = ${port};`,
        'export default defineConfig({',
        "  testDir: '.',",
        '  timeout: 120_000,',
        '  workers: 1,',
        "  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],",
        '  use: { baseURL: `http://127.0.0.1:${port}` },',
        '  webServer: {',
        "    cwd: '..',",
        // `--ignore-lock` keeps `astro preview` in the foreground under an agent (gco-devkit#311, #308).
        '    command: `pnpm exec astro preview --ignore-lock --host 127.0.0.1 --port ${port}`,',
        `    url: \`http://127.0.0.1:\${port}${PAGE}\`,`,
        '    reuseExistingServer: false,',
        "    stdout: 'pipe',",
        "    stderr: 'pipe',",
        '    timeout: 120_000,',
        '  },',
        '});',
        '',
      ].join('\n'),
      'utf-8',
    );
    const result = await run(website, 'pnpm', ['exec', 'playwright', 'test', '--config=.t3-hy-e2e/playwright.config.ts', '--reporter=list'], `hy E2E in Chromium (port ${port})`);
    console.log(result.stdout.slice(-2000));
  });

  it.skipIf(gate.skip)('control: the compiled module unguarded registers in Node and fails the page’s build (PD-82)', async () => {
    const module = path.join(website, HY_E2E_COMPILED_MODULE);
    const source = await readFile(module, 'utf-8');
    const guard = "if (typeof document !== 'undefined') {";
    expect(source.split(guard)).toHaveLength(2);
    await writeFile(module, source.replace(guard, 'if (true) {'), 'utf-8');
    try {
      const built = await build();
      expect(built.exitCode).not.toBe(0);
      expect(built.output).toMatch(/RangeError: hy: no compiled formatter for \{\}/);
    } finally {
      await writeFile(module, source, 'utf-8');
    }
  });
});
