/**
 * Unit tests for wiki-section seeding (Phase 5.4).
 *
 * Exercises both branches: a reachable `gco-wiki` checkout is seeded with a
 * validator-passing stub + INDEX entry; an unreachable one yields setup
 * instructions instead of throwing.
 */

import { mkdir, rm, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { findWikiCheckout, seedProjectWiki, seedWikiSection } from './wiki-seed.js';

const tempDirs: string[] = [];
let savedWikiPath: string | undefined;

beforeEach(() => {
  // Isolate from ambient GCO_WIKI_PATH so the walk-up is the only signal.
  savedWikiPath = process.env['GCO_WIKI_PATH'];
  delete process.env['GCO_WIKI_PATH'];
});

afterEach(async () => {
  if (savedWikiPath === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = savedWikiPath;
  await Promise.all(
    tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

/** Build a `~/Code/gco/`-style workspace: `<root>/gco-wiki/wiki` + `<root>/<proj>`. */
async function makeWorkspace(withWiki: boolean): Promise<{ projectDir: string; corpusRoot: string }> {
  const root = path.join(
    tmpdir(),
    `cga-wiki-seed-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  tempDirs.push(root);
  const projectDir = path.join(root, 'my-proj');
  await mkdir(projectDir, { recursive: true });
  const corpusRoot = path.join(root, 'gco-wiki', 'wiki');
  if (withWiki) await mkdir(corpusRoot, { recursive: true });
  return { projectDir, corpusRoot };
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

describe('findWikiCheckout', () => {
  it('resolves a sibling gco-wiki checkout via walk-up', async () => {
    const { projectDir } = await makeWorkspace(true);
    const checkout = findWikiCheckout(projectDir);
    expect(checkout).toBe(path.join(path.dirname(projectDir), 'gco-wiki'));
  });

  it('returns null when no checkout is reachable', async () => {
    const { projectDir } = await makeWorkspace(false);
    expect(findWikiCheckout(projectDir)).toBeNull();
  });

  it('honours GCO_WIKI_PATH when no walk-up checkout exists', async () => {
    const { projectDir } = await makeWorkspace(false); // no sibling gco-wiki
    // A checkout that is NOT on the project's ancestor path.
    const isolated = path.join(
      tmpdir(),
      `cga-wiki-env-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    tempDirs.push(isolated);
    const checkout = path.join(isolated, 'gco-wiki');
    await mkdir(path.join(checkout, 'wiki'), { recursive: true });
    process.env['GCO_WIKI_PATH'] = checkout;
    expect(findWikiCheckout(projectDir)).toBe(checkout);
  });

  it('prefers the walk-up checkout over GCO_WIKI_PATH (server precedence)', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true); // sibling exists
    const walkup = path.dirname(corpusRoot);
    // Point GCO_WIKI_PATH at a DIFFERENT, isolated checkout.
    const other = path.join(
      tmpdir(),
      `cga-wiki-other-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    tempDirs.push(other);
    await mkdir(path.join(other, 'gco-wiki', 'wiki'), { recursive: true });
    process.env['GCO_WIKI_PATH'] = path.join(other, 'gco-wiki');
    expect(findWikiCheckout(projectDir)).toBe(walkup); // walk-up wins
  });
});

describe('seedWikiSection', () => {
  it('writes a validator-passing overview stub under wiki/<name>/overview/', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);
    const docPath = seedWikiSection(checkout, path.basename(projectDir), 'test-org');

    expect(docPath).toBe(path.join(corpusRoot, 'my-proj', 'overview', 'overview.md'));
    const content = await readFile(docPath, 'utf8');

    // Valid YAML frontmatter with a non-empty description.
    expect(content.startsWith('---\n')).toBe(true);
    const fm = content.split('\n---\n')[0] ?? '';
    const descMatch = /description:\s*"([^"]+)"/.exec(fm);
    expect(descMatch?.[1]?.length ?? 0).toBeGreaterThan(9);

    // First non-blank body line is an H1.
    const body = content.split('\n---\n')[1] ?? '';
    const firstLine = body.split('\n').find((l) => l.trim().length > 0) ?? '';
    expect(firstLine.startsWith('# ')).toBe(true);

    // No stray docs()/relative-link/related content that would break xref checks.
    expect(content).not.toMatch(/docs\(\[/);
  });

  // Back-compat: a published CLI can meet a checkout predating the `## Sections`
  // rename, so the legacy heading must still take a table row rather than the
  // append fallback. Kept deliberately, not left over.
  it('adds a row to a legacy `## Members` INDEX.md and is idempotent', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);
    const indexPath = path.join(corpusRoot, 'INDEX.md');
    await writeFile(
      indexPath,
      [
        '# GCO Wiki — Portfolio Map',
        '',
        '## Members',
        '',
        '| Section | What it is | Repository |',
        '|---------|------------|------------|',
        '| `portfolio` | Portfolio-wide standards | — |',
        '',
        '## Maintenance',
        '',
        'Update when a member is added.',
        '',
      ].join('\n'),
      'utf8',
    );

    seedWikiSection(checkout, path.basename(projectDir), 'test-org');
    seedWikiSection(checkout, path.basename(projectDir), 'test-org');

    const idx = await readFile(indexPath, 'utf8');
    const rowCount = idx.split('\n').filter((l) => l.includes('`my-proj`')).length;
    expect(rowCount).toBe(1);
    // Inserted into the member table, above Maintenance.
    expect(idx.indexOf('`my-proj`')).toBeLessThan(idx.indexOf('## Maintenance'));
  });

  /**
   * The real corpus heading is `## Sections`, not `## Members` — renamed when
   * the corpus merged its shared-standards section into `portfolio/` (gco-wiki
   * `208446a`), because `portfolio` is not a member.
   *
   * This fixture is the shape `wiki/INDEX.md` actually has. Against a matcher
   * that only accepts `Members`, `updateIndex` finds no table, falls through to
   * the append branch, and bolts a bogus `## Members` bullet list onto the end
   * of the live index below `## Maintenance` — on every scaffold run, silently.
   * The `## Members` test above cannot see that: its fixture carries the one
   * heading the broken matcher still recognises.
   */
  it('inserts into the table under the real `## Sections` heading', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);
    const indexPath = path.join(corpusRoot, 'INDEX.md');
    await writeFile(
      indexPath,
      [
        '# GCO Wiki — Portfolio Map',
        '',
        '## Sections',
        '',
        '| Section | What it is | Repository |',
        '|---------|------------|------------|',
        '| `portfolio` | Portfolio-wide standards | — |',
        '',
        '## Maintenance',
        '',
        'Update when a section is added.',
        '',
      ].join('\n'),
      'utf8',
    );

    seedWikiSection(checkout, path.basename(projectDir), 'test-org');

    const idx = await readFile(indexPath, 'utf8');
    // A table row, not a bullet, and inside the existing table.
    expect(idx).toContain(
      '| `my-proj` | Project scaffolded by create-gco-app. | https://github.com/test-org/my-proj |',
    );
    expect(idx.indexOf('`my-proj`')).toBeLessThan(idx.indexOf('## Maintenance'));
    // The append fallback did not fire: no second heading was invented.
    expect(idx).not.toContain('## Members');
    expect(idx).not.toContain(`- \`my-proj\` —`);
  });

  /**
   * The append fallback has to emit output its OWN next run can parse. A bullet
   * list cannot be: the next run finds the heading it just wrote, scans for `|`
   * rows beneath it, finds none, and appends a *second* `## Sections` heading.
   *
   * Three runs (alpha, beta, alpha) against an index with no recognised heading
   * is what makes that observable — one run cannot see it, and the idempotent
   * third run pins that a table row satisfies `alreadyListed` just as a bullet did.
   */
  it('append fallback emits a re-parseable table, so a later run adds a row not a heading', async () => {
    const { corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);
    const indexPath = path.join(corpusRoot, 'INDEX.md');
    await writeFile(
      indexPath,
      ['# GCO Wiki — Portfolio Map', '', '## Overview', '', 'No section map here.', ''].join('\n'),
      'utf8',
    );

    seedWikiSection(checkout, 'alpha', 'test-org');
    seedWikiSection(checkout, 'beta', 'test-org');
    seedWikiSection(checkout, 'alpha', 'test-org');

    const idx = await readFile(indexPath, 'utf8');
    const lines = idx.split('\n');

    // Exactly one heading — the second run inserted into the first run's table.
    expect(lines.filter((l) => /^#{1,6}\s+sections\b/i.test(l.trim()))).toHaveLength(1);
    // The fallback wrote a table, not a bullet list.
    expect(idx).toContain('| Section | What it is | Repository |');
    expect(idx).not.toMatch(/^- `/m);
    // Both projects are table rows, and `alpha` was not duplicated by run three.
    expect(lines.filter((l) => l.includes('`alpha`'))).toHaveLength(1);
    for (const name of ['alpha', 'beta']) {
      expect(idx).toContain(
        `| \`${name}\` | Project scaffolded by create-gco-app. | https://github.com/test-org/${name} |`,
      );
    }
  });

  /**
   * The heading is prose, and a published CLI has no `update` command: a third
   * rename re-arms the exact failure `## Sections` already caused once. The
   * structural fallback anchors on content instead — a table whose first body
   * cell names a directory that really exists beside `INDEX.md` is the section
   * map, whatever the heading above it says.
   */
  it('inserts into a real section table under an unrecognised heading', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);
    // The cells the fallback resolves must be real section dirs on disk.
    await mkdir(path.join(corpusRoot, 'portfolio'), { recursive: true });
    await mkdir(path.join(corpusRoot, 'devkit'), { recursive: true });
    const indexPath = path.join(corpusRoot, 'INDEX.md');
    await writeFile(
      indexPath,
      [
        '# GCO Wiki — Portfolio Map',
        '',
        '## Portfolio Map',
        '',
        '| Section | What it is | Repository |',
        '|---------|------------|------------|',
        '| `portfolio` | Portfolio-wide standards | — |',
        '| `devkit` | Shared developer tooling | — |',
        '',
        '## Maintenance',
        '',
        'Update when a section is added.',
        '',
      ].join('\n'),
      'utf8',
    );

    seedWikiSection(checkout, path.basename(projectDir), 'test-org');

    const idx = await readFile(indexPath, 'utf8');
    expect(idx).toContain(
      '| `my-proj` | Project scaffolded by create-gco-app. | https://github.com/test-org/my-proj |',
    );
    // Inside the existing table, not appended below it.
    expect(idx.indexOf('`my-proj`')).toBeGreaterThan(idx.indexOf('`devkit`'));
    expect(idx.indexOf('`my-proj`')).toBeLessThan(idx.indexOf('## Maintenance'));
    // The append fallback did not fire: no second heading was invented.
    expect(idx).not.toContain('## Sections');
    expect(idx.split('\n').filter((l) => /^#{1,6}\s/.test(l))).toHaveLength(3);
  });

  /**
   * The objection the structural scan has to answer: a file can hold several
   * tables. Only the one whose first body cell resolves to a real section
   * directory is the section map — an earlier, unrelated table must be skipped
   * rather than taking the row.
   */
  it('skips an unrelated table and picks the one naming real section dirs', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);
    await mkdir(path.join(corpusRoot, 'portfolio'), { recursive: true });
    const indexPath = path.join(corpusRoot, 'INDEX.md');
    await writeFile(
      indexPath,
      [
        '# GCO Wiki — Portfolio Map',
        '',
        '## Toolchain',
        '',
        '| Tool | Version |',
        '|------|---------|',
        '| `prettier` | 3.9.6 |',
        '| `vitest` | 4.0.0 |',
        '',
        '## Directory',
        '',
        '| Section | What it is | Repository |',
        '|---------|------------|------------|',
        '| `portfolio` | Portfolio-wide standards | — |',
        '',
        '## Maintenance',
        '',
        'Update when a section is added.',
        '',
      ].join('\n'),
      'utf8',
    );

    seedWikiSection(checkout, path.basename(projectDir), 'test-org');

    const idx = await readFile(indexPath, 'utf8');
    const lines = idx.split('\n');
    const rowIdx = lines.findIndex((l) => l.includes('`my-proj`'));
    expect(rowIdx).toBeGreaterThan(lines.findIndex((l) => l.includes('`portfolio`')));
    expect(rowIdx).toBeLessThan(lines.findIndex((l) => l.startsWith('## Maintenance')));
    // The unrelated Toolchain table was not touched.
    expect(rowIdx).toBeGreaterThan(lines.findIndex((l) => l.includes('`vitest`')));
    expect(idx).not.toContain('## Sections');
  });

  /**
   * No table qualifies — every candidate's first body cell names something that
   * is not a directory beside `INDEX.md`, so the structural scan must decline and
   * leave the existing append fallback in charge, unchanged.
   */
  it('falls through to the append fallback when no table names a real section dir', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);
    const indexPath = path.join(corpusRoot, 'INDEX.md');
    await writeFile(
      indexPath,
      [
        '# GCO Wiki — Portfolio Map',
        '',
        '## Toolchain',
        '',
        '| Tool | Version |',
        '|------|---------|',
        '| `prettier` | 3.9.6 |',
        '',
      ].join('\n'),
      'utf8',
    );

    seedWikiSection(checkout, path.basename(projectDir), 'test-org');

    const idx = await readFile(indexPath, 'utf8');
    const lines = idx.split('\n');
    // Appended block, below the untouched Toolchain table.
    expect(lines.filter((l) => /^#{1,6}\s+sections\b/i.test(l.trim()))).toHaveLength(1);
    expect(idx).toContain('| Section | What it is | Repository |');
    expect(idx).toContain(
      '| `my-proj` | Project scaffolded by create-gco-app. | https://github.com/test-org/my-proj |',
    );
    expect(idx.indexOf('`my-proj`')).toBeGreaterThan(idx.indexOf('`prettier`'));
  });

  it('creates a fresh INDEX.md using the corpus `## Sections` heading', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);

    seedWikiSection(checkout, path.basename(projectDir), 'test-org');

    const idx = await readFile(path.join(corpusRoot, 'INDEX.md'), 'utf8');
    expect(idx).toContain('## Sections');
    expect(idx).not.toContain('## Members');
  });
});

