import { expect, test } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { SamplePage } from './texts.ts';

const PACKAGE = join(import.meta.dirname, '..');
const { name } = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8')) as {
  name: string;
};
const PLAYWRIGHT = join(PACKAGE, 'node_modules/@playwright/test/cli.js');
const BIN = join(PACKAGE, 'bin/ui-checks.js');

type Files = Record<string, string>;

const settingsFile = (settings: string) =>
  `import type { Checks } from '${name}';\nexport const checks: Checks = { build: 'dist', serve: 'node ${PACKAGE}/tests/serve.ts $BUILD $PORT $BASE', ${settings} };`;

/** A project in a repository of its own, set up as the README says, with `main` as the branch it is compared with. */
class Project {
  readonly folder = realpathSync(mkdtempSync(join(tmpdir(), 'ui-checks-project-')));

  constructor(settings: string, main: Files) {
    this.write({
      '.gitignore': 'node_modules\ndist\n.visual\n',
      'package.json': JSON.stringify({
        name: 'sample',
        type: 'module',
        private: true,
        scripts: { 'visual:build': 'node build.mjs' },
      }),
      'pnpm-lock.yaml': `lockfileVersion: '9.0'\nimporters:\n  .: {}\n`,
      'build.mjs': `import { cpSync } from 'node:fs'; cpSync('site', 'dist', { recursive: true });`,
      'visual/checks.ts': settingsFile(settings),
      'visual/playwright.config.ts': `import { checksConfig } from '${name}';\nimport { checks } from './checks.ts';\nexport default checksConfig(checks);`,
      'visual/page-check.e2e.test.ts': `import { pageCheck } from '${name}';\nimport { checks } from './checks.ts';\npageCheck(checks);`,
      'visual/compare.vrt.test.ts': `import { compareWithMain } from '${name}';\nimport { checks } from './checks.ts';\ncompareWithMain(checks);`,
      'visual/review-shots.e2e.test.ts': `import { reviewShots } from '${name}';\nimport { checks } from './checks.ts';\nreviewShots(checks);`,
      ...main,
    });
    for (const [link, target] of [
      [name, PACKAGE],
      ['@playwright/test', join(PACKAGE, 'node_modules/@playwright/test')],
    ] as const) {
      mkdirSync(dirname(join(this.folder, 'node_modules', link)), { recursive: true });
      symlinkSync(target, join(this.folder, 'node_modules', link));
    }
    this.git('init', '--quiet', '--initial-branch=main');
    this.commit('main');
    this.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  }

  write(files: Files): void {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(this.folder, file)), { recursive: true });
      writeFileSync(join(this.folder, file), text);
    }
  }

  git(...args: string[]): string {
    return execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
      {
        cwd: this.folder,
        encoding: 'utf8',
      },
    ).trim();
  }

  commit(message: string): void {
    this.git('add', '--all');
    this.git('commit', '--quiet', '-m', message);
  }

  run(args: string[], env: NodeJS.ProcessEnv = {}): { output: string; failed: boolean } {
    const { stdout, stderr, status } = spawnSync(process.execPath, args, {
      cwd: this.folder,
      encoding: 'utf8',
      env: {
        ...process.env,
        UI_CHECKS_PORT: undefined,
        GITHUB_EVENT_NAME: undefined,
        FORCE_COLOR: '0',
        ...env,
      },
    });
    return { output: stdout + stderr, failed: status !== 0 };
  }

  buildBoth(env?: NodeJS.ProcessEnv): string {
    const { output, failed } = this.run([BIN, 'build-main'], env);
    expect(failed, output).toBe(false);
    execFileSync(process.execPath, ['build.mjs'], { cwd: this.folder });
    return output;
  }

  playwright(...args: string[]) {
    return this.run([PLAYWRIGHT, ...args, '--config=visual/playwright.config.ts']);
  }

  /** The report by section, each with its lines. */
  report(): Record<string, string> {
    const [, ...sections] = readFileSync(
      join(this.folder, '.visual/report/summary.md'),
      'utf8',
    ).split('\n## ');
    return Object.fromEntries(
      sections.map((section) => [section.slice(0, section.indexOf(' (')), section]),
    );
  }
}

