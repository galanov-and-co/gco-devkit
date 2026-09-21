/**
 * Unit tests for wiki-section seeding (Phase 5.4).
 *
 * Exercises both branches: a reachable `gco-wiki` checkout is seeded with a
 * validator-passing overview stub + section `_about.md` marker; an unreachable
 * one yields setup instructions instead of throwing.
 *
 * Post-cutover (galanov-and-co/gco-wiki#276), the corpus dropped its
 * hand-maintained `wiki/INDEX.md` section map in favor of a structural marker,
 * each section's own `_about.md` (`wiki-mcp/src/lib/docs-scanner.ts`'s
 * `ABOUT_FILENAME`). The seeder must never recreate that file.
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

/** Build an isolated `gco-wiki` checkout that is NOT on any project's ancestor path. */
async function makeIsolatedCheckout(): Promise<string> {
  const isolated = path.join(
    tmpdir(),
    `cga-wiki-env-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  tempDirs.push(isolated);
  const checkout = path.join(isolated, 'gco-wiki');
  await mkdir(path.join(checkout, 'wiki'), { recursive: true });
  return checkout;
}

/**
 * Resolution order (gco-devkit#227). Every cell of `GCO_WIKI_PATH` × walk-up is
 * asserted here, and each assertion compares the WHOLE resolution object rather
 * than one field, so a change that keeps `checkout` and loses `source` fails.
 *
 * The ordering matches `portfolio/overview/ai/local-dev-mcp.md`'s corpus-root
 * resolution — the explicit answer wins, and a given-but-wrong explicit answer
 * is refused rather than falling through to implicit discovery.
 */
describe('findWikiCheckout', () => {
  it('resolves a sibling gco-wiki checkout via walk-up when the env var is unset', async () => {
    const { projectDir } = await makeWorkspace(true);
    expect(findWikiCheckout(projectDir)).toEqual({
      source: 'walk-up',
      checkout: path.join(path.dirname(projectDir), 'gco-wiki'),
    });
  });

  it('resolves nothing when neither the env var nor a walk-up checkout answers', async () => {
    const { projectDir } = await makeWorkspace(false);
    expect(findWikiCheckout(projectDir)).toEqual({ source: 'none', checkout: null });
  });

  it('honours GCO_WIKI_PATH when no walk-up checkout exists', async () => {
    const { projectDir } = await makeWorkspace(false); // no sibling gco-wiki
    const checkout = await makeIsolatedCheckout();
    process.env['GCO_WIKI_PATH'] = checkout;
    expect(findWikiCheckout(projectDir)).toEqual({ source: 'env', checkout });
  });

  it('prefers GCO_WIKI_PATH over the walk-up checkout (explicit beats implicit)', async () => {
    const { projectDir } = await makeWorkspace(true); // sibling exists too
    const checkout = await makeIsolatedCheckout();
    process.env['GCO_WIKI_PATH'] = checkout;
    expect(findWikiCheckout(projectDir)).toEqual({ source: 'env', checkout });
  });

  it('accepts a GCO_WIKI_PATH naming the corpus dir itself, over the walk-up checkout', async () => {
    const { projectDir } = await makeWorkspace(true); // sibling exists too
    const checkout = await makeIsolatedCheckout();
    process.env['GCO_WIKI_PATH'] = path.join(checkout, 'wiki');
    expect(findWikiCheckout(projectDir)).toEqual({ source: 'env', checkout });
  });

  it('treats an empty GCO_WIKI_PATH as unset and falls back to the walk-up', async () => {
    const { projectDir } = await makeWorkspace(true);
    process.env['GCO_WIKI_PATH'] = '';
    expect(findWikiCheckout(projectDir)).toEqual({
      source: 'walk-up',
      checkout: path.join(path.dirname(projectDir), 'gco-wiki'),
    });
  });

  it('refuses a GCO_WIKI_PATH that is not corpus-shaped instead of falling through to the walk-up', async () => {
    const { projectDir } = await makeWorkspace(true); // a walk-up corpus IS reachable
    const bogus = path.join(tmpdir(), `cga-wiki-bogus-${Date.now()}`);
    process.env['GCO_WIKI_PATH'] = bogus;
    expect(findWikiCheckout(projectDir)).toEqual({
      source: 'env-rejected',
      checkout: null,
      envPath: bogus,
    });
  });
});

describe('seedWikiSection', () => {
  it('writes a validator-passing overview stub under wiki/<name>/overview/', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);
    const docPath = seedWikiSection(checkout, path.basename(projectDir));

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

  /**
   * The post-cutover marker for "this directory is a corpus section"
   * (`portfolio/rules/documentation.md` §1, `wiki-mcp/src/lib/docs-scanner.ts`'s
   * `ABOUT_FILENAME`). Shape must satisfy the validator: frontmatter-only, one
   * non-empty `description` (10-200 chars), no body
   * (`content.about-has-body` / `structural.missing-about`).
   */
  it('writes a validator-passing `_about.md` section marker', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);
    seedWikiSection(checkout, path.basename(projectDir));

    const aboutPath = path.join(corpusRoot, 'my-proj', '_about.md');
    expect(await exists(aboutPath)).toBe(true);
    const content = await readFile(aboutPath, 'utf8');

    // Frontmatter-only: `---`-delimited block, then nothing else.
    const match = /^---\n([\s\S]*?)\n---\n?$/.exec(content);
    expect(match).not.toBeNull();
    const fm = match?.[1] ?? '';
    const descMatch = /^description:\s*"([^"]+)"$/m.exec(fm);
    expect(descMatch).not.toBeNull();
    const description = descMatch?.[1] ?? '';
    expect(description.length).toBeGreaterThanOrEqual(10);
    expect(description.length).toBeLessThanOrEqual(200);

    // No body at all after the closing `---`.
    const body = content.slice(match?.[0]?.length ?? content.length);
    expect(body.trim()).toBe('');
  });

  it('does not overwrite an existing `_about.md` (a real section may be curated)', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);
    const sectionDir = path.join(corpusRoot, path.basename(projectDir));
    await mkdir(sectionDir, { recursive: true });
    const aboutPath = path.join(sectionDir, '_about.md');
    const curated = '---\ndescription: "A hand-curated section description."\n---\n';
    await writeFile(aboutPath, curated, 'utf8');

    seedWikiSection(checkout, path.basename(projectDir));

    expect(await readFile(aboutPath, 'utf8')).toBe(curated);
  });

  /**
   * The regression this whole change guards against: the pre-cutover seeder
   * wrote a `<name>` row into `wiki/INDEX.md`, recreating the hand-maintained
   * index the cutover (galanov-and-co/gco-wiki#276) deletes. If that write path
   * ever comes back — directly, or via a helper resurrected from history — this
   * fails.
   */
  it('never writes wiki/INDEX.md', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const checkout = path.dirname(corpusRoot);

    seedWikiSection(checkout, path.basename(projectDir));
    seedWikiSection(checkout, path.basename(projectDir)); // idempotency re-run too

    expect(await exists(path.join(corpusRoot, 'INDEX.md'))).toBe(false);
  });
});

describe('seedProjectWiki', () => {
  it('seeds when a checkout is reachable', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const result = seedProjectWiki({
      targetDir: projectDir,
      name: path.basename(projectDir),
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
    });
    expect(result.seeded).toBe(false);
    expect(result.checkout).toBeNull();
    expect(result.instructions).toMatch(/git clone .*gco-wiki/);
  });

  it('seeds the GCO_WIKI_PATH checkout, not the walk-up one (gco-devkit#227)', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true); // walk-up corpus exists
    const envCheckout = await makeIsolatedCheckout();
    process.env['GCO_WIKI_PATH'] = envCheckout;

    const result = seedProjectWiki({
      targetDir: projectDir,
      name: path.basename(projectDir),
    });

    expect(result.seeded).toBe(true);
    expect(result.checkout).toBe(envCheckout);
    expect(result.docPath).toBe(
      path.join(envCheckout, 'wiki', 'my-proj', 'overview', 'overview.md'),
    );
    // The walk-up corpus is left completely untouched — the whole point of #227.
    expect(await exists(path.join(corpusRoot, 'my-proj'))).toBe(false);
  });

  it('refuses to seed anywhere when GCO_WIKI_PATH is set but unresolvable', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true); // walk-up corpus exists
    const bogus = path.join(tmpdir(), `cga-wiki-bogus-${Date.now()}`);
    process.env['GCO_WIKI_PATH'] = bogus;

    const result = seedProjectWiki({
      targetDir: projectDir,
      name: path.basename(projectDir),
    });

    expect(result.seeded).toBe(false);
    expect(result.checkout).toBeNull();
    expect(result.instructions).toBe(
      [
        `GCO_WIKI_PATH is set to ${bogus}, which is not a gco-wiki checkout`,
        '(no `wiki/` directory there) and is not a corpus directory itself — the',
        'wiki section was not seeded. Point it at a checkout holding `wiki/`, or at',
        'the `wiki/` directory itself, or unset it to search for a checkout beside',
        'the project.',
      ].join('\n'),
    );
    // Nothing fell through to the walk-up corpus.
    expect(await exists(path.join(corpusRoot, 'my-proj'))).toBe(false);
  });

  it('downgrades a seed write failure on a found checkout to a warning (never throws)', async () => {
    const { projectDir, corpusRoot } = await makeWorkspace(true);
    const name = path.basename(projectDir);
    // Make wiki/<name> a FILE so mkdir(wiki/<name>/overview) fails with ENOTDIR —
    // a stand-in for a read-only / EACCES checkout that is nonetheless found.
    await writeFile(path.join(corpusRoot, name), 'not a directory\n', 'utf8');

    let result: ReturnType<typeof seedProjectWiki> | undefined;
    expect(() => {
      result = seedProjectWiki({ targetDir: projectDir, name });
    }).not.toThrow();

    expect(result?.seeded).toBe(false);
    expect(result?.checkout).toBe(path.dirname(corpusRoot));
    expect(result?.instructions).toMatch(/could not seed/i);
  });
});
