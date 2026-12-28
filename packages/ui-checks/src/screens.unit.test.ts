import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

import { findChange, readChanges } from './changes.ts';
import { findUnchecked } from './completeness.ts';
import { readPages, readScreens } from './screens.ts';
import type { Checks } from './settings.ts';
import { dropped, languagesByView, shots, visits, wantsEveryLanguage } from './views.ts';

const pages = {
  screens: 'pages',
  build: 'dist',
  serve: '',
  languages: ['en', 'de', 'th', 'ja', 'ar'],
} satisfies Checks;
const stories = {
  screens: 'stories',
  build: 'dist',
  serve: '',
  themes: ['light', 'dark'],
} satisfies Checks;

function folder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'ui-checks-test-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const project = (files: Record<string, string>) => {
  const root = folder(files);
  const before = process.cwd();
  process.chdir(root);
  onTestFinished(() => process.chdir(before));
  return root;
};

describe('screens.yaml', () => {
  const read = (text: string) => readPages(join(folder({ 'screens.yaml': text }), 'screens.yaml'));

  it('gives one screen per state, with its own query if it has one', () => {
    expect(
      read(`
home: { path: / }
sign-in:
  path: /sign-in
  states: [default, wrong-code, expired: 'token=old']
story: { path: /stories?id=1, states: [long], languages: [en] }
not-found: { path: /nowhere, status: 404 }`),
    ).toEqual([
      { id: 'home/default', path: '/' },
      { id: 'sign-in/default', path: '/sign-in' },
      { id: 'sign-in/wrong-code', path: '/sign-in?state=wrong-code' },
      { id: 'sign-in/expired', path: '/sign-in?token=old' },
      { id: 'story/long', path: '/stories?id=1&state=long', languages: ['en'] },
      { id: 'not-found/default', path: '/nowhere', status: 404 },
    ]);
  });

  it.each([
    ['a misspelt setting', 'home: { path: /, state: [long] }', 'unknown setting state'],
    ['a missing path', 'home: { states: [long] }', 'needs a path'],
    [
      'a name that reads like a state',
      'account/security: { path: /a }',
      "can't have a / in its name",
    ],
  ])('refuses %s', (_, text, message) => {
    expect(() => read(text)).toThrow(message);
  });

  it('refuses an empty list, which would check nothing', () => {
    expect(() =>
      readScreens({ checks: pages, build: '', visual: folder({ 'screens.yaml': '' }) }),
    ).toThrow('no screen to check');
  });
});

const index = JSON.stringify({
  entries: {
    'a-button--plain': {
      type: 'story',
      id: 'a-button--plain',
      componentPath: './src/components/button/Button.astro',
    },
    'a-button--docs': { type: 'docs', id: 'a-button--docs' },
  },
});

it('reads the stories of a built Storybook, without its documentation pages', () => {
  const build = folder({ 'index.json': index });
  expect(readScreens({ checks: stories, build, visual: '' })).toEqual([
    { id: 'a-button/plain', path: '/iframe.html?id=a-button--plain&viewMode=story' },
  ]);
});

