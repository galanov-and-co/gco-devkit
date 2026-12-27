import { globSync } from 'node:fs';
import { normalize } from 'node:path';

import { readScreens, readStoryIndex, type Screen } from './screens.ts';
import type { Side } from './settings.ts';

/** What the checks would never open: a page that `screens.yaml` doesn't list, or a component without a story. */
export function findUnchecked(side: Side): string[] {
  return side.checks.screens === 'pages'
    ? unlistedPages(readScreens(side))
    : componentsWithoutStory(side.build);
}

/** Compares Astro's page files with the listed addresses. `[locale]` is the part of the address the checks add. */
function unlistedPages(screens: Screen[]): string[] {
  const files = globSync('**/*.{astro,md,mdx,html}', { cwd: 'src/pages' }).filter(
    // 500.astro stands for a failing server and has no address with a language, so the checks can't open it.
    (file) => !/(^|\/)_|^500\.\w+$/.test(file),
  );
  if (!files.length) throw new Error('There is no page in src/pages');
  const routes = files.map((file) => {
    const route = `/${file}`
      .replace(/\.\w+$/, '')
      .replace(/\/index$/, '')
      .replace(/^\/\[(?:locale|lang)\]/, '');
    return { file, route, pattern: new RegExp(`^${routePattern(route)}$`), order: order(route) };
  });
  const listed = new Set<string>();
  for (const { path, status } of screens) {
    const address = path.split('?')[0]!.replace(/\/$/, '');
    const own = routes.filter(({ route }) => route === `/${status}`);
    const answering = own.length ? own : routes.filter(({ pattern }) => pattern.test(address));
    // As in Astro, the most specific page answers. Two are the same with and without `[locale]`.
    const first = answering.map((route) => route.order).sort()[0];
    for (const { file } of answering.filter((route) => route.order === first)) listed.add(file);
  }
  return files
    .filter((file) => !listed.has(file))
    .sort()
    .map((file) => `src/pages/${file} is not in visual/screens.yaml`);
}

const routePattern = (route: string) =>
  route
    .split(/(\/\[\.{3}[^\]]+\]|\[[^\]]+\])/)
    .map((part) => {
      if (part.startsWith('/[...')) return '(?:/.*)?';
      if (part.startsWith('[...')) return '.*';
      return part.startsWith('[') ? '[^/]+' : RegExp.escape(part);
    })
    .join('');

/** One digit per part of the address, the most specific first when sorted: a fixed text, `a-[b]`, `[b]`, `[...b]`. */
const order = (route: string) =>
  route
    .split('/')
    .map((part) => {
      if (!part.includes('[')) return 0;
      if (part.includes('[...')) return 3;
      return /^\[[^\]]+\]$/.test(part) ? 2 : 1;
    })
    .join('');

function componentsWithoutStory(build: string): string[] {
  const files = globSync('src/components/**/*.{astro,svelte}');
  if (!files.length) throw new Error('There is no component in src/components');
  const shown = new Set(
    readStoryIndex(build).map(({ componentPath }) => componentPath && normalize(componentPath)),
  );
  return files.filter((file) => !shown.has(file)).map((file) => `${file} has no story`);
}
