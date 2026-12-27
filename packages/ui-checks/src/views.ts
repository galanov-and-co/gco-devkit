import { pageAddress, storyAddress, type Screen } from './screens.ts';
import type { Checks } from './settings.ts';

/** The screen sizes of the page check. `target` is the smallest touch target there, in px. */
export const VIEWS = {
  'small phone': { width: 320, height: 640, target: 44, touch: true, dark: false },
  phone: { width: 375, height: 812, target: 44, touch: true, dark: true },
  tablet: { width: 768, height: 1024, target: 44, touch: true, dark: false },
  laptop: { width: 1280, height: 800, target: 24, touch: false, dark: false },
} as const;

export type ViewName = keyof typeof VIEWS;

export interface Visit {
  view: ViewName;
  language: string;
  address: string;
}

/**
 * The languages each view opens in. A language is opened only where it can break something the others can't: long words
 * and tall letters on the smallest screen, right-to-left on a phone, plain English on the wide ones. Japanese has the
 * shortest words, so the narrowest buttons. Right-to-left is mirrored English (`ar-XB`), because axe takes joined Arabic
 * letters for icons and skips their contrast.
 */
export function languagesByView(languages: string[], every = false): Record<ViewName, string[]> {
  const first = (...tags: string[]) => tags.filter((tag) => languages.includes(tag)).slice(0, 1);
  // Tamil has longer words than German, Burmese taller letters than Thai.
  const hardest = every ? languages : [...first('ta', 'de'), ...first('my', 'th')];
  return {
    'small phone': ['en-XA', ...hardest],
    phone: ['ar-XB', ...first('ja')],
    tablet: ['en'],
    laptop: ['en'],
  };
}

/** `UI_CHECKS_LANGUAGES=all` opens every page in every language of the site. */
export function wantsEveryLanguage(value = process.env['UI_CHECKS_LANGUAGES']): boolean {
  if (value && value !== 'all')
    throw new Error(`UI_CHECKS_LANGUAGES can only be "all", not "${value}"`);
  return value === 'all';
}

/** Every way the page check opens a screen. */
export function visits(screen: Screen, checks: Checks, every = false): Visit[] {
  const byView =
    checks.screens === 'pages' ? languagesByView(checks.languages, every) : languagesByView(['en']);
  return (Object.entries(byView) as [ViewName, string[]][]).flatMap(([view, usual]) => {
    if (checks.screens === 'stories') {
      const theme = VIEWS[view].dark ? (checks.themes[1] ?? checks.themes[0]) : checks.themes[0];
      return usual.map((language) => ({
        view,
        language,
        address: storyAddress(screen, language, theme),
      }));
    }
    const { languages } = screen;
    const opened = languages ? usual.filter((language) => languages.includes(language)) : usual;
    // A page that has none of the view's languages still opens in every view.
    return (opened.length ? opened : languages!.slice(0, 1)).map((language) => ({
      view,
      language,
      address: pageAddress(screen, language, checks),
    }));
  });
}

// Only a look at which letters a language uses; nothing is formatted.
// eslint-disable-next-line no-restricted-syntax
const script = (language: string) => new Intl.Locale(language).maximize().script;

/**
 * The pictures the comparison takes of a screen on each device, as name and address. Pages: English, longer text and
 * right-to-left, and the home page also in one language per further writing system. Stories: longer text in every theme,
 * and right-to-left once.
 */
export function shots(
  screen: Screen,
  checks: Checks,
): Map<string, { address: string; language: string }> {
  if (checks.screens === 'stories') {
    const [main] = checks.themes;
    return new Map([
      ...checks.themes.map(
        (theme) =>
          [theme, { address: storyAddress(screen, 'en-XA', theme), language: 'en-XA' }] as const,
      ),
      ['right-to-left', { address: storyAddress(screen, 'ar-XB', main), language: 'ar-XB' }],
    ]);
  }
  const perScript = new Map(
    checks.languages.toReversed().map((language) => [script(language), language]),
  );
  perScript.delete('Latn');
  const languages = screen.languages ?? [
    'en',
    'en-XA',
    'ar-XB',
    ...(screen.path === '/' ? perScript.values() : []),
  ];
  return new Map(
    languages.map((language) => [
      language,
      { address: pageAddress(screen, language, checks), language },
    ]),
  );
}

interface Opened {
  checks: Checks;
  screens: Screen[];
}

/** What `main` compares and the branch no longer does, although the screen is still there: a language, a theme, or one language of a page. */
export function dropped(main: Opened, branch: Opened): { screen: string; view: string }[] {
  const setting = main.checks.screens === 'pages' ? 'language' : 'theme';
  const values = ({ checks }: Opened) =>
    checks.screens === 'pages' ? checks.languages : checks.themes;
  const gone = values(main).filter((value) => !values(branch).includes(value));
  return [
    ...gone.map((value) => ({ screen: `${setting} ${value}`, view: '' })),
    ...branch.screens.flatMap((screen) => {
      const old = main.screens.find(({ id }) => id === screen.id);
      const kept = shots(screen, branch.checks);
      return [...(old ? shots(old, main.checks).keys() : [])]
        .filter((shot) => !kept.has(shot) && !gone.includes(shot))
        .map((shot) => ({ screen: screen.id, view: shot }));
    }),
  ];
}
