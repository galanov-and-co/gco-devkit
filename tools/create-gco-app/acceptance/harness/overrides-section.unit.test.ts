/**
 * Unit coverage for `overridesSectionVerdicts`, the §6.4 no-op proof behind the
 * `deps:overrides:check` run rows.
 *
 * A hand-rolled reader held against one spelling of one document is an
 * anti-pattern this suite has been bitten by, so the fixtures here are REAL,
 * UNEDITED `check-stale-overrides` output captured on 2026-09-22 — 2.0.1's no-op
 * message, and 3.0.0 against a full-fat `--published` scaffold both clean and
 * carrying an injected override — plus, captured on 2026-09-27, the workspace
 * (linked) checker against a scaffold carrying the template's own `undici@7`
 * override (gco-devkit#593). The 2.0.1 fixture is the one that matters most:
 * it is the output that made the old `/override/i` proof vacuous and let
 * gco-devkit#501 ship, and the reader must return nothing for it.
 *
 * Only the section boundaries are exercised by hand, because that is the part
 * the fixtures cannot vary: the tool folds three graded sources into one exit
 * code, and a reader that ran past its section would let the allowedVersions
 * half answer for the overrides half.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { overridesSectionVerdicts } from './run.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');

async function fixture(name: string): Promise<string> {
  return readFile(path.join(FIXTURES, name), 'utf-8');
}

describe('overridesSectionVerdicts', () => {
  it('returns nothing for check-stale-overrides@2.0.1, which never read the file', async () => {
    const output = await fixture('check-stale-overrides-2.0.1-noop.txt');
    // Non-vacuity of the fixture itself: this really is the message whose mere
    // presence satisfied the old `/override/i` proof.
    expect(/override/i.test(output)).toBe(true);
    expect(overridesSectionVerdicts(output)).toEqual([]);
  });

  it('returns nothing for a pre-#593 fresh scaffold, whose overrides half was empty', async () => {
    const output = await fixture('check-stale-overrides-3.0.0-fresh.txt');
    // Non-vacuity: the run DID grade things — five in the allowedVersions half —
    // so an empty result here is the section boundary holding, not a miss.
    expect(output).toContain('Summary: 5 stale, 0 not used, 1 needed, 0 skipped, 0 error');
    expect(overridesSectionVerdicts(output)).toEqual([]);
  });

  it('returns the injected override and its verdict, and nothing from the next section', async () => {
    const output = await fixture('check-stale-overrides-3.0.0-mutated.txt');
    expect(overridesSectionVerdicts(output)).toEqual([
      'this-package-is-not-a-real-dependency (99.99.99)',
      'NOT USED — no dependency resolves this-package-is-not-a-real-dependency — the override reaches nothing',
    ]);
  });

  it('keeps link: overrides and the injected entry apart, in order', async () => {
    // THE SHAPE THE ACCEPTANCE FIXTURE ACTUALLY HAS. `useLocalDeps` writes a
    // `link:` override per first-party package into every generated scaffold,
    // and the checker lists those in the same section as SKIPPED. The run rows
    // filter on exactly these prefixes, so the reader has to keep the two
    // kinds of line distinguishable — captured from a real run against a
    // `--published` scaffold carrying both, 2026-09-22.
    const output = await fixture('check-stale-overrides-3.0.0-linked-and-mutated.txt');
    const section = overridesSectionVerdicts(output);

    expect(section).toEqual([
      '@galanov-and-co/issues (link:../../../packages/issues)',
      'SKIPPED — the specifier is not a semver range (link:/file:/workspace:/alias) — no floor to compare against',
      '@galanov-and-co/workers-logging (link:../../../packages/workers-logging)',
      'SKIPPED — the specifier is not a semver range (link:/file:/workspace:/alias) — no floor to compare against',
      'this-package-is-not-a-real-dependency (99.99.99)',
      'NOT USED — no dependency resolves this-package-is-not-a-real-dependency — the override reaches nothing',
    ]);

    // And the filter the rows apply leaves exactly the injected entry.
    expect(
      section.filter(
        (line) =>
          !line.startsWith('@galanov-and-co/') &&
          !line.startsWith('SKIPPED —') &&
          !line.startsWith('every entry has'),
      ),
    ).toEqual([
      'this-package-is-not-a-real-dependency (99.99.99)',
      'NOT USED — no dependency resolves this-package-is-not-a-real-dependency — the override reaches nothing',
    ]);
  });

  it('returns every link entry, then the template undici@7 floor graded NEEDED (gco-devkit#593)', async () => {
    // THE SHAPE A SCAFFOLD HAS SINCE gco-devkit#593: the harness's `link:` entries
    // and the one override the template emits, in file order. Captured from
    // `pnpm deps:overrides:check` in a `scaffold:dev --components
    // frontend:main,worker:api,d1:main` scaffold (linked, so the checker is the
    // workspace one the run rows run), 2026-09-27.
    const output = await fixture('check-stale-overrides-linked-undici-fresh.txt');
    const LINK_SKIPPED =
      'SKIPPED — the specifier is not a semver range (link:/file:/workspace:/alias) — no floor to compare against';
    expect(overridesSectionVerdicts(output)).toEqual([
      '@galanov-and-co/capture-animation (link:../../capture-animation)',
      LINK_SKIPPED,
      '@galanov-and-co/check-stale-overrides (link:../../check-stale-overrides)',
      LINK_SKIPPED,
      '@galanov-and-co/config-eslint (link:../../../configs/eslint)',
      LINK_SKIPPED,
      '@galanov-and-co/config-playwright (link:../../../configs/playwright)',
      LINK_SKIPPED,
      '@galanov-and-co/config-prettier (link:../../../configs/prettier)',
      LINK_SKIPPED,
      '@galanov-and-co/config-typescript (link:../../../configs/typescript)',
      LINK_SKIPPED,
      '@galanov-and-co/create-gco-app (link:..)',
      LINK_SKIPPED,
      '@galanov-and-co/create-worktree (link:../../create-worktree)',
      LINK_SKIPPED,
      '@galanov-and-co/d1-migrate (link:../../d1-migrate)',
      LINK_SKIPPED,
      '@galanov-and-co/eslint-rules (link:../../../packages/eslint-rules)',
      LINK_SKIPPED,
      '@galanov-and-co/gco-doctor (link:../../gco-doctor)',
      LINK_SKIPPED,
      '@galanov-and-co/i18n (link:../../../packages/i18n)',
      LINK_SKIPPED,
      '@galanov-and-co/issues (link:../../../packages/issues)',
      LINK_SKIPPED,
      '@galanov-and-co/llm (link:../../../packages/llm)',
      LINK_SKIPPED,
      '@galanov-and-co/media-lab (link:../../media-lab)',
      LINK_SKIPPED,
      '@galanov-and-co/openapi-toolkit (link:../../../packages/openapi-toolkit)',
      LINK_SKIPPED,
      '@galanov-and-co/postgres-migrate (link:../../postgres-migrate)',
      LINK_SKIPPED,
      '@galanov-and-co/start-stack (link:../../start-stack)',
      LINK_SKIPPED,
      '@galanov-and-co/vitest-no-skips (link:../../../packages/vitest-no-skips)',
      LINK_SKIPPED,
      '@galanov-and-co/workers-logging (link:../../../packages/workers-logging)',
      LINK_SKIPPED,
      'undici@7 (^7.29.0)',
      'NEEDED — without the override undici resolves 7.24.4, 7.28.0 inside the key range 7 < 7.29.0 (all: 7.24.4, 7.28.0, 7.29.0, 7.29.1, 8.10.2)',
    ]);
  });

  it('returns nothing when the section is absent entirely', () => {
    expect(overridesSectionVerdicts('some other tool said something\n')).toEqual([]);
  });

  it('stops at the Errors block rather than reading it as a verdict', () => {
    const output = [
      'pnpm-workspace.yaml → overrides',
      '-------------------------------',
      '  only-entry (1.0.0)',
      '    STALE — it suppresses nothing',
      '',
      'Errors',
      '------',
      '  package.json carries `pnpm.overrides`',
      '',
    ].join('\n');
    expect(overridesSectionVerdicts(output)).toEqual([
      'only-entry (1.0.0)',
      'STALE — it suppresses nothing',
    ]);
  });

  it('ignores the `$ ` command echo pnpm prints above the output', async () => {
    const output = await fixture('check-stale-overrides-3.0.0-mutated.txt');
    expect(output).toContain('$ pnpm exec check-stale-overrides');
    expect(overridesSectionVerdicts(output)).toHaveLength(2);
  });
});
