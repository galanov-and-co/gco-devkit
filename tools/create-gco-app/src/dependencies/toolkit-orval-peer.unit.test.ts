import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Every template importer that declares `@galanov-and-co/openapi-toolkit` declares `orval: catalog:` beside it, in the
 * same Eta condition, in any dependency section (pnpm meets a peer from
 * the importer's `devDependencies` as from its `dependencies`).
 *
 * WHY. The toolkit takes orval as a peer (gco-devkit#1232). pnpm auto-installs an unmet peer at the newest mature
 * version in its range, and orval exact-pins about fifteen `@orval/*` siblings published minutes around it, so an
 * auto-installed orval can name a sibling still inside the 7-day gate and fail the install with
 * `ERR_PNPM_NO_MATURE_MATCHING_VERSION`. The catalog's exact orval is what closes that window, and it reaches only an
 * importer that declares orval itself. `add worker` and `add go` write the same pair into the root through
 * `updateRootPackageJson`; `add.integration.test.ts` holds that half.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES = path.resolve(HERE, '../../templates');
const TOOLKIT = '@galanov-and-co/openapi-toolkit';

interface Declaration {
  readonly name: string;
  readonly spec: string;
  readonly section: string;
  /** The enclosing Eta conditions, outermost first, joined; empty when unconditional. */
  readonly condition: string;
}

/**
 * Reads the dependency declarations of a `package.json.eta`, each with its section and the stack of Eta `if` blocks
 * around it. A tag whose code ends with `{` opens a block, one that starts with `}` closes the innermost, and one that
 * does both (`} else {`) replaces it; comment tags change nothing.
 */
function declarations(text: string): Declaration[] {
  const found: Declaration[] = [];
  const stack: string[] = [];
  let section = '';
  for (const raw of text.split('\n')) {
    let line = raw;
    // A line may open with a tag and carry output after it (`<% for (…) { %>    "quality:…"`).
    for (
      let tag = /^\s*<%[-_~]?\s*(.*?)\s*[-_~]?%>/.exec(line);
      tag !== null;
      tag = /^\s*<%[-_~]?\s*(.*?)\s*[-_~]?%>/.exec(line)
    ) {
      line = line.slice(tag[0].length);
      const code = (tag[1] ?? '').trim();
      if (code.startsWith('/*')) continue;
      if (code.startsWith('}')) {
        if (stack.length === 0) throw new Error(`unbalanced Eta block at: ${raw}`);
        stack.pop();
      }
      if (code.endsWith('{')) stack.push(code.replace(/^\}\s*/, ''));
    }
    if (line.trim() === '') continue;
    const opens = /^\s*"(\w*[dD]ependencies)":\s*\{/.exec(line);
    if (opens !== null) {
      section = opens[1] ?? '';
      continue;
    }
    if (/^\s*\}/.test(line)) {
      section = '';
      continue;
    }
    const entry = /^\s*"([^"]+)":\s*"([^"]*)"/.exec(line);
    if (entry !== null && section !== '') {
      found.push({
        name: entry[1] ?? '',
        spec: entry[2] ?? '',
        section,
        condition: stack.join(' && '),
      });
    }
  }
  if (stack.length !== 0) throw new Error(`unclosed Eta block: ${stack.join(' && ')}`);
  return found;
}

function manifests(): string[] {
  return readdirSync(TEMPLATES, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name === 'package.json.eta')
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

/** The offences in one manifest: each toolkit declaration with no `orval: catalog:` under its condition. */
function offences(file: string, text: string): string[] {
  const all = declarations(text);
  return all
    .filter((d) => d.name === TOOLKIT)
    .filter(
      (toolkit) =>
        !all.some(
          (d) => d.name === 'orval' && d.spec === 'catalog:' && d.condition === toolkit.condition,
        ),
    )
    .map(
      (toolkit) =>
        `${file}: ${toolkit.section} under "${toolkit.condition || 'always'}" has no orval: catalog:`,
    );
}

describe('template importers of openapi-toolkit declare orval', () => {
  const files = manifests();
  const importers = files.filter((file) =>
    declarations(readFileSync(file, 'utf8')).some((d) => d.name === TOOLKIT),
  );

  it('reads every importer the templates hold', () => {
    // Denominator, by name: a reader that finds nothing would pass the check below over zero files.
    expect(importers.map((file) => path.relative(TEMPLATES, file))).toEqual([
      'components/mobile/package.json.eta',
      'components/website/package.json.eta',
      'components/worker/base/package.json.eta',
      'root/package.json.eta',
      'root/packages/openapi/package.json.eta',
    ]);
  });

  it('declares orval: catalog: beside the toolkit, under its condition', () => {
    expect(
      importers.flatMap((file) =>
        offences(path.relative(TEMPLATES, file), readFileSync(file, 'utf8')),
      ),
    ).toEqual([]);
  });

  it('refuses a toolkit whose orval sits under another condition, is not the catalog entry, or is missing', () => {
    const under = (condition: string, body: string): string =>
      `<% if (${condition}) { -%>\n${body}<% } -%>\n`;
    const toolkit = `    "${TOOLKIT}": "catalog:",\n`;
    const orval = '    "orval": "catalog:",\n';
    const manifest = (deps: string, other = ''): string =>
      `{\n  "devDependencies": {\n${deps}  },\n  "dependencies": {\n${other}  }\n}\n`;

    expect(offences('ok', manifest(under('it.a', toolkit) + under('it.a', orval)))).toEqual([]);
    expect(offences('missing', manifest(under('it.a', toolkit)))).toHaveLength(1);
    expect(
      offences('other condition', manifest(under('it.a', toolkit) + under('it.b', orval))),
    ).toHaveLength(1);
    expect(offences('unconditional', manifest(under('it.a', toolkit) + orval))).toHaveLength(1);
    expect(offences('another section', manifest(toolkit, orval))).toEqual([]);
    expect(
      offences('not the catalog', manifest(toolkit + '    "orval": "^8.46.0",\n')),
    ).toHaveLength(1);
  });
});
