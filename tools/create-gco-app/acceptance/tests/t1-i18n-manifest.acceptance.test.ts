/**
 * T1 structural — every scaffold declares its locales, and `add` does not eat
 * the declaration.
 *
 * `.gco.spec.json`'s `i18n` block is the single source of truth for a project's
 * locales: Astro's locale list, Expo's `supportedLocales`, and the catalog
 * directories are all derived from it — the mobile ones from its USER-FACING
 * view, which drops the pseudo-locale (`portfolio/rules/i18n.md` §1). Two failure
 * modes make it worth a scenario-wide sweep:
 *
 *  1. **A shape that emits no block.** The block is written once, in
 *     `writeRootManifest`. A scenario whose scaffold path skips it ships a
 *     project every derived surface has nothing to reconcile against.
 *  2. **`add` destroying it.** `writeManifest` re-emits a FIXED key set by
 *     destructuring `manifest.spec`; a key it does not name is dropped silently
 *     on the next `gco add`. `name` was lost exactly this way once. So BOTH
 *     entry points are swept, not just `create` — a create-only assertion is
 *     blind to the drift that actually happened before.
 *
 * Render-only (no install). The byte-level survival proof lives in the
 * scaffolder's own `src/i18n/manifest-round-trip.integration.test.ts`; this file
 * is the breadth sweep across all 14 scenarios and both entry points.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaAdd,
  generateViaCreate,
  SCENARIOS,
  type GeneratedScaffold,
} from '../harness/index.js';
import { canonicalizeLocaleTag } from '../../src/i18n/locale-tag.js';
import { checkPseudoLocaleBounds } from '../../src/i18n/pseudo-locale.js';

interface SpecI18n {
  defaultLocale?: unknown;
  locales?: unknown;
}

async function readSpec(projectDir: string): Promise<Record<string, unknown>> {
  const raw = await readFile(path.join(projectDir, '.gco.spec.json'), 'utf-8');
  return JSON.parse(raw) as Record<string, unknown>;
}

/**
 * Assert one scaffold's `i18n` block is a usable declaration.
 * Returns the locale list so the caller can prove the assertions saw one.
 */
async function assertWellFormedI18n(scaffold: GeneratedScaffold): Promise<string[]> {
  const label = `${scaffold.scenario.slug} (${scaffold.mode})`;
  const spec = await readSpec(scaffold.projectDir);

  const i18n = spec['i18n'] as SpecI18n | undefined;
  expect(i18n, `${label}: .gco.spec.json carries no i18n block`).toBeDefined();

  const { defaultLocale, locales } = i18n!;

  expect(typeof defaultLocale, `${label}: i18n.defaultLocale must be a string`).toBe(
    'string',
  );
  expect(Array.isArray(locales), `${label}: i18n.locales must be an array`).toBe(true);

  const tags = locales as string[];
  expect(tags.length, `${label}: i18n.locales must not be empty`).toBeGreaterThan(0);

  // Well-formedness is the CLI's own definition (`src/i18n/locale-tag.ts`), not a
  // regex of this file's own — a second definition here is how the suite came to
  // accept tags `--locale` rejects, and vice versa.
  for (const tag of tags) {
    expect(typeof tag, `${label}: locale ${JSON.stringify(tag)} must be a string`).toBe(
      'string',
    );
    expect(
      canonicalizeLocaleTag(tag),
      `${label}: "${tag}" is not a well-formed, canonically-spelled BCP 47 tag`,
    ).toBe(tag);
  }

  // The binding invariant: an unnegotiated request resolves to defaultLocale, so
  // a default outside `locales` routes those requests at a locale with no catalog.
  expect(
    tags,
    `${label}: defaultLocale "${String(defaultLocale)}" is not among locales ` +
      `[${tags.join(', ')}]`,
  ).toContain(defaultLocale);

  expect(new Set(tags).size, `${label}: i18n.locales carries a duplicate`).toBe(
    tags.length,
  );

  // `portfolio/rules/i18n.md` §1 PERMITS a pseudo-locale here and bounds it. This
  // used to be a flat `tag.toLowerCase().endsWith('-xa')` ban, which was both
  // too strict — it blocked the declaration the rule now allows — and too loose:
  // it saw `en-XA` and missed `ar-XB`, `fr-QM`, `pt-AA` and `es-ZZ`, which are
  // pseudo-locales by the same private-use region range. The bounds are the
  // scaffolder's own definition (`src/i18n/pseudo-locale.ts`), not a second one
  // written here — a second definition is how this suite came to accept tags
  // `--locale` rejects, and vice versa.
  expect(
    checkPseudoLocaleBounds({ defaultLocale: defaultLocale as string, locales: tags }).map(
      (v) => v.message,
    ),
    `${label}: the i18n block violates portfolio/rules/i18n.md §1's pseudo-locale bounds`,
  ).toEqual([]);

  return tags;
}

describe('T1 — every scaffold declares a well-formed i18n block (all scenarios) [T1]', () => {
  const created = new Map<string, GeneratedScaffold>();
  const added = new Map<string, GeneratedScaffold>();

  beforeAll(async () => {
    for (const scenario of SCENARIOS) {
      created.set(
        scenario.slug,
        await generateViaCreate(scenario, { generateLockfile: false }),
      );
      added.set(
        scenario.slug,
        await generateViaAdd(scenario, { generateLockfile: false }),
      );
    }
  }, 900_000);

  afterAll(async () => {
    for (const scaffold of [...created.values(), ...added.values()]) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  for (const scenario of SCENARIOS) {
    it(`${scenario.slug}: create-built spec declares its locales`, async () => {
      const scaffold = created.get(scenario.slug)!;
      expect(scaffold.mode).toBe('create');
      const tags = await assertWellFormedI18n(scaffold);
      // No-op guard: the assertions above are all satisfied by an empty list,
      // and an empty list is what a silently-dropped block would parse to if the
      // shape check ever loosened.
      expect(tags.length).toBeGreaterThan(0);
    });

    // The add path is where the block is REWRITTEN — `create` emits it once,
    // every `add*` re-emits the whole spec from a fixed destructure.
    it(`${scenario.slug}: add-built spec still declares its locales`, async () => {
      const scaffold = added.get(scenario.slug)!;
      expect(scaffold.mode).toBe('add');
      const tags = await assertWellFormedI18n(scaffold);
      expect(tags.length).toBeGreaterThan(0);
    });
  }

  it('create and add produce the identical i18n block for every scenario', async () => {
    for (const scenario of SCENARIOS) {
      const fromCreate = (await readSpec(created.get(scenario.slug)!.projectDir))['i18n'];
      const fromAdd = (await readSpec(added.get(scenario.slug)!.projectDir))['i18n'];
      expect(fromAdd, `${scenario.slug}: add drifted from create`).toEqual(fromCreate);
    }
    // Denominator: the loop above is vacuous on an empty matrix.
    expect(SCENARIOS.length).toBeGreaterThan(0);
  });
});
