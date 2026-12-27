/**
 * run — the checks of a scaffolded UI library, and the visual checks and `lint:unused` of the website built on it: each
 * passes on a fresh project, and fails on a mistake planted in it. The website's other checks are in
 * `run-website-checks`.
 *
 * The file has a `multi-website` scaffold of its own, whose websites each have a base path, so a mistake is planted in place and taken back out: no copies.
 * Its git history has one commit, which is `main` as the comparison sees it. The devkit packages are copied into it, not
 * linked: a linked `ui-checks` brings a Playwright of its own, and a clean checkout elsewhere can't follow the links.
 *
 * - The light checks read their report for proof that they read files. `lint:unused` prints nothing when it passes: that
 *   it reads the files is shown by the file it reports.
 * - The checks in a browser build Storybook, or the website. The comparison also builds `main` in a clean checkout, once
 *   for each: it keeps it.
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
const WEBSITE = 'website/main';
const NOTICE = 'src/components/notice';
const MINUTE = 60_000;

/** A mistake: one text in one file replaced by another. */
interface Mistake {
  readonly title: string;
  /** Where the check runs, and the file is: the library if missing. */
  readonly in?: typeof WEBSITE;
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
  {
    title: 'a list item outside a list',
    in: WEBSITE,
    script: 'visual:check',
    only: 'home',
    file: 'src/pages/[locale]/index.astro',
    right: '<h1>',
    wrong: '<li>Alone</li>\n  <h1>',
    finding: /listitem/,
  },
  {
    // Passes when the check opens the English page whatever language it names.
    title: 'a list item outside a list, on the "not found" page in one language',
    in: WEBSITE,
    script: 'visual:check',
    only: 'not-found',
    file: 'src/pages/404.astro',
    right: '<h1>',
    wrong: "{locale === 'ta' && <li>Alone</li>}\n    <h1>",
    finding: /listitem/,
  },
  {
    title: 'a page that is not in the list of screens',
    in: WEBSITE,
    script: 'visual:check',
    only: 'every page or component is checked',
    file: 'visual/screens.yaml',
    right: 'path: /',
    wrong: 'path: /elsewhere',
    finding: /index\.astro/,
  },
  {
    title: 'a change of the page that is not declared',
    in: WEBSITE,
    script: 'visual:compare',
    file: 'src/layouts/BaseLayout.astro',
    right: 'max-inline-size: var(--size-page)',
    wrong: 'max-inline-size: 20rem',
    finding: /\d+ pixels differ from main/,
  },
];

describe('run — the checks of a scaffolded UI library and its website [run]', () => {
  let scaffold: GeneratedScaffold | undefined;

  const at = (dir: string, file = ''): string => path.join(scaffold!.projectDir, dir, file);

  /** Runs scripts of a package one after the other, up to the first that fails. */
  const run = async (dir: string, scripts: string, ...args: string[]): Promise<CommandResult> => {
    let result: CommandResult | undefined;
    for (const script of scripts.split(' && ')) {
      result = await runCommand('pnpm', ['run', script, ...args], {
        cwd: at(dir),
        timeout: 10 * MINUTE,
        // The comparison asks these about the pull request it runs for: here that would be devkit's own.
        unsetEnv: (name) => name.startsWith('GITHUB_'),
      });
      if (result.exitCode !== 0) break;
    }
    return result!;
  };

  const passes = async (dir: string, scripts: string, ...args: string[]): Promise<CommandResult> => {
    const result = await run(dir, scripts, ...args);
    expect(result.exitCode, `${scripts} on a fresh ${dir}:\n${result.output.slice(-3000)}`).toBe(0);
    return result;
  };

  const fails = (result: CommandResult, finding: RegExp): void => {
    expect(result.exitCode, result.output.slice(-3000)).not.toBe(0);
    expect(withoutCommandEcho(result.output)).toMatch(finding);
  };

  const failsOn = async (mistake: Mistake): Promise<void> => {
    const { in: dir = LIBRARY, script, only, right, wrong, finding } = mistake;
    const file = at(dir, mistake.file);
    const source = await readFile(file, 'utf8');
    expect(source, `${file} no longer holds what the mistake replaces`).toContain(right);
    await writeFile(file, source.replace(right, wrong));
    try {
      fails(await run(dir, script, ...(only ? ['-g', only] : [])), finding);
    } finally {
      await writeFile(file, source);
    }
  };

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario('multi-website'));
    await prepareLiveStack(scaffold.projectDir);
    const install = await runCommand('pnpm', ['install'], { cwd: scaffold.projectDir, timeout: 15 * MINUTE });
    expect(install.exitCode, install.output.slice(-3000)).toBe(0);
    const browser = await runCommand('pnpm', ['exec', 'playwright', 'install', 'chromium'], {
      cwd: at(LIBRARY),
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
    expect((await passes(LIBRARY, 'format:check')).output).toMatch(/^All matched files use Prettier code style!$/m);
    expect(countStylelintFiles(await passes(LIBRARY, 'lint:css', '--formatter', 'json'))).toBeGreaterThan(0);
    expect(countEslintFiles(await passes(LIBRARY, 'lint:code', '--format', 'json'))).toBeGreaterThan(0);
    expect(astroCheckSummary((await passes(LIBRARY, 'lint:types')).output)?.files).toBeGreaterThan(0);
    for (const dir of [LIBRARY, WEBSITE]) await passes(dir, 'lint:unused');
  }, 15 * MINUTE);

  it.skipIf(gate.skip).each(LIGHT_MISTAKES)('$script fails on $title', failsOn, 5 * MINUTE);

  it.skipIf(gate.skip).each([LIBRARY, WEBSITE])('lint:unused in %s fails on a file that nothing uses', async (dir) => {
    const unused = at(dir, 'src/leftover.ts');
    await writeFile(unused, 'export const leftover = true;\n');
    try {
      fails(await run(dir, 'lint:unused'), /leftover\.ts/);
    } finally {
      await unlink(unused);
    }
  }, 5 * MINUTE);

  it.skipIf(gate.skip)('the checks in a browser pass, each having run tests', async () => {
    for (const [dir, scripts] of [
      [LIBRARY, 'visual:check'],
      [LIBRARY, 'test:components'],
      [LIBRARY, 'visual:compare'],
      [WEBSITE, 'visual:check'],
      [WEBSITE, 'visual:compare'],
    ] as const)
      expect((await passes(dir, scripts)).output, `${dir} ${scripts}`).toMatch(/^\s*[1-9]\d* passed/m);
  }, 30 * MINUTE);

  it.skipIf(gate.skip).each(BROWSER_MISTAKES)('$script fails on $title', failsOn, 20 * MINUTE);

  it.skipIf(gate.skip)('visual:check fails on a component without a story', async () => {
    const stories = at(LIBRARY, `${NOTICE}/Notice.stories.ts`);
    await rename(stories, `${stories}.away`);
    try {
      fails(await run(LIBRARY, 'visual:check', '-g', 'every page or component is checked'), /Notice\.astro/);
    } finally {
      await rename(`${stories}.away`, stories);
    }
  }, 5 * MINUTE);
});
