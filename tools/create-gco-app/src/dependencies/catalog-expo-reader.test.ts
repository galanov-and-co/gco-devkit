/**
 * The differential half of the emitted catalog gate's YAML reader.
 *
 * `templates/components/mobile/tools/expo-catalog.mjs` reads the `catalogs.expo`
 * block out of `pnpm-workspace.yaml` WITHOUT a YAML parser. That is deliberate:
 * the gate owns a three-way exit contract (`security-scanning.md` §1 — 0 pass,
 * 1 fail, **2 could not run**) and has to be able to say "could not run" in a
 * tree whose install is broken, which a gate that cannot start until its own
 * parser is installed cannot do.
 *
 * A hand-rolled reader is exactly the thing that must be held against a real
 * parser, or a shape it silently mis-reads becomes a smaller scope instead of a
 * failure. THAT DIFFERENTIAL CANNOT LIVE IN THE SCAFFOLDED APP: the mobile
 * template declares no YAML parser, and adding one as a devDependency to every
 * generated project for a single assertion is the wrong trade. It lives here
 * instead, where `yaml` is already in the graph, and it runs against the same
 * reader over the very catalog source the scaffolder renders from — so a reader
 * change that mis-parses the template's own block fails on every devkit PR
 * rather than in somebody's generated app.
 *
 * The scaffolded app keeps the weaker shape assertion, and its comment says so.
 */
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

// The engine is plain Node ESM emitted into generated projects, typed by the
// hand-written `.d.mts` beside it rather than by devkit's own build.
import {
  readCatalogExpo,
  GateDidNotRun,
} from '../../templates/components/mobile/tools/expo-catalog.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORKSPACE_SOURCE = path.join(
  PACKAGE_ROOT,
  'dependencies',
  'pnpm',
  'pnpm-workspace.yaml',
);

const read = readCatalogExpo as (options: {
  workspaceFile: string;
}) => Record<string, string>;

describe('the emitted gate reads catalogs.expo the same way a real YAML parser does', () => {
  it('agrees key for key and value for value over the template catalog source', async () => {
    const parsed = parseYaml(await readFile(WORKSPACE_SOURCE, 'utf-8')) as {
      catalogs?: { expo?: Record<string, string> };
    };
    const byHand = read({ workspaceFile: WORKSPACE_SOURCE });

    // Non-vacuity first: two `undefined`s, or two empty objects, would satisfy
    // the equality below while proving that neither reader read anything.
    expect(Object.keys(parsed.catalogs?.expo ?? {}).length).toBeGreaterThan(20);
    expect(byHand).toEqual(parsed.catalogs?.expo);
  });

  it('fails CLOSED on a workspace file that is not there', () => {
    // The distinction the whole three-way exit contract rests on. A reader that
    // returned `{}` for a missing file would make every assertion downstream
    // vacuously true, which is the exact shape of a gate that cannot fail.
    expect(() => read({ workspaceFile: path.join(PACKAGE_ROOT, 'no-such-file.yaml') })).toThrow(
      GateDidNotRun,
    );
  });
});
