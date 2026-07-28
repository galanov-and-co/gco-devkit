/**
 * The two absolute paths the harness anchors every on-disk read to.
 *
 * WHY THIS IS ITS OWN MODULE. `DEVKIT_ROOT` used to live in `harness/generate.ts`,
 * which pulls in the scaffolder (`createProject`, `addComponent`, `useLocalDeps`)
 * and `harness/exec.ts` — and `exec.ts` installs SIGINT/SIGTERM handlers and a
 * `process.on('exit')` reaper AT IMPORT TIME. The devkit-only tests that read
 * `.github/**` straight off disk run under the DEFAULT `pnpm test` config, where
 * none of that belongs: they generate no scaffold, spawn no child, and the run
 * declares no `GCO_ACCEPTANCE_CAPS`.
 *
 * So this module has exactly two imports, both from node, and nothing may be
 * added to it that does not. `generate.ts` re-exports `DEVKIT_ROOT` from here so
 * the harness barrel and its existing consumers are unchanged.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Absolute path of `tools/create-gco-app`. */
export const PACKAGE_ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');

/** Absolute path of the devkit repo root (`gco-devkit`). */
export const DEVKIT_ROOT = path.resolve(PACKAGE_ROOT, '../..');
