/**
 * The packages `mode:ssr` declares, from the list the switch itself installs from. The acceptance runner cannot import
 * the switch's `dependency-install.ts`: it would transform it under the website template's tsconfig, which extends a
 * preset only a generated project resolves.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PACKAGE_ROOT } from './devkit-root.js';

const { ssr, both } = JSON.parse(
  readFileSync(path.join(PACKAGE_ROOT, 'templates/components/website/scripts/mode-packages.json'), 'utf-8'),
) as { ssr: string[]; both: string[] };

export const SSR_PACKAGES: readonly string[] = [...ssr, ...both];
