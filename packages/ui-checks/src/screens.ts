import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

import { basePath, type Checks, type Side } from './settings.ts';

/** One thing to open: a page in one state, or one story. */
export interface Screen {
  /** What change files name, such as `sign-in/wrong-code`. */
  id: string;
  /** The address, without a language: `/sign-in?state=wrong-code`. */
  path: string;
  /** Only when the page doesn't exist in every language. */
  languages?: string[];
  /** What the page answers, if not 200. */
  status?: number;
}

interface ListedPage {
  path: string;
  states?: (string | Record<string, string>)[];
  languages?: string[];
  status?: number;
}

const KEYS = ['path', 'states', 'languages', 'status'];

export function readScreens({ checks, build, visual }: Side): Screen[] {
  const screens =
    checks.screens === 'pages' ? readPages(join(visual, 'screens.yaml')) : readStories(build);
  if (!screens.length)
    throw new Error(
      `There is no screen to check in ${checks.screens === 'pages' ? visual : build}`,
    );
  return screens;
}

/** The pages in `screens.yaml`, one screen per state. */
export function readPages(file: string): Screen[] {
  const listed = (parse(readFileSync(file, 'utf8')) ?? {}) as Record<string, ListedPage>;
  return Object.entries(listed).flatMap(([name, page]) => {
    const { path, states = ['default'], languages, status } = page;
    const unknown = Object.keys(page).filter((key) => !KEYS.includes(key));
    if (unknown.length)
      throw new Error(`${file}: ${name} has the unknown setting ${unknown.join(', ')}`);
    if (!path?.startsWith('/')) throw new Error(`${file}: ${name} needs a path that starts with /`);
    // `account` in a change file covers `account/default`, so it would cover a page `account/security` too.
    if (name.includes('/')) throw new Error(`${file}: ${name} can't have a / in its name`);
    return states.map((entry) => {
      const [state, query] =
        typeof entry === 'string'
          ? [entry, entry === 'default' ? '' : `state=${entry}`]
          : Object.entries(entry)[0]!;
      return {
        id: `${name}/${state}`,
        path: query ? `${path}${path.includes('?') ? '&' : '?'}${query}` : path,
        ...(languages?.length && { languages }),
        ...(status && { status }),
      };
    });
  });
}

interface StoryEntry {
  type: string;
  id: string;
  /** The file the story shows, such as `./src/components/button/Button.astro`. */
  componentPath?: string;
}

/** The list Storybook writes into its build. */
export function readStoryIndex(build: string): StoryEntry[] {
  const file = join(build, 'index.json');
  if (!existsSync(file)) throw new Error(`${file} is missing: build Storybook first`);
  return Object.values(
    (JSON.parse(readFileSync(file, 'utf8')) as { entries: Record<string, StoryEntry> }).entries,
  );
}

function readStories(build: string): Screen[] {
  return readStoryIndex(build)
    .filter(({ type }) => type === 'story')
    .map(({ id }) => ({ id: id.replace('--', '/'), path: `/iframe.html?id=${id}&viewMode=story` }));
}

/** The address of a page in one language: `/sign-in` in German is `/de/sign-in`, below the base path of the site. */
export const pageAddress = ({ path }: Screen, language: string, checks: Checks): string =>
  `${basePath(checks)}/${language}${path}`;

/** The address of a story, with its text and theme, and without the accessibility add-on's own scan: only one can run. */
export const storyAddress = ({ path }: Screen, text: string, theme: string): string =>
  `${path}&globals=a11y.manual:!true;text:${text};theme:${theme}`;