describe('languages', () => {
  const opened = (languages?: string[]) =>
    visits({ id: 'home/default', path: '/', ...(languages && { languages }) }, pages).map(
      ({ view, language }) => `${view} ${language}`,
    );

  it('opens a page in the languages that can break each view', () => {
    expect(opened()).toEqual([
      'small phone en-XA',
      'small phone de',
      'small phone th',
      'phone ar-XB',
      'phone ja',
      'tablet en',
      'laptop en',
    ]);
  });

  it('opens a page in every view, even one that has none of the languages of the view', () => {
    expect(opened(['en'])).toEqual(['small phone en', 'phone en', 'tablet en', 'laptop en']);
    expect(opened(['de', 'en'])).toEqual(['small phone de', 'phone de', 'tablet en', 'laptop en']);
  });

  it('takes Tamil and Burmese instead of German and Thai if the site has them', () => {
    expect(languagesByView(['en', 'de', 'th', 'ta', 'my'])['small phone']).toEqual([
      'en-XA',
      'ta',
      'my',
    ]);
  });

  it('opens an English-only site in made-up text and right-to-left', () => {
    expect(languagesByView(['en'])).toEqual({
      'small phone': ['en-XA'],
      phone: ['ar-XB'],
      tablet: ['en'],
      laptop: ['en'],
    });
  });

  it('opens every language with UI_CHECKS_LANGUAGES=all', () => {
    const everywhere = visits({ id: 'home/default', path: '/' }, pages, wantsEveryLanguage('all'));
    expect(everywhere.map(({ language }) => language)).toEqual(
      expect.arrayContaining(pages.languages),
    );
    expect(wantsEveryLanguage(undefined)).toBe(false);
    expect(() => wantsEveryLanguage('true')).toThrow('can only be "all"');
  });

  it('opens a story in the second theme on the dark phone', () => {
    const [, phone] = visits({ id: 'a/b', path: '/iframe.html?id=a--b' }, stories);
    expect(phone).toEqual({
      view: 'phone',
      language: 'ar-XB',
      address: '/iframe.html?id=a--b&globals=text:ar-XB;theme:dark',
    });
  });

  it('photographs a page in three languages, and the home page also in one per writing system', () => {
    expect([...shots({ id: 'terms/default', path: '/terms' }, pages).keys()]).toEqual([
      'en',
      'en-XA',
      'ar-XB',
    ]);
    expect([...shots({ id: 'home/default', path: '/' }, pages).keys()].sort()).toEqual([
      'ar',
      'ar-XB',
      'en',
      'en-XA',
      'ja',
      'th',
    ]);
    expect([...shots({ id: 'a/b', path: '/' }, stories).keys()]).toEqual([
      'light',
      'dark',
      'right-to-left',
    ]);
  });
});

describe('what main opens and the branch no longer does', () => {
  const home = { id: 'home/default', path: '/' };

  it('names a language or theme once, not for every screen', () => {
    const fewer = { ...pages, languages: ['en', 'de', 'ja', 'ar'] };
    expect(dropped({ checks: pages, screens: [home] }, { checks: fewer, screens: [home] })).toEqual(
      [{ screen: 'language th', view: '' }],
    );
    const light = { ...stories, themes: ['light'] } satisfies Checks;
    expect(
      dropped({ checks: stories, screens: [home] }, { checks: light, screens: [home] }),
    ).toEqual([{ screen: 'theme dark', view: '' }]);
  });

  it('names a language that one page lost', () => {
    const [before, after] = [['en', 'de'], ['en']].map((languages) => ({
      checks: pages,
      screens: [{ ...home, languages }],
    }));
    expect(dropped(before!, after!)).toEqual([{ screen: 'home/default', view: 'de' }]);
  });
});

