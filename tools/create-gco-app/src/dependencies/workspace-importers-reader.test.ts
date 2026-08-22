/**
 * The differential half of the emitted gate's OTHER hand-rolled YAML reader.
 *
 * `readWorkspaceImporters` in `templates/components/mobile/tools/expo-catalog.mjs`
 * reads the top-level `packages:` sequence out of `pnpm-workspace.yaml` without a
 * YAML parser, for the same reason `readCatalogExpo` does: the gate owes a
 * three-way exit contract (`security-scanning.md` §1 — 0 pass, 1 fail, **2 could
 * not run**) and cannot depend on a parser being installed to say "could not
 * run". Its twin's differential lives in `catalog-expo-reader.test.ts`; this is
 * the same trade for the same reason, in the same place.
 *
 * WHY THIS ONE NEEDS IT MORE THAN THE TWIN. What it returns ARMS OR DISARMS A
 * SECURITY SUPPRESSION: a singleton exclusion carrying
 * `requiresWorkspaceImporterUnder` applies only where the workspace declares that
 * importer, so a reader that under-reports importers silently disarms an
 * exclusion, and one that over-reports silently keeps a suppression alive in a
 * workspace shape that never earned it. Until now the function was only ever
 * CALLED, never graded — and none of its four could-not-run paths was exercised
 * anywhere.
 *
 * The subject is devkit's own root `pnpm-workspace.yaml` rather than the template
 * catalog source, which carries no `packages:` block at all. It is a genuinely
 * awkward document for a line reader: the entries are DOUBLE-quoted, and the
 * sequence is terminated by a following mapping key (`allowBuilds:`) rather than
 * by the end of the file.
 */
import path from 'node:path';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

import {
  readWorkspaceImporters,
  GateDidNotRun,
} from '../../templates/components/mobile/tools/expo-catalog.mjs';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
);
const WORKSPACE = path.join(REPO_ROOT, 'pnpm-workspace.yaml');

const read = readWorkspaceImporters as (options: { workspaceFile: string }) => string[];

async function tmpFile(name: string, body: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'cga-importers-'));
  const file = path.join(dir, name);
  await writeFile(file, body, 'utf-8');
  return file;
}

describe('the emitted gate reads packages: the same way a real YAML parser does', () => {
  it('agrees item for item over a real workspace whose sequence is followed by another key', async () => {
    const source = await readFile(WORKSPACE, 'utf-8');
    const parsed = parseYaml(source) as { packages?: string[] };

    // Non-vacuity: two empty arrays would satisfy the equality below.
    //
    // This does NOT establish that the reader stops at the next mapping key, and
    // an earlier version of this comment claimed it did. `allowBuilds:` and
    // everything after it in THIS document is mapping keys, which a run-to-EOF
    // reader simply skips — so `break` and `continue` are indistinguishable here.
    // The row below carries that property; this one must not be read as covering
    // it.
    expect(parsed.packages?.length ?? 0).toBeGreaterThan(0);

    expect(read({ workspaceFile: WORKSPACE })).toEqual(parsed.packages);
  });

  it('agrees with the parser after the file has been through a YAML serialiser', async () => {
    // The twin's shipped regression was exactly this: a reader that agreed with
    // the parser on one spelling of a document and mis-read a byte-equivalent
    // re-serialisation of it. `create-gco-app add` writes this very sequence back
    // through the `yaml` package, so the second spelling is not hypothetical.
    const source = await readFile(WORKSPACE, 'utf-8');
    const parsed = parseYaml(source) as { packages?: string[] };
    const reserialised = await tmpFile('w.yaml', stringifyYaml(parsed));

    // Non-vacuity: assert the round trip actually CHANGED the quoting, or this is
    // the previous test run twice.
    const text = await readFile(reserialised, 'utf-8');
    expect(source).toContain('"configs/*"');
    expect(text).not.toContain('"configs/*"');

    expect(read({ workspaceFile: reserialised })).toEqual(parsed.packages);
  });

  it('agrees on all three quoting spellings at once, with comments and blank lines', async () => {
    const body = [
      'packages:',
      '  # a comment inside the sequence',
      "  - 'frontend/*'",
      '',
      '  - "edge/workers/*"',
      '  - mobile/app',
      '  - packages/openapi # trailing comment',
      '',
      'allowBuilds:',
      '  esbuild: true',
      '',
    ].join('\n');
    const file = await tmpFile('mixed.yaml', body);
    const parsed = parseYaml(body) as { packages?: string[] };

    expect(parsed.packages).toHaveLength(4);
    expect(read({ workspaceFile: file })).toEqual(parsed.packages);
  });

  it('fails CLOSED on every shape it cannot resolve', async () => {
    // All four could-not-run paths, none of which had any cover. Each is the
    // difference between "this workspace declares no such importer" — which
    // legitimately makes an exclusion inert — and "the importers were not read",
    // which must never be allowed to look like the former.
    const cases: [string, string][] = [
      [
        'no packages: key at all',
        'catalogs:\n  expo:\n    expo: 57.0.12\n',
      ],
      ['an empty packages: block', 'packages:\n\nallowBuilds:\n  esbuild: true\n'],
      ['an unterminated single-quoted item', "packages:\n  - 'frontend/*\n"],
      ['an unterminated double-quoted item', 'packages:\n  - "frontend/*\n'],
      ['an item that is not a sequence entry', 'packages:\n  frontend/*\n'],
    ];

    for (const [label, body] of cases) {
      const file = await tmpFile('bad.yaml', body);
      expect(() => read({ workspaceFile: file }), label).toThrow(GateDidNotRun);
    }
  });

  it('fails CLOSED on a workspace file that is not there', () => {
    // A reader returning `[]` here would make every preconditioned exclusion
    // inert — the gate would report "not exercised in this workspace" for a
    // suppression it simply failed to evaluate.
    expect(() =>
      read({ workspaceFile: path.join(REPO_ROOT, 'no-such-workspace.yaml') }),
    ).toThrow(GateDidNotRun);
  });

  it('stops at the next mapping key, on a document with sequence items after it', async () => {
    // THE PROPERTY THE OTHER ROWS CANNOT SEE, and the one the emitted reader
    // actually meets. Devkit's own workspace has sequence items under `packages:`
    // and nowhere else, so a reader that never terminated the block — `continue`
    // where it says `break` — agreed with the parser on every row above. A
    // SCAFFOLDED project's workspace does not look like that: it carries
    // `minimumReleaseAgeExclude:` with its own `- ` items further down.
    //
    // The failure this pins is the over-report named in this file's docblock. An
    // exclusion preconditioned on `frontend/` would be armed by an importer list
    // that had swallowed `@galanov-and-co/*` — a suppression kept alive in a
    // workspace shape that never earned it, decided by a package glob that is not
    // an importer at all.
    const body = [
      'packages:',
      "  - 'frontend/*'",
      "  - 'mobile/app'",
      '',
      'minimumReleaseAge: 10080',
      '',
      'minimumReleaseAgeExclude:',
      "  - '@galanov-and-co/*'",
      '',
    ].join('\n');
    const file = await tmpFile('scaffolded-shape.yaml', body);
    const parsed = parseYaml(body) as { packages?: string[] };

    // Non-vacuity: there must be sequence items AFTER the block, or this is the
    // first row again under a different name.
    expect(body.slice(body.indexOf('minimumReleaseAgeExclude:'))).toContain('  - ');

    expect(read({ workspaceFile: file })).toEqual(parsed.packages);
    expect(read({ workspaceFile: file })).not.toContain('@galanov-and-co/*');
  });
});
