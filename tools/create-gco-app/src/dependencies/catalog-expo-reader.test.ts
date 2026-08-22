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
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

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

  it('agrees with the parser after the file has been through a YAML serialiser', async () => {
    // THE REGRESSION THIS EXISTS FOR, AND THE REASON THE TEST ABOVE WAS NOT ENOUGH.
    // The template source quotes its keys with apostrophes, so the reader's first
    // shape — which excluded `'` from the key body but not `"` — agreed with the
    // parser on every line of it and shipped. Round-tripping the same document
    // through `yaml` re-emits the keys DOUBLE-quoted and the values bare, and on
    // that byte-for-byte-equivalent file the reader captured `"@sentry/react-native"`
    // WITH its quotes: two findings naming packages that were declared correctly.
    // The acceptance suite hit it because `useLocalDeps` re-serialises the scaffold's
    // workspace; a team using any YAML-aware formatter would have hit it in a real
    // project. Reading one spelling of a document is not reading YAML, so the
    // differential now runs over a second spelling of the SAME document.
    const source = await readFile(WORKSPACE_SOURCE, 'utf-8');
    const parsed = parseYaml(source) as { catalogs?: { expo?: Record<string, string> } };
    const reserialised = path.join(await mkdtemp(path.join(tmpdir(), 'cga-catalog-')), 'w.yaml');
    await writeFile(reserialised, stringifyYaml(parsed), 'utf-8');

    // Non-vacuity: assert the round trip actually CHANGED the quoting, or this
    // test is the previous one run twice.
    const text = await readFile(reserialised, 'utf-8');
    expect(text).toContain('"@sentry/react-native"');
    expect(source).toContain("'@sentry/react-native'");

    expect(read({ workspaceFile: reserialised })).toEqual(parsed.catalogs?.expo);
  });

  it('fails CLOSED on a row whose quoting does not resolve', async () => {
    // A bare `[^\s#]+` value branch is a silent catch-all for every quoted shape
    // that failed to close: `'~7.11.0` matches it verbatim, stray quote included,
    // and the gate then grades a spec no catalog ever held. Each of these is a
    // could-not-run, never a guess — the same fail-closed reading the root
    // maturity-gate guard's `stripInlineComment` takes.
    const source = (await readFile(WORKSPACE_SOURCE, 'utf-8')).split('\n');
    const at = source.findIndex(
      (line) => line.startsWith('    ') && line.includes("'@sentry/react-native'"),
    );
    expect(at, 'the probe target must exist, or every case below is vacuous').toBeGreaterThan(-1);
    const dir = await mkdtemp(path.join(tmpdir(), 'cga-catalog-bad-'));

    const malformed = [
      ['unterminated single-quoted value', "    '@sentry/react-native': '~7.11.0"],
      ['unterminated double-quoted value', '    "@sentry/react-native": "~7.11.0'],
      ['unterminated double-quoted key', '    "@sentry/react-native: "~7.11.0"'],
      ['stray trailing quote on a bare value', "    '@sentry/react-native': ~7.11.0'"],
      ['mismatched quote styles', '    "@sentry/react-native\': "~7.11.0"'],
    ] as const;

    for (const [label, line] of malformed) {
      const copy = [...source];
      copy[at] = line;
      const file = path.join(dir, `${label.replace(/\W+/g, '-')}.yaml`);
      await writeFile(file, copy.join('\n'), 'utf-8');
      expect(() => read({ workspaceFile: file }), label).toThrow(GateDidNotRun);
    }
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
