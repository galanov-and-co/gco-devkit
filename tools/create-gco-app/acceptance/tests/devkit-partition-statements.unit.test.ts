/**
 * **A sentence that BOTH discusses the partition AND puts a numeral next to the
 * word `gate(s)`, in a comment, in the directories `SCANNED` names, fails here.**
 * That is the whole of what this rule holds, and it is deliberately narrower than
 * its subject. Both halves are required: a numeral beside `gates` in a sentence
 * with no partition vocabulary does not fire — measured, by probing this file
 * with one.
 *
 * The subject is the declaration-gated partition — which pseudo-locale gates
 * no-op when the manifest declares none, and which grade every project. The
 * frontend template no longer carries those gates or their registry (`GATES` in
 * `scripts/i18n/pseudo-status.ts`): pseudo-locale checking moved to
 * `gco-i18n check` and the `enable-pseudo-scan` input. The registry lives on in
 * the products scaffolded before that move (gco-iam, nightale), and
 * `gco-frontend-ci.yml` keeps the four script-guarded steps that run it there
 * (phase-11-scaffolder.md step 17) — with the comment that discusses the
 * partition and names this file as its guard. That workflow comment is what this
 * rule protects now; it is pinned by name below, so the rule cannot go on
 * passing after it stops reading it.
 *
 * Hand-written restatements of the partition went stale in four consecutive
 * review cycles: a workflow comment saying "two of the gates it covers", a test
 * constant naming "the only locale-independent gate", a docblock saying "all
 * three grade a project that declares none", and a corpus tally — each corrected
 * on its own, each correction followed by a fresh instance somewhere else.
 *
 * **What it does NOT catch. Measured, by re-inserting the historical instances
 * verbatim and running this file, because a gate that overstates its reach is
 * the defect this plan keeps producing:**
 *
 *  - **A count that does not touch the word `gate(s)`.** `COUNTED_GATES` requires
 *    the numeral adjacent to that token, so instance #1 above ("two of the gates
 *    it covers") fires and **instance #3 does not** — "all three grade a project
 *    that declares none" was re-inserted into a scanned file and left this file
 *    2/2 green. "Two of them are locale-independent", "both gates", "the only
 *    locale-independent gate" are the same blind spot. Not widened deliberately:
 *    a looser pattern reaches prose that counts something else, and the bound is
 *    written down here instead.
 *  - **Files outside `SCANNED`.** It is four directories, not "devkit". One file
 *    that discusses the partition today is already outside them —
 *    `templates/components/frontend/tests/vrt/layout-inflation.vrt.test.ts.eta`
 *    — as are `tools/gco-doctor/**` and `create-gco-app/src/**`.
 *  - **The corpus**, which lives in another repository and is not readable here.
 *  - **A restatement carrying no number** — "the layout assertion and the
 *    transform tests are the independent ones". A smaller hazard than a tally,
 *    because adding a gate does not make an existing member wrong, but not zero.
 *  - **The products' own registries.** `pseudo-status.ts` in gco-iam and
 *    nightale is not in this repository.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';

/**
 * The trees this rule reads. NOT "devkit" — see the docblock's bounds: a
 * partition-discussing file already sits outside them.
 */
const SCANNED = [
  path.join(DEVKIT_ROOT, '.github/workflows'),
  path.join(PACKAGE_ROOT, 'templates/components/frontend/scripts/i18n'),
  path.join(PACKAGE_ROOT, 'acceptance/tests'),
  path.join(PACKAGE_ROOT, 'acceptance/harness'),
];

/**
 * Exempt: this file quotes the historical bad shapes verbatim — in its own
 * docblock and in the fixture that proves its detector fires — so a rule that
 * scanned itself could never be satisfied.
 */
const EXEMPT = new Set(['devkit-partition-statements.unit.test.ts']);

/** The file whose partition prose names this rule as its guard. */
const GUARDED_WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-frontend-ci.yml');

/** Prose that is talking about the partition. */
const PARTITION = /locale-independent|declaration-gated|grades? a project that declares none/i;

/**
 * A number QUANTIFYING gates. Deliberately narrow: `one wrongly marked
 * declaration-gated` is a count of cases, not of gates, and must not trip this.
 */
const COUNTED_GATES = /\b(one|two|three|four|five|six|seven|eight|nine|\d+)\s+(?:of\s+the\s+|more\s+|other\s+|file-backed\s+|script-backed\s+)*gates?\b/i;

