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
 *     repository does not contain. Which gates those are is DERIVED from the
 *     registry (`harness/pseudo-gates.ts`), never listed here: this file
 *     previously pinned one of them by hand and called it the only one, while the
 *     registry carried three.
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
import { localeIndependent, readPseudoGates } from '../harness/pseudo-gates.js';

/** The heading the remedies cite, written once. */
const SECTION_TITLE = 'Locales and the pseudo-locale';

/** Where the README that must carry it lives. */
const README_TEMPLATE = path.join(PACKAGE_ROOT, 'templates/root/README.md.eta');

/** The template tree whose gates do the citing. */
const FRONTEND_TEMPLATE = path.join(PACKAGE_ROOT, 'templates/components/frontend');

/**
 * The files that must NOT cite the section, DERIVED from the gate registry.
 *
 * A gate is locale-independent when `pseudo-status.ts` marks it
 * `needsPseudoLocale: false` — it grades a project that declares no
 * pseudo-locale, and such a project's README carries no such section, so a
 * remedy pointing there sends its reader to a page their repository does not
 * contain.
 *
 * **This was a hand-pinned single file and it was wrong**: it named the layout
 * inflation assertion as "the only locale-independent gate", while the registry
 * carried three. Deriving the set is the fix — the same move the removal
 * procedure's ledger made — because a hand-written statement of this partition
 * has gone stale in every review cycle of this plan.
 */
async function mustNotCite(): Promise<string[]> {
  const gates = localeIndependent(await readPseudoGates());
  // Only FILE-backed gates have a source in this tree to cite from; a
  // script-backed one is a `package.json` entry with no prose of its own.
  return gates.filter((gate) => gate.kind === 'file').map((gate) => gate.name);
}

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

  it('are cited by at least one gate, and by NO locale-independent one', async () => {
    const citers = await citingFiles();
    const excluded = await mustNotCite();

    // Denominators, both sides. A walk that found nothing would make the
    // exclusion vacuous — it would pass by there being no citations at all —
    // and an empty exclusion set would assert nothing about anything.
    expect(
      citers.length,
      'no file under the frontend template cites the README section — either the ' +
        'remedies lost their pointer, or this walk stopped matching',
    ).toBeGreaterThan(0);
    expect(
      excluded.length,
      'the registry yielded no file-backed locale-independent gate — the derivation ' +
        'is reading nothing and this exclusion covers nothing',
    ).toBeGreaterThan(0);

    for (const gate of excluded) {
      expect(
        citers,
        `${gate} is LOCALE-INDEPENDENT (\`needsPseudoLocale: false\` in the registry): it grades ` +
          'projects that declare no pseudo-locale, whose README carries no such section. Its ' +
          'remedy must stand on its own.',
      ).not.toContain(gate);

      // …and every excluded path is real, so the exclusion is about something.
      // Rendered files are `.eta` in the template and lose the suffix in a
      // generated project, so either spelling counts.
      const found = await Promise.all(
        [gate, `${gate}.eta`].map((candidate) =>
          readFile(path.join(FRONTEND_TEMPLATE, candidate), 'utf-8').then(
            () => true,
            () => false,
          ),
        ),
      );
      expect(found.some(Boolean), `the registry names ${gate}, which does not exist`).toBe(true);
    }
  });
});
