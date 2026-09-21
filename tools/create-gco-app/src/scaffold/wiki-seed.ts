/**
 * Wiki-section seeding (Phase 5.4).
 *
 * Scaffolded projects are wiki-native: their knowledge lives in the centralized
 * `gco-wiki` corpus, not in a local `docs/` tree. When a `gco-wiki` checkout is
 * reachable at scaffold time (a sibling of the project under a shared workspace
 * root such as `~/Code/gco/`), we seed the project's section into that corpus so
 * agents have somewhere to write from day one:
 *
 *   - `<checkout>/wiki/<name>/overview/overview.md` — a minimal, validator-passing
 *     stub (valid frontmatter with a non-empty `description`, an H1, and a body —
 *     NOT a bare `.gitkeep`, which would trip the empty-category warning).
 *   - `<checkout>/wiki/<name>/_about.md` — the section-root structural marker
 *     (`portfolio/rules/documentation.md` §1: "every section carries an
 *     `_about.md` holding only a frontmatter `description`"). This is what marks
 *     `<name>` as a corpus section at all — there is no hand-maintained index file
 *     any more (the corpus dropped `wiki/INDEX.md`; see `wiki-mcp/src/lib/
 *     docs-scanner.ts`'s `ABOUT_FILENAME`, the reference implementation this
 *     mirrors).
 *
 * When no checkout is reachable we print clone instructions instead of failing —
 * seeding is a convenience, never a hard prerequisite.
 */

import fs from 'node:fs';
import path from 'node:path';

/** The seeded stub lives directly under the `overview` category (no scope dir). */
const STUB_FILENAME = 'overview.md';

/**
 * Structural marker for "this directory is a corpus section" — same filename and
 * shape (frontmatter-only, one `description`, no body) as `wiki-mcp/src/lib/
 * docs-scanner.ts`'s `ABOUT_FILENAME` and the validator rule that enforces it
 * (`content.about-has-body`, `structural.missing-about`).
 */
const ABOUT_FILENAME = '_about.md';

export interface SeedWikiOptions {
  /** Absolute path of the project being scaffolded. */
  targetDir: string;
  /** Project identity — becomes the wiki section name. */
  name: string;
}

