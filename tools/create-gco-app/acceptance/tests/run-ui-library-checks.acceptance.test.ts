/**
 * run — the checks of a scaffolded UI library: each passes on a fresh project, and fails on a mistake planted in it.
 *
 * The file has a `website-only` scaffold of its own, so a mistake is planted in place and taken back out: no copies.
 * Its git history has one commit, which is `main` as the comparison sees it. The devkit packages are copied into it, not
 * linked: a linked `ui-checks` brings a Playwright of its own, and a clean checkout elsewhere can't follow the links.
 *
 * - The light checks read their report for proof that they read files. `lint:unused` prints nothing when it passes: that
 *   it reads the library is shown by the file it reports.
 * - The checks in a browser build Storybook. The comparison also builds `main` in a clean checkout, once: it keeps it.
 * - A component test runs on the last build, so its mistake builds first.
 */

import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  astroCheckSummary,
  cleanupDir,
  countEslintFiles,
  countStylelintFiles,
  generateViaCreate,
  getScenario,
  initGitHistory,
  prepareLiveStack,
  requireTier,
  runCommand,
  Tier,
  withoutCommandEcho,
  type CommandResult,
  type GeneratedScaffold,
} from '../harness/index.js';

const gate = requireTier(Tier.Run);
const LIBRARY = 'packages/ui-library';
const NOTICE = 'src/components/notice';
const MINUTE = 60_000;

/** A mistake: one text in one file of the library replaced by another. */
interface Mistake {
  readonly title: string;
  readonly script: string;
  /** The start of the names of the browser tests to run; all if missing. */
  readonly only?: string;
  readonly file: string;
  readonly right: string;
  readonly wrong: string;
  /** What the check says about it. */
  readonly finding: RegExp;
}

const LIGHT_MISTAKES: readonly Mistake[] = [
  {
    title: 'a file that is not formatted',
    script: 'format:check',
    file: `${NOTICE}/notice.module.css`,
    right: 'color: var(',
    wrong: 'color:   var(',
    finding: /notice\.module\.css/,
  },
  {
    title: 'a colour that is not a token',
    script: 'lint:css',
    file: `${NOTICE}/notice.module.css`,
    right: 'var(--color-text-muted)',
    wrong: '#555555',
    finding: /#555555/,
  },
  {
    title: 'a style written into the markup',
    script: 'lint:code',
    file: `${NOTICE}/Notice.astro`,
    right: '<p role="note"',
    wrong: '<p role="note" style="color: gray"',
    finding: /gco-ui\/no-inline-styles/,
  },
  {
    title: 'a misspelt class',
    script: 'lint:types',
    file: `${NOTICE}/Notice.astro`,
    right: 'styles.notice',
    wrong: 'styles.notise',
    finding: /Property 'notise' does not exist/,
  },
  {
    title: 'an option in a story that the component does not have',
    script: 'lint:types',
    file: `${NOTICE}/Notice.stories.ts`,
    right: 'args: {',
    wrong: "args: { tone: 'loud',",
    finding: /'tone' does not exist/,
  },
];

const BROWSER_MISTAKES: readonly Mistake[] = [
  {
    title: 'text that is too pale to read',
    script: 'visual:check',
    only: 'components-notice',
    file: 'src/styles/tokens.css',
    right: '--color-text-muted: oklch(45%',
    wrong: '--color-text-muted: oklch(80%',
    finding: /color-contrast/,
  },
  {
    title: 'layers in the wrong order',
    script: 'visual:compare',
    only: 'components-language-picker/open',
    file: 'src/styles/layers.css',
    right: '@layer reset, tokens, vendor, components, pages;',
    wrong: '@layer tokens, vendor, components, pages, reset;',
    finding: /\d+ pixels differ from main/,
  },
  {
    title: 'scripts marked as free of side effects',
    script: 'visual:build && test:components',
    file: 'package.json',
    right: '"type": "module",',
    wrong: '"type": "module",\n  "sideEffects": false,',
    finding: /finds a language and goes there/,
  },
];

