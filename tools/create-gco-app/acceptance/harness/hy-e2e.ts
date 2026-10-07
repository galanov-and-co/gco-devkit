/**
 * The `hy` E2E fixture (phase-7-cldr-data.md step 9, plan.md Phase 7 Q4): `hy`, a Tier 1 language workerd and
 * Chromium lack, formatted in a scaffold's Worker (`catalogFor`), in a page at build (props) and in an island at
 * runtime. The templates never emit it; `installHyE2e` copies it into a scaffold that has a frontend and a worker.
 */
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { COUNT_OPTIONS } from '../fixtures/hy-e2e/values.js';
import { PACKAGE_ROOT } from './devkit-root.js';
import { runCommand } from './exec.js';

export const HY_E2E_FIXTURE = path.join(PACKAGE_ROOT, 'acceptance', 'fixtures', 'hy-e2e');
/** Where the island's module lands in the frontend. */
export const HY_E2E_MODULE = path.join('src', 'modules', 'hy-e2e');
/** The compiled number module the island imports (PD-80), which registers only in a browser (PD-82). */
export const HY_E2E_COMPILED_MODULE = path.join(HY_E2E_MODULE, 'format-data', 'hy.js');

/** The island's one number type, declared for the compiled formatter: the integer count with grouping. */
const PATTERN_TYPES = [{ name: 'integer count with grouping', set: 'number', options: COUNT_OPTIONS }];

async function replaceOnce(file: string, from: string, to: string): Promise<void> {
  const source = await readFile(file, 'utf-8');
  if (source.split(from).length !== 2) throw new Error(`${file}: expected exactly one ${JSON.stringify(from)}`);
  await writeFile(file, source.replace(from, to), 'utf-8');
}

async function addDependency(root: string, name: string): Promise<void> {
  const manifestPath = path.join(root, 'package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf-8')) as { dependencies: Record<string, string> };
  manifest.dependencies[name] = 'catalog:';
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
}

/**
 * Copies the fixture in: the island and page under `defaultLocale`, the `DateTimeFormat` dependency the island's
 * date data registers with, and the Worker's routes, wired into its `createApp`.
 * Run `pnpm install` after it, then `writeHyE2eData`.
 */
export async function installHyE2e(frontendRoot: string, workerRoot: string, defaultLocale: string): Promise<void> {
  const module = path.join(frontendRoot, HY_E2E_MODULE);
  await mkdir(module, { recursive: true });
  await cp(path.join(HY_E2E_FIXTURE, 'values.ts'), path.join(module, 'values.ts'));
  await cp(path.join(HY_E2E_FIXTURE, 'frontend', 'HyE2e.svelte'), path.join(module, 'HyE2e.svelte'));
  for (const file of ['hy-e2e.astro', '_hy-e2e.meta.ts']) {
    await cp(path.join(HY_E2E_FIXTURE, 'frontend', file), path.join(frontendRoot, 'src', 'pages', defaultLocale, file));
  }
  await addDependency(frontendRoot, '@formatjs/intl-datetimeformat');

  await cp(path.join(HY_E2E_FIXTURE, 'worker', 'hy-e2e.ts'), path.join(workerRoot, 'src', 'hy-e2e.ts'));
  const index = path.join(workerRoot, 'src', 'index.ts');
  await replaceOnce(index, "import { validateEnv } from './env.js';\n", "import { validateEnv } from './env.js';\nimport { hyE2eRoutes } from './hy-e2e.js';\n");
  await replaceOnce(index, '\n  return app;\n}', '\n  hyE2eRoutes(app);\n\n  return app;\n}');
}

async function node(cwd: string, script: string, label: string): Promise<string> {
  const result = await runCommand('node', ['--input-type=module', '-e', script], { cwd, timeout: 60_000 });
  if (result.exitCode !== 0) throw new Error(`${label} failed:\n${result.output.slice(-3000)}`);
  return result.stdout;
}

/**
 * Writes the data with the scaffold's installed `@galanov-and-co/i18n/build`: the island's compiled number module
 * and its FormatJS date module; the Worker's `hy` catalog (the fixture's source message, compiled as `hy`'s
 * translation) and its format data at `public/_i18n/intl/hy.json`. Returns the files written.
 */
export async function writeHyE2eData(frontendRoot: string, workerRoot: string): Promise<string[]> {
  const frontend = await node(
    frontendRoot,
    [
      "import { writeCompiledNumber, writeFormatData } from '@galanov-and-co/i18n/build';",
      'console.log(JSON.stringify([',
      `  ...writeCompiledNumber(['hy'], ${JSON.stringify(PATTERN_TYPES)}, ${JSON.stringify(path.dirname(HY_E2E_COMPILED_MODULE))}),`,
      `  ...writeFormatData(['hy'], 'browser', ${JSON.stringify(path.join(HY_E2E_MODULE, 'format-data-date'))}, { sets: ['date'] }),`,
      ']));',
    ].join('\n'),
    'the island’s format data',
  );
  const source = await readFile(path.join(HY_E2E_FIXTURE, 'worker', 'sample.json'), 'utf-8');
  const worker = await node(
    workerRoot,
    [
      "import { writeFileSync } from 'node:fs';",
      "import { compileSource, compileTranslation, writeFormatData } from '@galanov-and-co/i18n/build';",
      `const en = ${source};`,
      'const compiled = compileSource(en);',
      "const hy = compileTranslation({ sample: en.sample.message }, { locale: 'hy', source: compiled });",
      'const problems = [...compiled.problems, ...hy.problems];',
      'if (problems.length > 0) throw new Error(JSON.stringify(problems));',
      "writeFileSync('public/_i18n/hy.json', JSON.stringify(hy.catalog));",
      "console.log(JSON.stringify(['public/_i18n/hy.json', ...writeFormatData(['hy'], 'workerd', 'public/_i18n/intl')]));",
    ].join('\n'),
    'the Worker’s hy catalog and format data',
  );
  return [...(JSON.parse(frontend) as string[]), ...(JSON.parse(worker) as string[])];
}