const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage']);

interface Hit {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(abs)));
    else if (/\.(?:ts|tsx|eta|ya?ml)$/.test(entry.name)) out.push(abs);
  }
  return out;
}

/**
 * Every SENTENCE that both discusses the partition and counts gates.
 *
 * Sentence-scoped rather than line-scoped: these files wrap prose at 80 columns,
 * so a line-by-line scan misses every statement that spans a wrap — which is the
 * shape all four historical instances had.
 */
async function countedStatements(): Promise<{ hits: Hit[]; discussing: string[]; scanned: number }> {
  const hits: Hit[] = [];
  const discussing: string[] = [];
  let scanned = 0;

  for (const dir of SCANNED) {
    for (const file of await filesUnder(dir)) {
      if (EXEMPT.has(path.basename(file))) continue;
      scanned += 1;
      const source = await readFile(file, 'utf-8');
      if (!PARTITION.test(source)) continue;
      discussing.push(file);

      // COMMENTS ONLY, and that is the subject: this rule is about prose. Scanning
      // code as well turned identifiers and template literals into "sentences"
      // and produced false positives with no prose in them at all.
      const comments = source
        .split('\n')
        .map((line) => /^\s*(?:#|\/\/|\*(?!\/)|\/\*\*?)\s?(.*)$/.exec(line)?.[1])
        .map((text) => text ?? '\u0000');
      // Contiguous comment lines are one wrapped statement; a code line breaks
      // the run. The historical instances in this repository that were re-checked
      // — the workflow comment and the `pseudo-status.ts` docblock — each spanned
      // an 80-column wrap, so a line-by-line scan would have missed both. The
      // corpus instance is not readable from here and is not claimed.
      const prose = comments.join(' ').split('\u0000').join(' | ');
      for (const sentence of prose.split(/(?<=[.!?])\s+|\s\|\s/)) {
        if (!PARTITION.test(sentence) || !COUNTED_GATES.test(sentence)) continue;
        const needle = sentence.slice(0, 40);
        const at = source.indexOf(needle.trim().split(' ').slice(0, 4).join(' '));
        hits.push({
          file: path.relative(DEVKIT_ROOT, file),
          line: at < 0 ? 0 : source.slice(0, at).split('\n').length,
          text: sentence.trim().slice(0, 200),
        });
      }
    }
  }
  return { hits, discussing, scanned };
}

describe('no devkit prose counts the declaration-gated partition', () => {
  it('detects the shape it is looking for', () => {
    // THE INSTRUMENT, proven before its verdict is believed. An "asserts nothing
    // is present" check whose pattern matches nothing is permanently green — and
    // this one has two patterns that must BOTH fire.
    const historical =
      'two of the gates it covers (the layout inflation assertion, the transform ' +
      'property tests) are locale-independent and grade a project that declares none.';
    expect(PARTITION.test(historical)).toBe(true);
    expect(COUNTED_GATES.test(historical)).toBe(true);

    // …and it does NOT fire on the shapes that are legitimately in the tree: a
    // count of CASES rather than of gates, and partition prose carrying no count.
    expect(COUNTED_GATES.test('one wrongly marked declaration-gated, and one wrongly marked')).toBe(
      false,
    );
    expect(
      COUNTED_GATES.test('not every gate it covers is declaration-gated'),
    ).toBe(false);
  });

  it('finds none, over a non-empty set of files that discuss it', async () => {
    const { hits, discussing, scanned } = await countedStatements();

    // DENOMINATORS. "No file says X" is satisfied for free by a walk that read
    // nothing, and by a walk that read plenty but found nothing on the subject.
    expect(scanned, 'the walk read no files at all').toBeGreaterThan(20);
    // The file this rule exists for, by name: a count of discussing files would
    // stay satisfied by others while the workflow dropped out of the scan.
    expect(
      discussing,
      'the workflow whose comment names this rule as its guard no longer discusses the ' +
        'declaration-gated partition, or the scan stopped reading it — its verdict is empty',
    ).toContain(GUARDED_WORKFLOW);

    expect(
      hits,
      'devkit prose puts a number on the declaration-gated partition. That tally goes ' +
        'stale the day a gate is added or reclassified, and nothing else would report ' +
        'it. Name the class instead — "the gates the registry marks ' +
        '`needsPseudoLocale: false`".',
    ).toEqual([]);
  });
});