describe('run — the checks of a scaffolded UI library [run]', () => {
  let scaffold: GeneratedScaffold | undefined;

  const library = (file = ''): string => path.join(scaffold!.projectDir, LIBRARY, file);

  /** Runs scripts of the library one after the other, up to the first that fails. */
  const run = async (scripts: string, ...args: string[]): Promise<CommandResult> => {
    let result: CommandResult | undefined;
    for (const script of scripts.split(' && ')) {
      result = await runCommand('pnpm', ['run', script, ...args], {
        cwd: library(),
        timeout: 10 * MINUTE,
        // The comparison asks these about the pull request it runs for: here that would be devkit's own.
        unsetEnv: (name) => name.startsWith('GITHUB_'),
      });
      if (result.exitCode !== 0) break;
    }
    return result!;
  };

  const passes = async (scripts: string, ...args: string[]): Promise<CommandResult> => {
    const result = await run(scripts, ...args);
    expect(result.exitCode, `${scripts} on a fresh library:\n${result.output.slice(-3000)}`).toBe(0);
    return result;
  };

  const fails = (result: CommandResult, finding: RegExp): void => {
    expect(result.exitCode, result.output.slice(-3000)).not.toBe(0);
    expect(withoutCommandEcho(result.output)).toMatch(finding);
  };

  const failsOn = async ({ script, only, file, right, wrong, finding }: Mistake): Promise<void> => {
    const source = await readFile(library(file), 'utf8');
    expect(source, `${file} no longer holds what the mistake replaces`).toContain(right);
    await writeFile(library(file), source.replace(right, wrong));
    try {
      fails(await run(script, ...(only ? ['-g', only] : [])), finding);
    } finally {
      await writeFile(library(file), source);
    }
  };

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario('website-only'));
    await prepareLiveStack(scaffold.projectDir);
    const install = await runCommand('pnpm', ['install'], { cwd: scaffold.projectDir, timeout: 15 * MINUTE });
    expect(install.exitCode, install.output.slice(-3000)).toBe(0);
    const browser = await runCommand('pnpm', ['exec', 'playwright', 'install', 'chromium'], {
      cwd: library(),
      timeout: 8 * MINUTE,
    });
    expect(browser.exitCode, browser.output.slice(-3000)).toBe(0);
    await initGitHistory(scaffold.projectDir);
    for (const args of [
      // The copied packages' built files, which git ignores by their names.
      ['add', '--force', '.devkit-vendored'],
      ['commit', '--amend', '--quiet', '--no-edit'],
      ['update-ref', 'refs/remotes/origin/main', 'HEAD'],
    ]) {
      const git = await runCommand('git', args, { cwd: scaffold.projectDir });
      expect(git.exitCode, git.output).toBe(0);
    }
  }, 30 * MINUTE);

  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(gate.skip)('the light checks pass, each having read files', async () => {
    expect((await passes('format:check')).output).toMatch(/^All matched files use Prettier code style!$/m);
    expect(countStylelintFiles(await passes('lint:css', '--formatter', 'json'))).toBeGreaterThan(0);
    expect(countEslintFiles(await passes('lint:code', '--format', 'json'))).toBeGreaterThan(0);
    expect(astroCheckSummary((await passes('lint:types')).output)?.files).toBeGreaterThan(0);
    await passes('lint:unused');
  }, 15 * MINUTE);

  it.skipIf(gate.skip).each(LIGHT_MISTAKES)('$script fails on $title', failsOn, 5 * MINUTE);

  it.skipIf(gate.skip)('lint:unused fails on a file that nothing uses', async () => {
    const unused = library('src/components/leftover.module.css');
    await writeFile(unused, '.leftover {\n  color: inherit;\n}\n');
    try {
      fails(await run('lint:unused'), /leftover\.module\.css/);
    } finally {
      await unlink(unused);
    }
  }, 5 * MINUTE);

  it.skipIf(gate.skip)('the checks in a browser pass, each having run tests', async () => {
    for (const scripts of ['visual:check', 'test:components', 'visual:compare'])
      expect((await passes(scripts)).output, scripts).toMatch(/^\s*[1-9]\d* passed/m);
  }, 30 * MINUTE);

  it.skipIf(gate.skip).each(BROWSER_MISTAKES)('$script fails on $title', failsOn, 20 * MINUTE);

  it.skipIf(gate.skip)('visual:check fails on a component without a story', async () => {
    const stories = library(`${NOTICE}/Notice.stories.ts`);
    await rename(stories, `${stories}.away`);
    try {
      fails(await run('visual:check', '-g', 'every page or component is checked'), /Notice\.astro/);
    } finally {
      await rename(`${stories}.away`, stories);
    }
  }, 5 * MINUTE);
});
