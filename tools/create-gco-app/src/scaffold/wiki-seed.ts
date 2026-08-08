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
 *   - a `<name>` row in `<checkout>/wiki/INDEX.md`'s section map.
 *
 * When no checkout is reachable we print clone instructions instead of failing —
 * seeding is a convenience, never a hard prerequisite.
 */

import fs from 'node:fs';
import path from 'node:path';

/** The seeded stub lives directly under the `overview` category (no scope dir). */
const STUB_FILENAME = 'overview.md';

export interface SeedWikiOptions {
  /** Absolute path of the project being scaffolded. */
  targetDir: string;
  /** Project identity — becomes the wiki section name. */
  name: string;
  /** GitHub org, used to render the INDEX.md repository column. */
  org: string;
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
 * Resolve a reachable `gco-wiki` checkout for the project at `targetDir`.
 *
 * Resolution order mirrors the MCP server's `resolveCorpusRoot`
 * (`wiki-mcp/src/lib/docs-scanner.ts`) — walk-up FIRST, then `GCO_WIKI_PATH` —
 * so the seeder writes to the same checkout the server will read from:
 *   1. Workspace walk-up: from the project's parent dir upward, the first
 *      ancestor with a `gco-wiki/wiki/` corpus wins (the `~/Code/gco/` layout,
 *      where `gco-wiki` sits beside each project).
 *   2. `GCO_WIKI_PATH` — either the checkout root (contains `wiki/`) or the
 *      corpus dir (`.../wiki`) itself.
 *
 * Returns the checkout root (the dir that contains `wiki/`), or null.
 */
export function findWikiCheckout(targetDir: string): string | null {
  let dir = path.dirname(path.resolve(targetDir));
  // 1. Walk up to the filesystem root looking for a sibling `gco-wiki` checkout.
  for (;;) {
    const candidate = path.join(dir, 'gco-wiki');
    if (isDir(path.join(candidate, 'wiki'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  // 2. GCO_WIKI_PATH fallback.
  const envPath = process.env['GCO_WIKI_PATH'];
  if (envPath && envPath.length > 0) {
    const abs = path.resolve(envPath);
    if (isDir(path.join(abs, 'wiki'))) return abs;
    if (path.basename(abs) === 'wiki' && isDir(abs)) return path.dirname(abs);
  }

  return null;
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

/** The heading and table header every emitter below writes — one definition, so the
 *  create-from-scratch branch and the append fallback cannot drift apart. */
const SECTIONS_HEADING = '## Sections';
const TABLE_HEADER = ['| Section | What it is | Repository |', '|---------|------------|------------|'];

/** A markdown alignment row (`|---|:--:|`) — table shape, never a body row. */
const SEPARATOR_ROW = /^\|[\s:|-]+\|$/;

/** A plausible section-directory name; anything else is not looked up on disk. */
const SECTION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * First body cell of a contiguous table block: the leading cell of the first row
 * that is neither the header row nor an alignment row, stripped of backticks.
 * Returns null when the block has no body row or the cell is unusable.
 */
function firstBodyCell(block: string[]): string | null {
  const rows = block.filter((l) => !SEPARATOR_ROW.test(l.trim()));
  if (rows.length < 2) return null; // header only — no body to read
  const cell = (rows[1] ?? '').trim().split('|')[1]?.trim().replace(/`/g, '').trim() ?? '';
  return SECTION_NAME.test(cell) ? cell : null;
}

/**
 * Structural anchor for the section map: scan every table in `lines` and return
 * the line index of the last row of the first one whose first body cell names a
 * directory sitting beside `INDEX.md` (`<corpus>/portfolio/`, `<corpus>/devkit/`,
 * …). Returns -1 when no table qualifies.
 */
function findSectionTableByStructure(lines: string[], indexPath: string): number {
  const corpusRoot = path.dirname(indexPath);
  const blocks: number[][] = [];
  let current: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if ((lines[i] ?? '').trimStart().startsWith('|')) current.push(i);
    else if (current.length > 0) {
      blocks.push(current);
      current = [];
    }
  }
  if (current.length > 0) blocks.push(current);

  for (const block of blocks) {
    const cell = firstBodyCell(block.map((i) => lines[i] ?? ''));
    if (cell !== null && isDir(path.join(corpusRoot, cell))) {
      return block[block.length - 1] ?? -1;
    }
  }
  return -1;
}

/**
 * Insert (or ensure) a `<name>` row in the wiki `INDEX.md` section map. Idempotent:
 * a row for `name` is added at most once. When no section table can be located,
 * appends a fresh `## Sections` table — never a bullet list: the fallback's own
 * output has to be re-parseable by the next run, or a second project appends a
 * second heading instead of a row.
 *
 * The heading is matched as `Sections|Members`. The corpus renamed it to
 * `## Sections` when it merged its shared-standards section into `portfolio/`
 * (gco-wiki `208446a`) — `portfolio` is a section that is not a member — but a
 * published CLI runs against whatever checkout is on disk, which may still be
 * the older shape. Matching both is the only form that inserts correctly into
 * either.
 *
 * The heading is prose, so a further rename would re-arm that failure — and a
 * published CLI has no `update` command, so an installed copy keeps running
 * against whatever checkout is on disk. Hence a second, structural anchor: when
 * the heading locates no table, `findSectionTableByStructure` scans the file's
 * tables and takes the first whose first body cell names a directory that exists
 * beside `INDEX.md` — i.e. a real corpus section. That resolves the ambiguity of
 * matching on table shape alone (several tables, only one is the section map):
 * a candidate qualifies on the filesystem, not on its column titles. The scan
 * runs only where the heading path would otherwise have appended a new block, so
 * it can only turn a would-be append into a correct insert.
 */
function updateIndex(indexPath: string, name: string, org: string): void {
  const repo = `https://github.com/${org}/${name}`;
  const rowCell = `\`${name}\``;
  const newRow = `| ${rowCell} | Project scaffolded by create-gco-app. | ${repo} |`;

  if (!fs.existsSync(indexPath)) {
    const content = [
      '# GCO Wiki — Portfolio Map',
      '',
      SECTIONS_HEADING,
      '',
      ...TABLE_HEADER,
      newRow,
      '',
    ].join('\n');
    fs.writeFileSync(indexPath, content, 'utf8');
    return;
  }

  const raw = fs.readFileSync(indexPath, 'utf8');
  const lines = raw.split('\n');

  // Already present? (a table row or bullet referencing the section) — no-op.
  const alreadyListed = lines.some(
    (l) => l.includes(rowCell) && (l.trimStart().startsWith('|') || l.trimStart().startsWith('-')),
  );
  if (alreadyListed) return;

  const sectionsIdx = lines.findIndex((l) => /^#{1,6}\s+(sections|members)\b/i.test(l.trim()));

  if (sectionsIdx !== -1) {
    // Find the table body under that heading and append after its last
    // contiguous `|` row.
    let firstTableRow = -1;
    let lastTableRow = -1;
    for (let i = sectionsIdx + 1; i < lines.length; i++) {
      const trimmed = (lines[i] ?? '').trimStart();
      if (trimmed.startsWith('|')) {
        if (firstTableRow === -1) firstTableRow = i;
        lastTableRow = i;
      } else if (firstTableRow !== -1 && trimmed.length === 0) {
        // blank line after the table ends the block
        if (lastTableRow !== -1) break;
      } else if (trimmed.startsWith('#')) {
        break;
      }
    }
    if (lastTableRow !== -1) {
      lines.splice(lastTableRow + 1, 0, newRow);
      fs.writeFileSync(indexPath, lines.join('\n'), 'utf8');
      return;
    }
  }

  // The heading located no table — try the structural anchor before appending.
  const structuralLastRow = findSectionTableByStructure(lines, indexPath);
  if (structuralLastRow !== -1) {
    lines.splice(structuralLastRow + 1, 0, newRow);
    fs.writeFileSync(indexPath, lines.join('\n'), 'utf8');
    return;
  }

  // No section table found — append a fresh Sections block. It carries the table
  // header, not a bullet, so the next run finds a table under this heading and
  // inserts a row into it rather than appending a second heading.
  const suffix = raw.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(
    indexPath,
    `${raw}${suffix}\n${SECTIONS_HEADING}\n\n${TABLE_HEADER.join('\n')}\n${newRow}\n`,
    'utf8',
  );
}

/**
 * Seed the project's wiki section into `checkout` (a `gco-wiki` checkout root).
 * Writes the stub overview doc and updates `INDEX.md`. Returns the stub path.
 */
export function seedWikiSection(checkout: string, name: string, org: string): string {
  const corpusRoot = path.join(checkout, 'wiki');
  const overviewDir = path.join(corpusRoot, name, 'overview');
  fs.mkdirSync(overviewDir, { recursive: true });

  const docPath = path.join(overviewDir, STUB_FILENAME);
  if (!fs.existsSync(docPath)) {
    fs.writeFileSync(docPath, renderStubDoc(name), 'utf8');
  }

  updateIndex(path.join(corpusRoot, 'INDEX.md'), name, org);
  return docPath;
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
  const checkout = findWikiCheckout(options.targetDir);
  if (!checkout) {
    return {
      seeded: false,
      checkout: null,
      instructions: wikiSetupInstructions(options.targetDir),
    };
  }
  try {
    const docPath = seedWikiSection(checkout, options.name, options.org);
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
