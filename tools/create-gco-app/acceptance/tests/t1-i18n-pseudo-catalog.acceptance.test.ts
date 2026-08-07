/**
 * T1 structural — a scaffold whose manifest declares the pseudo-locale emits a
 * TRANSFORMED frontend catalog, and a mobile component in the SAME scaffold
 * still receives an untransformed English copy.
 *
 * The two halves look contradictory and are the point. This change scopes the
 * TRANSFORM, not the EMISSION:
 *
 *  - **Frontend** — `messages/en-XA.json` is the default catalog put through the
 *    generator. Asserted on VALUES, never on the file existing: an English copy
 *    passes `catalog-parity` (key sets only) and every existence check, and is
 *    exactly what a fan-out that forgot to transform would leave behind.
 *  - **Mobile** — `messages/en-XA.json` is byte-identical to `messages/en.json`,
 *    and it is emitted deliberately. `instance.ts` imports one catalog per
 *    DECLARED locale, statically. Stop emitting the file here and any mobile
 *    scaffold created before the step that removes those imports references a
 *    file that does not exist and stops compiling. This file asserts the
 *    intermediate state is a WORKING one, by resolving every import the
 *    generated `instance.ts` makes.
 *
 * Unqualified, "a declaring scaffold emits a transformed catalog" contradicts
 * that on a full-stack scaffold — hence both assertions here, over ONE scaffold
 * carrying both component types, rather than two files that could each be true
 * of a different project shape.
 *
 * Render-only (no install). The pseudo-locale is SEEDED through `createProject`'s
 * explicit `i18n` option; no scaffold declares one by default yet.
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaAdd,
  generateViaCreate,
  getScenario,
  type GeneratedScaffold,
} from '../harness/index.js';
import { PSEUDO_PADDING_RATIO, pseudoLocalizeCatalogJson } from '../../src/i18n/pseudo-transform.js';

/** The one scenario carrying frontends AND mobiles, which is what 2.4 divides. */
const SCENARIO = getScenario('full-multi-stack');

/** The seeded declaration: `en` first, the pseudo-locale appended after it. */
const SEEDED_I18N: { defaultLocale: string; locales: string[] } = {
  defaultLocale: 'en',
  locales: ['en', 'en-XA'],
};

const PSEUDO = 'en-XA';
const DEFAULT_LOCALE = 'en';

/** Code points — the counting basis the transform and its tests both use. */
function len(value: string): number {
  return [...value].length;
}

/** Both types this file is about live at `<type>/<name>/` in a scaffold. */
function componentsOf(type: 'frontend' | 'mobile'): { name: string; dir: string }[] {
  return SCENARIO.components
    .filter((c) => c.type === type)
    .map((c) => ({ name: c.name, dir: path.join(type, c.name) }));
}

async function read(scaffold: GeneratedScaffold, ...parts: string[]): Promise<string> {
  return readFile(path.join(scaffold.projectDir, ...parts), 'utf-8');
}

function messages(raw: string): Record<string, string> {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(parsed).filter(
      (entry): entry is [string, string] =>
        !entry[0].startsWith('$') && typeof entry[1] === 'string',
    ),
  );
}