describe('visual/changes', () => {
  const entry = "- { screens: ['sign-in/*'], change: The button is blue, why: New brand }\n";
  const known = { screens: ['sign-in/default', 'home/default'], languages: ['en', 'ar-XB'] };

  it('counts only files that main does not have yet', () => {
    const branch = folder({
      'changes/new.yaml': entry,
      'changes/old.yaml': '- { screens: ["*"], change: All, why: Old }',
    });
    const main = folder({ 'changes/old.yaml': '' });
    const { changes, problems } = readChanges(branch, main, known);
    expect(problems).toEqual([]);
    expect(findChange(changes, 'sign-in/default', 'en')).toMatchObject({
      change: 'The button is blue',
      file: 'new.yaml',
    });
    expect(findChange(changes, 'home/default', 'en')).toBeUndefined();
  });

  it('takes the name of a page for all its states', () => {
    const { changes, problems } = readChanges(
      folder({ 'changes/a.yaml': '- { screens: [sign-in], change: a, why: b }' }),
      undefined,
      { ...known, screens: [...known.screens, 'sign-in-help/default'] },
    );
    expect(problems).toEqual([]);
    expect(findChange(changes, 'sign-in/default', 'en')).toBeDefined();
    expect(findChange(changes, 'sign-in-help/default', 'en')).toBeUndefined();
  });

  it('covers every language, or only those it names', () => {
    const { changes, problems } = readChanges(
      folder({
        'changes/a.yaml': `
- { screens: [sign-in], languages: [ar-XB], change: Mirrored, why: b }
- { screens: [home], change: Everywhere, why: b }`,
      }),
      undefined,
      known,
    );
    expect(problems).toEqual([]);
    const found = (screen: string) =>
      known.languages.map((language) => findChange(changes, screen, language)?.change);
    expect(found('sign-in/default')).toEqual([undefined, 'Mirrored']);
    expect(found('home/default')).toEqual(['Everywhere', 'Everywhere']);
  });

  it.each([
    [
      'a language that is not compared',
      '- { screens: [home], languages: [ar-XB, fr], change: a, why: b }',
      'a.yaml: no picture is compared in fr, only in en, ar-XB',
    ],
    [
      'a language outside a list',
      '- { screens: [home], languages: ar-XB, change: a, why: b }',
      'a.yaml: languages has to be a list, such as [en]',
    ],
    [
      'languages with nothing in it',
      '- { screens: [home], languages: [], change: a, why: b }',
      'a.yaml: languages has to be a list, such as [en]',
    ],
    [
      'a screen that does not exist',
      '- { screens: [sing-in/default], change: a, why: b }',
      'there is no screen sing-in/default',
    ],
    [
      'an entry without a reason',
      '- { screens: [home/default], change: a }',
      'needs a list of screens, change and why',
    ],
    ['a file that is no list', 'screens: [home/default]', 'has to be a list'],
  ])('reports %s', (_, text, message) => {
    expect(
      readChanges(folder({ 'changes/a.yaml': text }), undefined, known).problems.join(),
    ).toContain(message);
  });
});

describe('completeness', () => {
  const unlisted = (screens: string, files: string[]) => {
    const root = project({
      'visual/screens.yaml': screens,
      ...Object.fromEntries(files.map((file) => [`src/pages/${file}`, ''])),
    });
    return findUnchecked({ checks: pages, build: '', visual: join(root, 'visual') });
  };

  it('finds a page that is not listed', () => {
    const files = [
      '[locale]/index.astro',
      '[locale]/terms/index.astro',
      '[locale]/[team]/users.astro',
      '404.astro',
      '[locale]/_part.astro',
    ];
    const listed =
      'home: { path: / }\nusers: { path: /acme/users/, states: [empty] }\nnot-found: { path: /nowhere, status: 404 }';
    expect(unlisted(listed, files)).toEqual([
      'src/pages/[locale]/terms/index.astro is not in visual/screens.yaml',
    ]);
  });

  it('counts an address only for the page that answers it', () => {
    const files = [
      '[locale]/terms.astro',
      '[locale]/[slug].astro',
      '[locale]/[...rest].astro',
      '[locale]/blog/[...post].astro',
    ];
    expect(unlisted('terms: { path: /terms }\nblog: { path: /blog }', files)).toEqual([
      'src/pages/[locale]/[...rest].astro is not in visual/screens.yaml',
      'src/pages/[locale]/[slug].astro is not in visual/screens.yaml',
    ]);
  });

  it('finds pages that are Markdown or HTML', () => {
    const files = ['[locale]/index.astro', '[locale]/a.md', '[locale]/b.mdx', '[locale]/c.html'];
    expect(unlisted('home: { path: / }', files)).toEqual(
      ['a.md', 'b.mdx', 'c.html'].map(
        (file) => `src/pages/[locale]/${file} is not in visual/screens.yaml`,
      ),
    );
  });

  it('leaves out the page for a broken server, which the checks cannot open', () => {
    expect(unlisted('home: { path: / }', ['[locale]/index.astro', '500.astro'])).toEqual([]);
  });

  it('refuses a project without pages, which would always pass', () => {
    expect(() => unlisted('home: { path: / }', [])).toThrow('no page');
  });

  it('finds a component without a story', () => {
    const build = folder({ 'index.json': index });
    project({ 'src/components/button/Button.astro': '', 'src/components/menu/Menu.svelte': '' });
    expect(findUnchecked({ checks: stories, build, visual: '' })).toEqual([
      'src/components/menu/Menu.svelte has no story',
    ]);
  });
});
