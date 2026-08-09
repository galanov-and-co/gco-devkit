/**
 * T1 structural — a scaffold whose manifest declares the pseudo-locale emits a
 * TRANSFORMED frontend catalog, and NO catalog at all for a mobile component in
 * the SAME scaffold.
 *
 * The fan-out is COMPONENT-AWARE, and the two halves are the point:
 *
 *  - **Frontend** — `messages/en-XA.json` is the default catalog put through the
 *    generator. Asserted on VALUES, never on the file existing: an English copy
 *    passes `catalog-parity` (key sets only) and every existence check, and is
 *    exactly what a fan-out that forgot to transform would leave behind.
 *  - **Mobile** — no `messages/en-XA.json` is emitted, and no `instance.ts`
 *    import names one. Those two move TOGETHER: `instance.ts` imports every
 *    catalog statically, so removing the file while an import still names it
 *    stops the app compiling, and leaving the file while nothing imports it is
 *    dead weight in every user's production bundle — which is the decisive
 *    reason mobile ships no pseudo-locale. This file asserts the emitted state
 *    is a WORKING one by resolving every import the generated `instance.ts`
 *    makes, and by counting them against what mobile ships.
 *
 * Unqualified, "a declaring scaffold emits a transformed catalog" contradicts
 * that on a full-stack scaffold — hence both assertions here, over ONE scaffold
 * carrying both component types, rather than two files that could each be true
 * of a different project shape.
 *
 * Render-only (no install). Three scaffolds, and the difference between them is
 * the whole point: two SEED the pseudo-locale through `createProject`'s explicit
 * `i18n` option (so both component types are present in one project), one opts
 * OUT with an explicit `['en']`, and one seeds NOTHING — that last is what a
 * `gco create` with no locale flags produces, and it declares the pseudo-locale
 * itself.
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

/** The generated README's pseudo-locale heading, and the frontend-only table under it. */
const SECTION_HEADING = 'Locales and the pseudo-locale';
const REMEDY_TABLE_HEADER = '| Gate | It found | Do this |';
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
  let defaulted: GeneratedScaffold;
  let mobileOnly: GeneratedScaffold;

  beforeAll(async () => {
    scaffolds.set(
      'create',
      await generateViaCreate(SCENARIO, { generateLockfile: false, i18n: SEEDED_I18N }),
    );
    scaffolds.set(
      'add',
      await generateViaAdd(SCENARIO, { generateLockfile: false, i18n: SEEDED_I18N }),
    );
    // The control declares `['en']` EXPLICITLY. Omitting `i18n` no longer means
    // "no pseudo-locale" — an absent block is the scaffolder's own default,
    // which now carries one — so the opt-out is passing a block that does not.
    unseeded = await generateViaCreate(getScenario('frontend-only'), {
      generateLockfile: false,
      i18n: { defaultLocale: 'en', locales: ['en'] },
    });
    // And the other side of the same coin: NOTHING seeded, so the declaration is
    // whatever the scaffolder emits on its own.
    defaulted = await generateViaCreate(getScenario('frontend-only'), {
      generateLockfile: false,
    });
    // A DECLARING project with no frontend — the discriminating control for the
    // README assertions below.
    mobileOnly = await generateViaCreate(getScenario('mobile-only'), {
      generateLockfile: false,
    });
  }, 900_000);

  afterAll(async () => {
    for (const scaffold of [...scaffolds.values(), unseeded, defaulted, mobileOnly]) {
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

    it(`${mode}: no MOBILE component ships a pseudo catalog, and every import still resolves`, async () => {
      // This assertion INVERTED when the mobile exclusion landed, and the
      // inversion is the point. Until then, a mobile component of a declaring
      // project received an untransformed English `en-XA.json`: the transform
      // was scoped to frontends but the EMISSION was not, deliberately, because
      // `instance.ts` imports one catalog per shipped locale statically and
      // removing the file while an import named it stops the app compiling.
      // Emission and imports were removed together; this is the state after.
      //
      // Mobile ships no pseudo-locale at all, for bundle shape rather than
      // store exposure: those static imports have no per-locale splitting, so a
      // pseudo catalog would ride into every user's production bundle.
      const scaffold = scaffolds.get(mode)!;
      const asserted: string[] = [];

      for (const mobile of componentsOf('mobile')) {
        const label = `${mode} ${mobile.dir}`;

        expect(
          existsSync(
            path.join(scaffold.projectDir, mobile.dir, 'messages', `${PSEUDO}.json`),
          ),
          `${label}: a pseudo catalog reached a mobile component — it would ship in every production bundle`,
        ).toBe(false);

        // The compile proof, unchanged in form and now carrying the narrowed
        // denominator: `instance.ts` imports one catalog per locale mobile
        // SHIPS, statically, and every specifier must resolve to a file that
        // was actually emitted.
        const instancePath = path.join(mobile.dir, 'src', 'utils', 'i18n', 'instance.ts');
        const instance = await read(scaffold, instancePath);
        const specifiers = [...instance.matchAll(/^import .* from '(\.\.[^']*\.json)';$/gm)].map(
          (match) => match[1]!,
        );

        // Denominator: zero imports would satisfy the loop vacuously, and zero
        // imports is also a real defect (no catalog reaches the runtime).
        const userFacing = SEEDED_I18N.locales.filter((tag) => tag !== PSEUDO);
        expect(specifiers.length, `${label}: instance.ts catalog import count`).toBe(
          userFacing.length,
        );
        expect(
          specifiers.some((s) => s.endsWith(`${PSEUDO}.json`)),
          `${label}: instance.ts still imports the pseudo catalog, which is no longer emitted — the app does not compile`,
        ).toBe(false);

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

  it('a DEFAULT scaffold — nothing seeded — declares and emits the pseudo catalog', async () => {
    // The assertions above all run against a SEEDED manifest, so none of them
    // would notice the scaffolder having stopped emitting the declaration.
    const spec = JSON.parse(
      await readFile(path.join(defaulted.projectDir, '.gco.spec.json'), 'utf-8'),
    ) as { i18n: { defaultLocale: string; locales: string[] } };
    expect(spec.i18n).toEqual({ defaultLocale: DEFAULT_LOCALE, locales: [DEFAULT_LOCALE, PSEUDO] });

    const messages = path.join(defaulted.projectDir, 'frontend', 'main', 'messages');
    const original = await readFile(path.join(messages, `${DEFAULT_LOCALE}.json`), 'utf-8');
    const pseudo = await readFile(path.join(messages, `${PSEUDO}.json`), 'utf-8');
    // On VALUES, not on the file existing: an untransformed English copy is
    // exactly the defect an existence check cannot see.
    expect(pseudo).not.toBe(original);
    expect(pseudo).toBe(pseudoLocalizeCatalogJson(original));
  });

  /**
   * THE GENERATED README'S PSEUDO-LOCALE SECTION, asserted on a RENDERED project.
   *
   * It is the largest artifact the pseudo-locale adds outside the frontend — and
   * nothing saw it. `devkit-readme-citations.unit.test.ts` reads
   * `README.md.eta` as raw template TEXT and counts `^## ` headings, so it
   * cannot tell an emitted section from one behind a condition that never fires:
   * mistyping the `it.hasComponentType.frontend` guard removes the section from
   * every generated project with devkit's whole suite green.
   *
   * That matters beyond the README. Gate remedies end with "See the project
   * README, \"Locales and the pseudo-locale\"", and the corpus removal procedure
   * instructs deleting that section — all three would point at nothing.
   *
   * Three shapes, because two of them are what make the third mean anything.
   */
  it('the README pseudo-locale section renders per project shape', async () => {
    const readme = async (scaffold: GeneratedScaffold): Promise<string> =>
      readFile(path.join(scaffold.projectDir, 'README.md'), 'utf-8');

    const [withFrontend, withoutFrontend, noPseudo] = await Promise.all([
      readme(defaulted),
      readme(mobileOnly),
      readme(unseeded),
    ]);

    // Denominator: three real READMEs, not three empty reads.
    for (const [label, text] of [
      ['frontend', withFrontend],
      ['mobile-only', withoutFrontend],
      ['no pseudo-locale', noPseudo],
    ] as const) {
      expect(text.length, `${label}: README is empty`).toBeGreaterThan(500);
    }

    // A DECLARING project with a frontend gets the section AND the gate-remedy
    // table — the half a raw-template heading count cannot see.
    expect(withFrontend, 'a declaring frontend project has no pseudo-locale section').toContain(
      `## ${SECTION_HEADING}`,
    );
    expect(withFrontend, 'the gate-remedy table is missing').toContain(REMEDY_TABLE_HEADER);
    expect(withFrontend).toContain(`/${PSEUDO}/`);

    // A DECLARING project with NO frontend gets the section — the declaration is
    // project-level — but NOT the remedy table, because it ships none of those
    // gates. This is the control that makes the assertion above discriminating
    // rather than "the template contains the words somewhere".
    expect(withoutFrontend, 'a declaring mobile-only project has no section').toContain(
      `## ${SECTION_HEADING}`,
    );
    expect(
      withoutFrontend,
      'a project with no frontend must not be handed a table of frontend gate remedies',
    ).not.toContain(REMEDY_TABLE_HEADER);

    // And a project declaring no pseudo-locale gets neither.
    expect(noPseudo, 'a project declaring no pseudo-locale has a pseudo-locale section').not.toContain(
      SECTION_HEADING,
    );
    expect(noPseudo).not.toContain(REMEDY_TABLE_HEADER);
  });

  it('a scaffold declaring no pseudo-locale emits no pseudo catalog at all', () => {
    // The opt-out control: an EXPLICIT `['en']` block. Every "no-ops when none
    // is declared" proof in this repo rests on this shape still being reachable.
    const frontendDir = path.join(unseeded.projectDir, 'frontend', 'main', 'messages');
    expect(existsSync(path.join(frontendDir, `${DEFAULT_LOCALE}.json`))).toBe(true);
    expect(existsSync(path.join(frontendDir, `${PSEUDO}.json`))).toBe(false);
  });
});