describe('T1 — a declared pseudo-locale transforms the FRONTEND catalog only [T1]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();
  let unseeded: GeneratedScaffold;

  beforeAll(async () => {
    scaffolds.set(
      'create',
      await generateViaCreate(SCENARIO, { generateLockfile: false, i18n: SEEDED_I18N }),
    );
    scaffolds.set(
      'add',
      await generateViaAdd(SCENARIO, { generateLockfile: false, i18n: SEEDED_I18N }),
    );
    unseeded = await generateViaCreate(getScenario('frontend-only'), { generateLockfile: false });
  }, 900_000);

  afterAll(async () => {
    for (const scaffold of [...scaffolds.values(), unseeded]) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  it('the scenario carries both component types, or neither half proves anything', () => {
    expect(componentsOf('frontend').length).toBeGreaterThan(0);
    expect(componentsOf('mobile').length).toBeGreaterThan(0);
  });

  for (const mode of ['create', 'add'] as const) {
    it(`${mode}: every FRONTEND emits a transformed pseudo catalog`, async () => {
      const scaffold = scaffolds.get(mode)!;
      const asserted: string[] = [];

      for (const frontend of componentsOf('frontend')) {
        const label = `${mode} ${frontend.dir}`;
        const sourceRaw = await read(scaffold, frontend.dir, 'messages', `${DEFAULT_LOCALE}.json`);
        const pseudoRaw = await read(scaffold, frontend.dir, 'messages', `${PSEUDO}.json`);

        // Key parity, in order — `catalog-parity` in the generated project checks
        // the set; the ORDER is what keeps the emitted file diffable against the
        // default catalog line for line.
        const source = messages(sourceRaw);
        const pseudo = messages(pseudoRaw);
        expect(Object.keys(pseudo), `${label}: key set`).toEqual(Object.keys(source));

        // Denominator: an empty catalog satisfies every per-value assertion below.
        expect(Object.keys(source).length, `${label}: the default catalog is empty`).toBeGreaterThan(
          0,
        );

        for (const [key, value] of Object.entries(pseudo)) {
          const original = source[key]!;
          expect(value, `${label}: ${key} is an untransformed English copy`).not.toBe(original);
          expect(value.startsWith('['), `${label}: ${key} lost its opening delimiter`).toBe(true);
          expect(value.endsWith(']'), `${label}: ${key} lost its closing delimiter`).toBe(true);
          // Measured with the delimiters STRIPPED, so the two brackets cannot
          // pay for the padding on a short value — `Count` is 5 code points and
          // the brackets alone clear the 6.75 requirement.
          expect(len(value.slice(1, -1)), `${label}: ${key} padding`).toBeGreaterThanOrEqual(
            len(original) * (1 + PSEUDO_PADDING_RATIO),
          );
        }

        // `$schema` survives verbatim — a transformed URL is not a schema.
        const sourceMeta = JSON.parse(sourceRaw) as Record<string, unknown>;
        const pseudoMeta = JSON.parse(pseudoRaw) as Record<string, unknown>;
        expect(Object.keys(sourceMeta), `${label}: no $schema to preserve`).toContain('$schema');
        expect(pseudoMeta['$schema'], `${label}: $schema`).toBe(sourceMeta['$schema']);

        // The emitted file is the transform's output and NOTHING ELSE — no
        // post-processing, no re-serialization, no `.eta` residue between the
        // transform and the disk.
        //
        // Read what this does and does not prove. `pseudoLocalizeCatalogJson`
        // here is the SCAFFOLDER's copy — the same function that produced these
        // bytes — so this is a statement about the fan-out, not about the
        // project's `pnpm i18n:pseudo`. Agreement between the two PRODUCERS is
        // carried entirely by the byte-parity gate over the two copies of
        // `pseudo-transform.ts` (`parity/pseudo-transform.unit.test.ts`). This
        // assertion is what makes that gate sufficient: with the copies
        // byte-identical AND the emitted file being exactly the transform's
        // output, the project's regeneration cannot produce different bytes.
        expect(pseudoRaw, `${label}: emitted bytes are not the transform's output`).toBe(
          pseudoLocalizeCatalogJson(sourceRaw),
        );

        asserted.push(frontend.dir);
      }

      expect(asserted).toHaveLength(componentsOf('frontend').length);
    });

    it(`${mode}: every MOBILE receives an untransformed copy, and still compiles`, async () => {
      const scaffold = scaffolds.get(mode)!;
      const asserted: string[] = [];

      for (const mobile of componentsOf('mobile')) {
        const label = `${mode} ${mobile.dir}`;

        // Byte-identical, not merely key-equal: this is the intermediate state
        // the frontend assertion above must NOT be silently generalized onto.
        expect(
          await read(scaffold, mobile.dir, 'messages', `${PSEUDO}.json`),
          `${label}: the mobile pseudo catalog was transformed — this change scopes the transform to frontends`,
        ).toBe(await read(scaffold, mobile.dir, 'messages', `${DEFAULT_LOCALE}.json`));

        // The compile proof, stated as the failure mode itself: `instance.ts`
        // imports one catalog per DECLARED locale, statically. Every one of
        // those specifiers must resolve to a file that was actually emitted.
        const instancePath = path.join(mobile.dir, 'src', 'utils', 'i18n', 'instance.ts');
        const instance = await read(scaffold, instancePath);
        const specifiers = [...instance.matchAll(/^import .* from '(\.\.[^']*\.json)';$/gm)].map(
          (match) => match[1]!,
        );

        // Denominator: zero imports would satisfy the loop vacuously, and zero
        // imports is also a real defect (no catalog reaches the runtime).
        expect(specifiers.length, `${label}: instance.ts imports no catalog`).toBe(
          SEEDED_I18N.locales.length,
        );
        expect(
          specifiers.some((s) => s.endsWith(`${PSEUDO}.json`)),
          `${label}: instance.ts imports no pseudo catalog — the emission must not be removed before the imports are`,
        ).toBe(true);

        const importerDir = path.dirname(path.join(scaffold.projectDir, instancePath));
        for (const specifier of specifiers) {
          expect(
            existsSync(path.resolve(importerDir, specifier)),
            `${label}: instance.ts imports ${specifier}, which was never emitted — the app does not compile`,
          ).toBe(true);
        }

        asserted.push(mobile.dir);
      }

      expect(asserted).toHaveLength(componentsOf('mobile').length);
    });
  }

  it('a scaffold declaring no pseudo-locale emits no pseudo catalog at all', () => {
    // The control for every assertion above: they are all about a SEEDED
    // manifest, and none of them would notice a fan-out that emitted `en-XA`
    // unconditionally.
    const frontendDir = path.join(unseeded.projectDir, 'frontend', 'main', 'messages');
    expect(existsSync(path.join(frontendDir, `${DEFAULT_LOCALE}.json`))).toBe(true);
    expect(existsSync(path.join(frontendDir, `${PSEUDO}.json`))).toBe(false);
  });
});