describe('seedProjectWiki', () => {
  it('seeds when a checkout is reachable', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const result = seedProjectWiki({
      targetDir: projectDir,
      name: path.basename(projectDir),
      org: 'test-org',
    });
    expect(result.seeded).toBe(true);
    expect(result.checkout).toBe(path.dirname(corpusRoot));
    expect(await exists(path.join(corpusRoot, 'my-proj', 'overview', 'overview.md'))).toBe(true);
  });

  it('returns clone instructions when no checkout is reachable', async () => {
    const { projectDir } = await makeWorkspace(false);
    const result = seedProjectWiki({
      targetDir: projectDir,
      name: path.basename(projectDir),
      org: 'test-org',
    });
    expect(result.seeded).toBe(false);
    expect(result.checkout).toBeNull();
    expect(result.instructions).toMatch(/git clone .*gco-wiki/);
  });

  it('downgrades a seed write failure on a found checkout to a warning (never throws)', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const name = path.basename(projectDir);
    // Make wiki/<name> a FILE so mkdir(wiki/<name>/overview) fails with ENOTDIR —
    // a stand-in for a read-only / EACCES checkout that is nonetheless found.
    await writeFile(path.join(corpusRoot, name), 'not a directory\n', 'utf8');

    let result: ReturnType<typeof seedProjectWiki> | undefined;
    expect(() => {
      result = seedProjectWiki({ targetDir: projectDir, name, org: 'test-org' });
    }).not.toThrow();

    expect(result?.seeded).toBe(false);
    expect(result?.checkout).toBe(path.dirname(corpusRoot));
    expect(result?.instructions).toMatch(/could not seed/i);
  });
});
