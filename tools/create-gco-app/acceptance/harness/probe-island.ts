/**
 * The probe-island fixture: a Svelte island (`src/modules/counter/`, with its barrel, prop types and unit test) and
 * one default-language page that hydrates it. The frontend template ships no island, so every run frontend row whose
 * subject is an island installs this into its `withMutatedCopy` copy, for its positive and its negative alike,
 * and never into a shared scaffold.
 */
import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';

import { PACKAGE_ROOT } from './devkit-root.js';
import { frontendDir } from './run.js';

export const PROBE_ISLAND_FIXTURE = path.join(PACKAGE_ROOT, 'acceptance', 'fixtures', 'probe-island');

/** Where the island's module lands in the frontend. */
export const PROBE_ISLAND_MODULE = path.join('src', 'modules', 'counter');

/** The probe page's route: its file name and the last segment of its URL. */
export const PROBE_ISLAND_ROUTE = 'island-probe';

/** The island's unit test, as the vitest reporter names it (a path suffix). */
export const PROBE_ISLAND_TEST_SUFFIX = 'src/modules/counter/components/Counter.unit.test.ts';

/** The probe page's URL path, as the page-weight report keys pages: `/<frontend>/<defaultLocale>/island-probe`. */
export function probeIslandPagePath(frontendName: string, defaultLocale: string): string {
  return `/${frontendName}/${defaultLocale}/${PROBE_ISLAND_ROUTE}`;
}

/** Copies the module and the page (with its `_<page>.meta.ts`) into frontend `name` of `projectDir`. */
export async function installProbeIsland(
  projectDir: string,
  name: string,
  defaultLocale: string,
): Promise<void> {
  const root = path.join(projectDir, frontendDir(name));
  await cp(path.join(PROBE_ISLAND_FIXTURE, 'module'), path.join(root, PROBE_ISLAND_MODULE), {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
  const pages = path.join(root, 'src', 'pages', defaultLocale);
  await mkdir(pages, { recursive: true });
  for (const file of [`${PROBE_ISLAND_ROUTE}.astro`, `_${PROBE_ISLAND_ROUTE}.meta.ts`]) {
    await cp(path.join(PROBE_ISLAND_FIXTURE, 'pages', file), path.join(pages, file), {
      errorOnExist: true,
      force: false,
    });
  }
}
