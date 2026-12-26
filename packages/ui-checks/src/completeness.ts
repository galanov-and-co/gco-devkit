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
  const files = globSync('**/*.astro', { cwd: 'src/pages' }).filter(
    (file) => !/(^|\/)_/.test(file),
  );
  if (!files.length) throw new Error('There is no page in src/pages');
  const paths = screens.map(({ path }) => path.split('?')[0]!.replace(/(?<=.)\/$/, ''));
  return files
    .filter((file) => {
      const route =
        `/${file}`
          .replace(/\.astro$/, '')
          .replace(/\/index$/, '')
          .replace(/^\/\[(?:locale|lang)\]/, '') || '/';
      const pattern = new RegExp(
        `^${route
          .split(/(\[[^\]]+\])/)
          .map(routePart)
          .join('')}$`,
      );
      return (
        !paths.some((path) => pattern.test(path)) &&
        !screens.some(({ status }) => route === `/${status}`)
      );
    })
    .map((file) => `src/pages/${file} is not in visual/screens.yaml`);
}

function routePart(part: string): string {
  if (part.startsWith('[...')) return '.*';
  return part.startsWith('[') ? '[^/]+' : RegExp.escape(part);
}

function componentsWithoutStory(build: string): string[] {
  const files = globSync('src/components/**/*.{astro,svelte}');
  if (!files.length) throw new Error('There is no component in src/components');
  const shown = new Set(
    readStoryIndex(build).map(({ componentPath }) => componentPath && normalize(componentPath)),
  );
  return files.filter((file) => !shown.has(file)).map((file) => `${file} has no story`);
}
