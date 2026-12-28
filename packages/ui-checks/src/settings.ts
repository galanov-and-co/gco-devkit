import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Settings {
  /** The folder `visual:build` writes. */
  build: string;
  /**
   * A command that serves the folder in `$BUILD` at the port in `$PORT`, such as `node visual/serve.ts $BUILD $PORT`.
   * `$BASE` is the base path of that build, or `/`.
   */
  serve: string;
  /** Fonts the styles name on purpose although the project doesn't ship them, because visitors have them. */
  systemFonts?: string[];
}

/** A project's settings, the export `checks` of `visual/checks.ts`. */
export type Checks = Settings &
  (
    | {
        /** The pages in `visual/screens.yaml`. */
        screens: 'pages';
        /** The languages of the site, without `en-XA` and `ar-XB`. */
        languages: string[];
        /** The path the whole site is below, such as `/admin`, if it isn't served from `/`. */
        base?: string;
      }
    | {
        /** The stories of a built Storybook, whose toolbar has the settings `text` and, for more than one theme, `theme`. */
        screens: 'stories';
        /** The values of `theme`, the main one first. */
        themes: [string, ...string[]];
      }
  );

/** What goes in front of every address: `/admin`, or nothing for a site served from `/`. */
export function basePath(checks: Checks): string {
  const base = (checks.screens === 'pages' && checks.base) || '/';
  if (!base.startsWith('/'))
    throw new Error(`"base" in ${SETTINGS_FILE} has to start with /: "${base}"`);
  return base.replace(/\/$/, '');
}

export const hasOneTheme = (checks: Checks) =>
  checks.screens === 'stories' && checks.themes.length === 1;

/** One build to open, with the list of screens that belongs to it. */
export interface Side {
  checks: Checks;
  /** The folder with the build. */
  build: string;
  /** The folder with `screens.yaml` and `changes/`. */
  visual: string;
}

/** Everything the checks write. Git ignores it. */
export const OUTPUT = '.visual';
export const MAIN = join(OUTPUT, 'main');
export const SETTINGS_FILE = 'visual/checks.ts';

export const branchSide = (checks: Checks): Side => ({
  checks,
  build: checks.build,
  visual: 'visual',
});

/** The commit of `main` that `build-main` prepared. */
export const comparedCommit = () => readFileSync(join(MAIN, 'commit'), 'utf8');

/** What `build-main` prepared: `undefined` if `main` has no checks yet, so every screen is new. */
export function mainSide(): Side | undefined {
  if (!existsSync(join(MAIN, 'commit')))
    throw new Error('There is no build of main to compare with: run `ui-checks build-main` first');
  if (!existsSync(join(MAIN, 'checks.json'))) return undefined;
  const checks = JSON.parse(readFileSync(join(MAIN, 'checks.json'), 'utf8')) as Checks;
  return { checks, build: join(MAIN, 'build'), visual: join(MAIN, 'visual') };
}