const site = (pages: Record<string, SamplePage>): Files => ({
  'site/site.json': JSON.stringify(pages),
});
const late: SamplePage = {
  main: '<section aria-busy="true"></section>',
  after:
    '<script>fetch("/data").then(()=>{const s=document.querySelector("section");s.textContent="{sentence}";s.removeAttribute("aria-busy")})</script>',
};
const layers = (order: string): SamplePage => ({
  css: `@layer ${order}; @layer page{.x{color:red}} @layer base{.x{color:blue}}`,
  main: '<p class="x">{name}</p>',
});
const recoloured = (colour: string): SamplePage => ({
  css: `.y{color:${colour}}`,
  main: '<p class="y">{name}</p>',
});
const outlined = (colour: string): SamplePage => ({
  css: `.y:focus{outline:2px solid ${colour}}`,
  main: '<button type="button" class="y">{save}</button>',
  after: '<script>document.querySelector(".y").focus()</script>',
});
const LEAVES: SamplePage = { after: '<script>location.replace("/en/moved")</script>' };
const moved = (space: number): SamplePage => ({ css: `button{margin-inline-start:${space}px}` });

test.describe('pages', () => {
  test('equal builds give no difference, three times in a row, even with data that comes late', () => {
    const project = new Project(`screens: 'pages', languages: ['en']`, {
      ...site({ '/': {}, '/late': late }),
      'visual/screens.yaml': 'home: { path: / }\nlate: { path: /late }\n',
    });
    project.buildBoth();
    const { output, failed } = project.playwright('test', 'compare', '--repeat-each=3');
    expect(failed, output).toBe(false);
    expect(output).toContain('The same: 36');
    expect(project.report()).toEqual({});

    const review = project.playwright('test', 'review-shots', '--grep=late');
    expect(review.failed, review.output).toBe(false);
    expect(existsSync(join(project.folder, '.visual/review/late/default/phone-ar-XB.png'))).toBe(
      true,
    );
  });

  test('every kind of change is reported once, joined from two machines', async ({ page }) => {
    const listed = (names: string[]) =>
      names.map((id) => `${id}: { path: /${id}, languages: [en] }\n`).join('') +
      'mirrored: { path: /mirrored, languages: [en, ar-XB] }\n';
    const same = [
      'moved',
      'recoloured',
      'outlined',
      'layers',
      'broken',
      'declared',
      'excused',
      'leaves',
      'left',
      'repaired',
    ];
    const project = new Project(`screens: 'pages', languages: ['en', 'de']`, {
      ...site({
        '/moved': moved(0),
        '/recoloured': recoloured('#111'),
        '/outlined': outlined('#111'),
        '/layers': layers('base, page'),
        '/broken': {},
        '/declared': {},
        '/excused': {},
        '/mirrored': {},
        '/removed': {},
        '/leaves': {},
        '/left': LEAVES,
        '/repaired': LEAVES,
      }),
      'visual/screens.yaml': listed([...same, 'removed']),
      'visual/changes/old.yaml': '- { screens: ["*"], change: Everything, why: Older work }',
    });
    project.git('switch', '--quiet', '-c', 'work');
    project.write({
      ...site({
        '/moved': moved(1),
        '/recoloured': recoloured('#112'),
        '/outlined': outlined('#112'),
        '/layers': layers('page, base'),
        '/declared': { main: '<p>{name}</p>' },
        '/excused': { css: 'h1{color:green}' },
        '/mirrored': { css: 'h1{color:blue}' },
        '/new': {},
        '/leaves': LEAVES,
        '/left': {},
        '/repaired': {},
      }),
      'visual/checks.ts': settingsFile(`screens: 'pages', languages: ['en']`),
      'visual/screens.yaml': listed([...same, 'new']),
      'visual/changes/new.yaml': `
- { screens: [declared/*], change: A second sentence, why: Asked for }
- { screens: [mirrored], languages: [ar-XB], change: Only mirrored, why: Asked for }
- { screens: [repaired], change: Has its own page again, why: Asked for }
- { screens: [excused], languages: [ar-XB], change: Not in English, why: Asked for }
- { screens: [moved/defualt], change: Moved, why: A typing mistake }
- { screens: [new/default], change: Nothing to see, why: Forgotten }`,
    });
    project.commit('work');
    project.buildBoth();

    for (const shard of [1, 2]) {
      const { failed } = project.run(
        [
          PLAYWRIGHT,
          'test',
          'compare',
          '--config=visual/playwright.config.ts',
          `--shard=${shard}/2`,
          '--reporter=blob',
        ],
        {
          PLAYWRIGHT_BLOB_OUTPUT_FILE: join(project.folder, `.visual/blobs/${shard}.zip`),
        },
      );
      expect(failed).toBe(true);
    }
    const { output } = project.playwright('merge-reports', '.visual/blobs');
    expect(output).toContain('there is no screen moved/defualt');
    expect(output).toMatch(
      /\d+ pixels differ from main, and no file in visual\/changes declares it/,
    );

    const report = project.report();
    expect(Object.keys(report)).toEqual([
      'Not compared',
      'Changed, not declared',
      'Changed as declared: look at each',
      'New: look at each',
      'Removed',
      'Declared, but nothing changed',
    ]);
    expect(report['Not compared']).toContain(
      'broken/default: phone en: /en/broken answers 404, not 200',
    );
    expect(report['Not compared']).toContain(
      'leaves/default: phone en: /en/leaves ends on /en/moved',
    );
    expect(report['Not compared']).toContain(
      'left/default: phone en: on main, /en/left ends on /en/moved',
    );
    const undeclared = [
      ...report['Changed, not declared']!.matchAll(/^- (\w+)\/default, up to (\d+) pixels/gm),
    ];
    expect(undeclared.map(([, id]) => id).sort()).toEqual([
      'excused',
      'layers',
      'mirrored',
      'moved',
      'outlined',
      'recoloured',
    ]);
    const sizes = undeclared.map(([, , pixels]) => Number(pixels));
    expect(sizes).toEqual(sizes.toSorted((a, b) => b - a));
    expect(report['Changed as declared: look at each']).toMatch(
      /- declared\/default, up to \d+ pixels, "A second sentence"/,
    );
    // Declared only for right-to-left, so the same change in English still fails.
    expect(report['Changed as declared: look at each']).toMatch(
      /- mirrored\/default, up to \d+ pixels, "Only mirrored"/,
    );
    expect(report['New: look at each']).toContain('- new/default');
    expect(report['New: look at each']).toContain('- repaired/default');
    expect(report['Removed']).toContain('- removed/default');
    expect(report['Removed']).toContain('- language de');
    expect(report['Declared, but nothing changed']).toContain('new.yaml: Nothing to see');
    expect(report['Declared, but nothing changed']).toContain('new.yaml: Not in English');
    expect(existsSync(join(project.folder, '.visual/report/moved-default-phone-en.png'))).toBe(
      true,
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(pathToFileURL(join(project.folder, '.visual/ui-checks.html')).href);
    await expect(page.locator('h2')).toHaveText([
      /^Not compared/,
      /^Changed, not declared/,
      /^Changed as declared/,
      /^New/,
      /^Removed/,
      /^Declared, but nothing changed/,
    ]);
    const widths = await page
      .locator('img')
      .evaluateAll((images) => images.map((image) => (image as HTMLImageElement).naturalWidth));
    expect(widths.length).toBeGreaterThan(5);
    expect(widths).not.toContain(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

    // With the keyboard alone: into full size, on to the next picture, and back to where it was.
    const wide = page.getByRole('link', { name: 'new/default, desktop en', exact: true });
    await wide.focus();
    await page.keyboard.press('Enter');
    await expect(wide.locator('img')).toHaveCSS('width', '1280px');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Previous' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('figure:target img')).toHaveAttribute('alt', /^new\/default, phone/);
    await page.getByRole('link', { name: 'Close' }).click();
    await expect(page.locator('figure:target')).toHaveCount(0);
  });

  test('the page check opens every listed page in every view', () => {
    const project = new Project(`screens: 'pages', languages: ['en', 'de', 'fr']`, {
      ...site({ '/': { main: '<img src="/moved/dot.svg" alt="">' } }),
      'site/dot.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>',
      'src/pages/[locale]/index.astro': '',
      'src/pages/404.astro': '',
      'visual/screens.yaml':
        'home: { path: / }\nnot-found: { path: /nowhere, status: 404, languages: [en] }\n',
    });
    execFileSync(process.execPath, ['build.mjs'], { cwd: project.folder });
    const { output, failed } = project.playwright('test', 'page-check');
    expect(failed, output).toBe(false);
    expect(output).toContain('not-found/default: small phone en');
    expect(output).toContain('10 passed');
    expect(output).not.toContain('home/default: small phone fr');

    const list = project.run(
      [PLAYWRIGHT, 'test', 'page-check', '--list', '--config=visual/playwright.config.ts'],
      { UI_CHECKS_LANGUAGES: 'all' },
    );
    expect(list.output).toContain('home/default: small phone fr');
  });

  test('a site that moves from the root to a base path is checked there and compared with the old one', () => {
    const project = new Project(`screens: 'pages', languages: ['en']`, {
      ...site({ '/': {} }),
      'src/pages/[locale]/index.astro': '',
      'visual/screens.yaml': 'home: { path: /, languages: [en] }',
    });
    project.git('switch', '--quiet', '-c', 'work');
    project.write({
      'visual/checks.ts': settingsFile(`screens: 'pages', languages: ['en'], base: '/main'`),
    });
    project.commit('work');
    project.buildBoth();
    const { output, failed } = project.playwright('test', 'compare', 'page-check');
    expect(failed, output).toBe(false);
    expect(output).toContain('The same: 2');
    // The comparison ends last and leaves the other report alone.
    expect(readFileSync(join(project.folder, '.visual/report/page-check.md'), 'utf8')).toContain(
      'Checks: 5, failed: 0',
    );
  });
});

test('on GitHub, main is the first parent of the merge, and a main without checks makes every screen new', () => {
  const project = new Project(`screens: 'pages', languages: ['en']`, {
    'package.json': '{ "name": "sample", "type": "module" }',
  });
  const before = project.git('rev-parse', 'HEAD');
  project.git('switch', '--quiet', '-c', 'work');
  project.write({
    ...site({ '/': {} }),
    'visual/screens.yaml': 'home: { path: /, languages: [en] }',
  });
  project.commit('work');
  const sha = project.git('rev-parse', 'HEAD');
  project.git('switch', '--quiet', 'main');
  project.git('merge', '--quiet', '--no-ff', '-m', 'merge', 'work');
  project.write({ '.visual/event.json': JSON.stringify({ pull_request: { head: { sha } } }) });
  const github = {
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_EVENT_PATH: join(project.folder, '.visual/event.json'),
  };
  expect(project.buildBoth(github)).toContain(`${before} has no visual:build yet`);
  expect(project.buildBoth(github)).toContain(`${before} is already built`);
  const { output, failed } = project.playwright('test', 'compare');
  expect(failed, output).toBe(false);
  expect(project.report()['New: look at each']).toContain('- home/default');
});

test('refuses a server that serves another build than its own', () => {
  const project = new Project(
    `screens: 'pages', languages: ['en'], serve: 'node ${PACKAGE}/tests/serve.ts dist $PORT $BASE # not $BUILD'`,
    { ...site({ '/': {} }), 'visual/screens.yaml': 'home: { path: /, languages: [en] }' },
  );
  project.buildBoth();
  const { output, failed } = project.playwright('test', 'compare');
  expect(failed).toBe(true);
  expect(output).toMatch(/The server for the build of main serves the build of this branch/);
});

test('the report names a server that does not start, on one machine and in the joined report', () => {
  const project = new Project(
    `screens: 'pages', languages: ['en'], serve: 'test -z "$BROKEN" && node ${PACKAGE}/tests/serve.ts $BUILD $PORT $BASE'`,
    { ...site({ '/': {} }), 'visual/screens.yaml': 'home: { path: / }' },
  );
  project.buildBoth();
  const compare = [PLAYWRIGHT, 'test', 'compare', '--config=visual/playwright.config.ts'];
  const line = /^Not compared \(1\)\n\n- .*webServer.*\n$/;

  expect(project.run(compare, { BROKEN: 'yes' }).failed).toBe(true);
  expect(project.report()['Not compared']).toMatch(line);

  for (const shard of [1, 2, 3])
    project.run([...compare, `--shard=${shard}/3`, '--reporter=blob'], {
      PLAYWRIGHT_BLOB_OUTPUT_FILE: join(project.folder, `.visual/blobs/${shard}.zip`),
      BROKEN: shard === 2 ? 'yes' : '',
    });
  expect(project.playwright('merge-reports', '.visual/blobs').output).toContain('The same: 4');
  expect(project.report()['Not compared']).toMatch(line);
});

test('stories are compared in every theme', () => {
  const project = new Project(`screens: 'stories', themes: ['light', 'dark']`, {});
  const stories = join(PACKAGE, 'tests/.stories');
  const target = join(project.folder, 'site');
  cpSync(stories, target, { recursive: true });
  const listed = (ids: string[]) => {
    const { v, entries } = JSON.parse(readFileSync(join(stories, 'index.json'), 'utf8')) as {
      v: number;
      entries: Files;
    };
    project.write({
      'site/index.json': JSON.stringify({
        v,
        entries: Object.fromEntries(ids.map((id) => [`samples--${id}`, entries[`samples--${id}`]])),
      }),
    });
  };
  listed(['good', 'fading']);
  project.commit('stories');
  project.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  project.git('switch', '--quiet', '-c', 'work');
  project.buildBoth();
  const equal = project.playwright('test', 'compare', '--repeat-each=3');
  expect(equal.failed, equal.output).toBe(false);
  expect(equal.output).toContain('The same: 36');

  listed(['good', 'crashed']);
  project.write({
    'site/look.css': readFileSync(join(stories, 'look.css'), 'utf8').replace('8px', '9px'),
  });
  project.buildBoth();
  expect(project.playwright('test', 'compare').failed).toBe(true);
  const report = project.report();
  expect(report['Changed, not declared']).toMatch(
    /- samples\/good, up to \d+ pixels\n {2}- (phone|desktop) (light|dark|right-to-left): /,
  );
  expect(report['Removed']).toContain('samples/fading');
  expect(report['Not compared']).toContain('the story crashed: no such option');
});

test('a Storybook with one theme needs no theme switch, one with two does', () => {
  const stories = join(PACKAGE, 'tests/.stories');
  const project = new Project(`screens: 'stories', themes: ['light']`, {
    'src/components/Good.svelte': '',
  });
  cpSync(stories, join(project.folder, 'site'), { recursive: true });
  const { v, entries } = JSON.parse(readFileSync(join(stories, 'index.json'), 'utf8')) as {
    v: number;
    entries: Record<string, object>;
  };
  const good = { ...entries['samples--good'], componentPath: './src/components/Good.svelte' };
  project.write({
    'site/index.json': JSON.stringify({ v, entries: { 'samples--good': good } }),
    'site/iframe.html': readFileSync(join(stories, 'iframe.html'), 'utf8').replace(
      '<head>',
      '<head><script>window.oneTheme = true</script>',
    ),
  });
  project.commit('stories');
  project.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  project.buildBoth();
  for (const check of ['page-check', 'compare']) {
    const { output, failed } = project.playwright('test', check);
    expect(failed, output).toBe(false);
  }

  project.write({
    'visual/checks.ts': settingsFile(`screens: 'stories', themes: ['light', 'dark']`),
  });
  const { output } = project.playwright('test', 'page-check');
  expect(output).toContain('the Storybook has no toolbar setting theme with dark');
});