export interface SeedWikiResult {
  /** Whether a wiki section was actually seeded. */
  seeded: boolean;
  /** The resolved `gco-wiki` checkout root, or null if none was reachable. */
  checkout: string | null;
  /** Absolute path of the seeded stub doc (when `seeded`). */
  docPath?: string;
  /** Setup instructions to surface when no checkout was reachable. */
  instructions?: string;
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * How a `gco-wiki` checkout was resolved — or why it was not.
 *
 * `env-rejected` is a distinct outcome from `none` on purpose: the operator
 * answered and the answer did not resolve. Collapsing the two would put the
 * seeder back where gco-devkit#227 found it, writing somewhere the caller did
 * not name without saying so.
 */
export type WikiCheckoutResolution =
  | { source: 'env'; checkout: string }
  | { source: 'walk-up'; checkout: string }
  | { source: 'env-rejected'; checkout: null; envPath: string }
  | { source: 'none'; checkout: null };

/**
 * Resolve a reachable `gco-wiki` checkout for the project at `targetDir`.
 *
 * Resolution order mirrors the MCP server's corpus-root resolution
 * (`portfolio/overview/ai/local-dev-mcp.md`) — the EXPLICIT answer first, then
 * implicit discovery, "with no silent fallback past either":
 *   1. `GCO_WIKI_PATH` — either the checkout root (contains `wiki/`) or the
 *      corpus dir (`.../wiki`) itself. An empty value is not an answer and is
 *      treated as unset. Set but unresolvable is REFUSED (`env-rejected`), never
 *      a fall-through to step 2: the server treats the same case as a startup
 *      error naming the bad path, and a seeder that silently wrote elsewhere
 *      instead is exactly the defect gco-devkit#227 reported.
 *   2. Workspace walk-up: from the project's parent dir upward, the first
 *      ancestor with a `gco-wiki/wiki/` corpus wins (the `~/Code/gco/` layout,
 *      where `gco-wiki` sits beside each project).
 *
 * Until gco-devkit#227 this ran walk-up first, citing the server as precedent.
 * The server does the opposite, so `GCO_WIKI_PATH` could not redirect the write.
 */
export function findWikiCheckout(targetDir: string): WikiCheckoutResolution {
  // 1. GCO_WIKI_PATH — the explicit answer, so it wins.
  const envPath = process.env['GCO_WIKI_PATH'];
  if (envPath !== undefined && envPath.length > 0) {
    const abs = path.resolve(envPath);
    if (isDir(path.join(abs, 'wiki'))) return { source: 'env', checkout: abs };
    if (path.basename(abs) === 'wiki' && isDir(abs)) {
      return { source: 'env', checkout: path.dirname(abs) };
    }
    return { source: 'env-rejected', checkout: null, envPath };
  }

  // 2. Walk up to the filesystem root looking for a sibling `gco-wiki` checkout.
  let dir = path.dirname(path.resolve(targetDir));
  for (;;) {
    const candidate = path.join(dir, 'gco-wiki');
    if (isDir(path.join(candidate, 'wiki'))) {
      return { source: 'walk-up', checkout: candidate };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return { source: 'none', checkout: null };
}

/** Render the validator-passing stub overview doc for a project section. */
function renderStubDoc(name: string): string {
  const description = `Overview of the ${name} project — architecture, components, and where its knowledge lives.`;
  return [
    '---',
    `description: ${JSON.stringify(description)}`,
    '---',
    '',
    `# ${name} Overview`,
    '',
    `Scaffolded by create-gco-app. This section holds the ${name} project's rules,`,
    'how-tos, and overviews. Add architecture notes, component maps, and domain',
    'knowledge here as the project grows.',
    '',
  ].join('\n');
}

/**
 * Render the section-root `_about.md`: frontmatter-only, one `description` field,
 * no body (`portfolio/rules/documentation.md` §1; enforced by the validator's
 * `content.about-has-body` / `structural.missing-about` checks). Mirrors the
 * shape of real corpus markers, e.g. `wiki/devkit/_about.md`.
 */
function renderAboutMarker(name: string): string {
  const description = `Project scaffolded by create-gco-app: the ${name} section of the GCO wiki corpus.`;
  return ['---', `description: ${JSON.stringify(description)}`, '---', ''].join('\n');
}

/**
 * Ensure the section root `<corpusRoot>/<name>/_about.md` exists — the
 * post-cutover marker that makes `<name>` a corpus section. Idempotent: never
 * overwrites an existing marker (a real section may already carry a curated
 * description).
 */
function seedAboutMarker(corpusRoot: string, name: string): void {
  const aboutPath = path.join(corpusRoot, name, ABOUT_FILENAME);
  if (!fs.existsSync(aboutPath)) {
    fs.writeFileSync(aboutPath, renderAboutMarker(name), 'utf8');
  }
}

/**
 * Seed the project's wiki section into `checkout` (a `gco-wiki` checkout root).
 * Writes the stub overview doc and the section's `_about.md` marker. Returns the
 * stub path.
 */
export function seedWikiSection(checkout: string, name: string): string {
  const corpusRoot = path.join(checkout, 'wiki');
  const overviewDir = path.join(corpusRoot, name, 'overview');
  fs.mkdirSync(overviewDir, { recursive: true });

  const docPath = path.join(overviewDir, STUB_FILENAME);
  if (!fs.existsSync(docPath)) {
    fs.writeFileSync(docPath, renderStubDoc(name), 'utf8');
  }

  seedAboutMarker(corpusRoot, name);
  return docPath;
}

/**
 * Refusal surfaced when `GCO_WIKI_PATH` is set but names neither a checkout
 * holding `wiki/` nor a corpus directory. It names the rejected path, because
 * the whole failure mode this replaces was the tool going somewhere else
 * without saying which path it ignored.
 */
export function wikiEnvPathRejection(envPath: string): string {
  return [
    `GCO_WIKI_PATH is set to ${envPath}, which is not a gco-wiki checkout`,
    '(no `wiki/` directory there) and is not a corpus directory itself — the',
    'wiki section was not seeded. Point it at a checkout holding `wiki/`, or at',
    'the `wiki/` directory itself, or unset it to search for a checkout beside',
    'the project.',
  ].join('\n');
}

/** Clone instructions surfaced when no `gco-wiki` checkout is reachable. */
export function wikiSetupInstructions(targetDir: string): string {
  const workspaceRoot = path.dirname(path.resolve(targetDir));
  return [
    'No `gco-wiki` checkout was found next to this project — the wiki section was',
    'not seeded. Clone the wiki beside the project so MCP tools and the on-disk',
    'fallback (`../gco-wiki/wiki/`) resolve:',
    '',
    `  git clone https://github.com/galanov-and-co/gco-wiki ${path.join(workspaceRoot, 'gco-wiki')}`,
    '',
    'Then create your project section under `gco-wiki/wiki/<name>/`.',
  ].join('\n');
}

/**
 * Resolve a `gco-wiki` checkout and seed the project's section, or produce setup
 * instructions when none is reachable. Never throws: a missing checkout yields
 * setup instructions, and a write failure on a FOUND checkout is downgraded to a
 * warning — seeding is a convenience, never a hard prerequisite, so it must not
 * abort a project that is already fully scaffolded.
 */
export function seedProjectWiki(options: SeedWikiOptions): SeedWikiResult {
  const resolution = findWikiCheckout(options.targetDir);
  if (resolution.source === 'env-rejected') {
    return {
      seeded: false,
      checkout: null,
      instructions: wikiEnvPathRejection(resolution.envPath),
    };
  }
  if (resolution.source === 'none') {
    return {
      seeded: false,
      checkout: null,
      instructions: wikiSetupInstructions(options.targetDir),
    };
  }
  const checkout = resolution.checkout;
  try {
    const docPath = seedWikiSection(checkout, options.name);
    return { seeded: true, checkout, docPath };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      seeded: false,
      checkout,
      instructions:
        `Found a gco-wiki checkout at ${checkout} but could not seed the wiki ` +
        `section (${reason}). Scaffolding completed successfully; create the ` +
        `section manually under ${path.join(checkout, 'wiki', options.name)}/ ` +
        `once the checkout is writable.`,
    };
  }
}
