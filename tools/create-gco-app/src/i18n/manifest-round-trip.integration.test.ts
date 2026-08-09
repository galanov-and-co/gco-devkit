/**
 * The i18n manifest round-trip: `create` writes the block, `add` must not eat it.
 *
 * `writeManifest` re-emits a FIXED five-key object by destructuring
 * `manifest.spec`. A key it does not name is destroyed on the next `gco add`
 * silently — no error, no warning, and a diff nobody reads. That is exactly how
 * `name` was lost once, and `i18n` sits in the same position. This file is the
 * regression guard for the whole path: create → read → add → re-emit.
 *
 * The survival assertion is on the RAW JSON text, not a deep-equal of the parsed
 * value. A parsed comparison passes when the block is re-serialized with its
 * keys reordered or its array reflowed, which is still a spurious diff in every
 * scaffolded project's git history.
 */

import { mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { createProject } from '../create.js';
import { addComponent, addDatabase } from '../add.js';
import { readManifest } from '../manifest/read.js';
import type { I18nConfig } from '../manifest/read.js';
import { SPEC_FILENAME } from '../manifest/find.js';

// Isolation: createProject seeds the wiki when a checkout is reachable, and the
// GCO_WIKI_PATH fallback would point at the developer's REAL corpus.
const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
beforeAll(() => {
  delete process.env['GCO_WIKI_PATH'];
});
afterAll(() => {
  if (SAVED_GCO_WIKI_PATH === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
});

const targetDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    targetDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

function makeTargetDir(): string {
  const dir = path.join(
    tmpdir(),
    `cga-i18n-rt-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  targetDirs.push(dir);
  return dir;
}

/** The literal `"i18n": { … }` slice of the spec file, whitespace included. */
async function readI18nSlice(projectDir: string): Promise<string> {
  const raw = await readFile(path.join(projectDir, SPEC_FILENAME), 'utf-8');
  const match = /^ {2}"i18n": \{[\s\S]*?^ {2}\},$/m.exec(raw);
  if (!match) {
    throw new Error(`No "i18n" block found in ${SPEC_FILENAME}:\n${raw}`);
  }
  return match[0];
}

async function readSpecJson(projectDir: string): Promise<Record<string, unknown>> {
  const raw = await readFile(path.join(projectDir, SPEC_FILENAME), 'utf-8');
  return JSON.parse(raw) as Record<string, unknown>;
}

async function scaffold(targetDir: string, i18n?: I18nConfig): Promise<void> {
  await createProject({
    projectName: 'rt-project',
    org: 'test-org',
    domain: 'rt.example.com',
    targetDir,
    ...(i18n ? { i18n } : {}),
    components: {},
    databases: {},
    install: false,
    git: false,
    seedWiki: false,
  });
}

describe('create — emits the i18n block', () => {
  it('writes the default declaration — `en` plus the pseudo-locale — when none is requested', async () => {
    const targetDir = makeTargetDir();
    await scaffold(targetDir);

    const spec = await readSpecJson(targetDir);
    expect(spec['i18n']).toEqual({ defaultLocale: 'en', locales: ['en', 'en-XA'] });
  });

  it('writes the requested multi-locale declaration verbatim', async () => {
    const targetDir = makeTargetDir();
    await scaffold(targetDir, { defaultLocale: 'de', locales: ['de', 'en', 'pt-BR'] });

    const spec = await readSpecJson(targetDir);
    expect(spec['i18n']).toEqual({
      defaultLocale: 'de',
      locales: ['de', 'en', 'pt-BR'],
    });
  });

  /**
   * The opt-out, and the reason every "no-ops when no pseudo-locale is declared"
   * proof in this repo is still reachable: an explicit block is the CALLER's
   * declaration and passes through untouched. The default locale here is `en`,
   * so the emission's own bound would have accepted a pseudo-locale — the block
   * is left alone because it was supplied, not because it was ineligible.
   */
  it('leaves an explicit `en` declaration carrying NO pseudo-locale exactly as given', async () => {
    const targetDir = makeTargetDir();
    await scaffold(targetDir, { defaultLocale: 'en', locales: ['en', 'de'] });

    const spec = await readSpecJson(targetDir);
    expect(spec['i18n']).toEqual({ defaultLocale: 'en', locales: ['en', 'de'] });
  });

  it('places i18n between domain and components so `add` produces no reorder diff', async () => {
    const targetDir = makeTargetDir();
    await scaffold(targetDir);

    expect(Object.keys(await readSpecJson(targetDir))).toEqual([
      'name',
      'org',
      'domain',
      'i18n',
      'components',
      'databases',
    ]);
  });
});

describe('add — the i18n block survives byte-identical', () => {
  it('survives `add component` unchanged, byte for byte', async () => {
    const targetDir = makeTargetDir();
    await scaffold(targetDir, { defaultLocale: 'en', locales: ['en', 'de', 'pt-BR'] });

    const before = await readI18nSlice(targetDir);
    await addComponent('worker', 'api', { projectRoot: targetDir, skipInstall: true });
    const after = await readI18nSlice(targetDir);

    expect(after).toBe(before);
    // …and the block is the real one, not an empty match both sides share.
    expect(before).toContain('"pt-BR"');
  });

  it('survives `add database` unchanged, byte for byte', async () => {
    const targetDir = makeTargetDir();
    await scaffold(targetDir, { defaultLocale: 'de', locales: ['de', 'en'] });

    const before = await readI18nSlice(targetDir);
    await addDatabase('d1', 'main', { projectRoot: targetDir });
    const after = await readI18nSlice(targetDir);

    expect(after).toBe(before);
    expect(before).toContain('"defaultLocale": "de"');
  });

  it('keeps the key order stable across a rewrite', async () => {
    const targetDir = makeTargetDir();
    await scaffold(targetDir);
    await addComponent('worker', 'api', { projectRoot: targetDir, skipInstall: true });

    expect(Object.keys(await readSpecJson(targetDir))).toEqual([
      'name',
      'org',
      'domain',
      'i18n',
      'components',
      'databases',
    ]);
  });
});

describe('add — a pre-contract spec with no i18n key', () => {
  /**
   * Every project scaffolded before this contract has no `i18n` key. Reading one
   * must not throw and `add` must still work against it — the read defaults it,
   * and the rewrite materializes the default rather than leaving the gap.
   *
   * **What it materializes is `DEFAULT_I18N`, and it must NOT be the scaffold
   * default.** The two are now different lists, and this is the only place the
   * difference is load-bearing: `writeManifest` persists the back-fill into a
   * real project's manifest on its next `gco add`. Persisting `en-XA` there
   * would declare a locale the project has no catalog for, no generator script
   * for and no exclusions wired for — `catalog-parity` and `gco-doctor` would
   * both fail a project whose owner changed nothing. The back-fill is a repair,
   * not a scaffold.
   */
  it('reads, adds, and materializes the market-locale floor — never the pseudo-locale', async () => {
    const targetDir = makeTargetDir();
    await scaffold(targetDir);

    // Rewrite the spec into its pre-contract shape: no `i18n` key at all.
    const spec = await readSpecJson(targetDir);
    delete spec['i18n'];
    await writeFile(
      path.join(targetDir, SPEC_FILENAME),
      JSON.stringify(spec, null, 2) + '\n',
      'utf-8',
    );
    expect(await readSpecJson(targetDir)).not.toHaveProperty('i18n');

    // Reading it must not throw…
    const manifest = await readManifest(targetDir);
    expect(manifest.spec.i18n).toEqual({ defaultLocale: 'en', locales: ['en'] });

    // …and `add` must succeed against it.
    await addComponent('worker', 'api', { projectRoot: targetDir, skipInstall: true });

    const after = await readSpecJson(targetDir);
    expect(after['i18n']).toEqual({ defaultLocale: 'en', locales: ['en'] });
    expect(after['components']).toHaveLength(1);
    // Stated as its own assertion so a future `toEqual` edit cannot quietly take
    // the guarantee with it: the persisted block names no pseudo-locale, and it
    // is NOT what a fresh scaffold declares.
    expect(JSON.stringify(after['i18n'])).not.toContain('en-XA');
    expect(after['i18n']).not.toEqual((await readSpecJson(await freshScaffold()))['i18n']);
  });
});

/** A throwaway default scaffold, for comparing the back-fill against it. */
async function freshScaffold(): Promise<string> {
  const dir = makeTargetDir();
  await scaffold(dir);
  return dir;
}

// Guard the guard: `readI18nSlice` must actually be able to fail. A regex that
// silently matched nothing would make every byte-identity assertion above
// vacuous — both sides would be the same empty string.
describe('readI18nSlice — the assertion instrument', () => {
  it('throws when the spec carries no i18n block', async () => {
    const dir = makeTargetDir();
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, SPEC_FILENAME),
      JSON.stringify({ name: 'x', org: 'o', domain: 'd' }, null, 2) + '\n',
      'utf-8',
    );

    await expect(readI18nSlice(dir)).rejects.toThrow(/No "i18n" block found/);
  });
});
