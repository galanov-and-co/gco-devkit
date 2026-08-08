/**
 * A gate's remedy that cites a document section must cite one that EXISTS, and
 * must only be reachable on a project that carries it.
 *
 * Two failure modes, both silent, and neither visible to any other gate:
 *
 *  1. **A rename.** The pseudo-locale sweeps point their remedies at the
 *     generated project's README section by title. Renaming that heading breaks
 *     every citation at once, and nothing compiles, lints or tests the prose of
 *     an `.eta` — `eslint .` ignores `templates/**` and the formatter does not
 *     check `.eta` at all.
 *  2. **A citation from a gate the section does not accompany.** The README
 *     section is emitted only when the project declares a pseudo-locale AND has
 *     a frontend. A LOCALE-INDEPENDENT gate — one that grades a project
 *     declaring none — citing it sends that project's reader to a section their
 *     repository does not contain.
 *
 * A devkit-owned unit test rather than a T1 acceptance test: it reads
 * `DEVKIT_ROOT` only and never a generated scaffold, so it belongs where the
 * default `pnpm test` gates it on every pull request
 * (`devkit/how-to/update-acceptance-suite.md`, "Tiering"). It imports the LEAF
 * harness module for the root path, never `harness/index.ts`, whose barrel
 * installs process-level signal handlers at import time.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from '../harness/devkit-root.js';

/** The heading the remedies cite, written once. */
const SECTION_TITLE = 'Locales and the pseudo-locale';

/** Where the README that must carry it lives. */
const README_TEMPLATE = path.join(PACKAGE_ROOT, 'templates/root/README.md.eta');

/** The template tree whose gates do the citing. */
const FRONTEND_TEMPLATE = path.join(PACKAGE_ROOT, 'templates/components/frontend');

/**
 * The one file that must NOT cite the section, named because it is the only
 * LOCALE-INDEPENDENT gate among the citers' neighbours: the layout inflation
 * assertion inflates every rendered text node, needs no locale, and therefore
 * grades projects whose README carries no such section.
 *
 * Hand-kept, and the bound is worth stating: this pins the one case that exists
 * today rather than deriving "which gates are locale-independent", which lives
 * in `scripts/i18n/pseudo-status.ts`'s registry and is not importable from a
 * devkit-side test without dragging the template's tsconfig in. A NEW
 * locale-independent gate that cites the section is not caught here — it is
 * caught by the classification table in `pseudo-status.unit.test.ts` only if it
 * is registered there.
 */
const MUST_NOT_CITE = 'tests/vrt/layout-inflation.vrt.test.ts.eta';

const SKIP_DIRS = new Set(['node_modules', 'dist', '.astro', 'coverage']);

/** Every file under the frontend template that names the section title. */
async function citingFiles(): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
        continue;
      }
      if (!/\.(?:ts|tsx|eta|svelte|astro)$/.test(entry.name)) continue;
      if ((await readFile(abs, 'utf-8')).includes(SECTION_TITLE)) {
        found.push(path.relative(FRONTEND_TEMPLATE, abs).split(path.sep).join('/'));
      }
    }
  }
  await walk(FRONTEND_TEMPLATE);
  return found.sort();
}

describe('the gate remedies that cite the generated README', () => {
  it('cite a heading the README template actually emits', async () => {
    const readme = await readFile(README_TEMPLATE, 'utf-8');
    const headings = [...readme.matchAll(/^## (.+)$/gm)].map((match) => match[1]!.trim());

    // Denominator: a README template that emitted no headings at all would
    // satisfy nothing below, and would satisfy it silently.
    expect(headings.length, 'the README template emits no `##` headings').toBeGreaterThan(0);

    // BOTH variants — the frontend one and the non-frontend one — carry it, so a
    // count of one means a variant lost its section.
    const emitted = headings.filter((heading) => heading === SECTION_TITLE);
    expect(
      emitted.length,
      `the README template emits ${emitted.length} \`## ${SECTION_TITLE}\` heading(s); ` +
        'both the frontend and the non-frontend variant must carry it, or a remedy ' +
        'points a reader at a section their project does not have',
    ).toBe(2);
  });

  it('are cited by at least one gate, and by no locale-independent one', async () => {
    const citers = await citingFiles();

    // Denominator: a walk that found nothing would make the exclusion below
    // vacuous — it would pass by there being no citations at all.
    expect(
      citers.length,
      'no file under the frontend template cites the README section — either the ' +
        'remedies lost their pointer, or this walk stopped matching',
    ).toBeGreaterThan(0);

    expect(
      citers,
      `${MUST_NOT_CITE} is LOCALE-INDEPENDENT: it grades projects that declare no ` +
        'pseudo-locale, whose README carries no such section. Its remedy must stand ' +
        'on its own.',
    ).not.toContain(MUST_NOT_CITE);

    // …and the file it names is real, so the exclusion is about something.
    await expect(readFile(path.join(FRONTEND_TEMPLATE, MUST_NOT_CITE), 'utf-8')).resolves.toContain(
      'inflat',
    );
  });
});
