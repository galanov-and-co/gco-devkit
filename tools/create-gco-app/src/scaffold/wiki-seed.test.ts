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

  it('adds a member row to INDEX.md and is idempotent', async () => {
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
