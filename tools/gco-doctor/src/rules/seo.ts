import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

import type { Rule, RuleResult } from '../types.js';

/** Recursively grep files matching `globPattern` for a literal substring. */
async function grepInDir(
  dir: string,
  pattern: string,
  globPattern: RegExp,
): Promise<{ file: string; line: number }[]> {
  const hits: { file: string; line: number }[] = [];

  async function walk(current: string, relBase: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
      const absPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath, relPath);
      } else if (globPattern.test(entry.name)) {
        const content = await readFile(absPath, 'utf-8').catch(() => '');
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (lines[i]!.includes(pattern)) {
            hits.push({ file: relPath, line: i + 1 });
          }
        }
      }
    }
  }

  await walk(dir, '');
  return hits;
}

/** Flag placeholder SEO markers (meta description, theme color) in a website's own files. */
async function checkSeoReadiness(componentDir: string, resource: string): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  const srcDir = path.join(componentDir, 'src');
  const publicDir = path.join(componentDir, 'public');

  if (existsSync(srcDir)) {
    const descHits = await grepInDir(
      srcDir,
      DESCRIPTION_PLACEHOLDER,
      /\.(astro|tsx|ts|html)$/,
    );
    for (const hit of descHits) {
      results.push({
        resource,
        file: `src/${hit.file}`,
        line: hit.line,
        message: 'Meta description is placeholder',
        action: `Replace ${DESCRIPTION_PLACEHOLDER} with your site description`,
      });
    }
  }

  const webmanifestPath = path.join(publicDir, 'site.webmanifest');
  if (existsSync(webmanifestPath)) {
    const content = await readFile(webmanifestPath, 'utf-8');
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.includes('__PLACEHOLDER_THEME_COLOR__')) {
        results.push({
          resource,
          file: 'public/site.webmanifest',
          line: i + 1,
          message: 'Theme color is placeholder',
          action: 'Replace __PLACEHOLDER_THEME_COLOR__ with your brand color (e.g. #4f46e5)',
        });
        break;
      }
    }
  }

  return results;
}

const DESCRIPTION_PLACEHOLDER = '__PLACEHOLDER_SITE_DESCRIPTION__';

/** The product's English source catalog, where a website's meta description is a message. */
const SOURCE_CATALOG = 'i18n/en.json';

/** The key the template's home page reads its meta description from. */
const DESCRIPTION_KEY = 'seo.home.description';

/**
 * The translate command the actions print, in the form `gco-i18n`'s own messages print it: without a go-ahead and its
 * two caps, `translate` refuses before any call.
 */
const TRANSLATE = 'gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>';

/** Whether the text at `at` is the colon that follows a property name, after any whitespace. */
function colonFollows(content: string, at: number): boolean {
  return content.slice(at).trimStart().startsWith(':');
}

/** Where `name`, a quoted property name, stands from `from` on: its first or its last place, or -1. */
function propertyAt(content: string, name: string, from: number, which: 'first' | 'last'): number {
  let found = -1;
  for (let at = content.indexOf(name, from); at !== -1; at = content.indexOf(name, at + 1)) {
    if (!colonFollows(content, at + name.length)) continue;
    if (which === 'first') return at;
    found = at;
  }
  return found;
}

/**
 * The 1-based line of `field` in the entry of `key`, by a text search, not a parse: the last `"key"` that a colon
 * follows, then the first `"field"` after it that a colon follows. It is exact, and names the entry `JSON.parse`
 * keeps, for a catalog whose keys and fields are spelt without escapes, whose entries hold no nested object, and
 * where no key is named like a field. Otherwise the line may be another entry's, the key's, or 1.
 */
function lineOf(content: string, key: string, field: string): number {
  const name = JSON.stringify(key);
  const start = propertyAt(content, name, 0, 'last');
  if (start === -1) return 1;
  const fieldAt = propertyAt(content, `"${field}"`, start + name.length, 'first');
  return content.slice(0, fieldAt === -1 ? start : fieldAt).split('\n').length;
}

/**
 * The meta description in the English source catalog at the product root: the placeholder as the message of a key,
 * and a written description still flagged `"translate": false`. The second only warns while the site is being built, and
 * is an error where `GCO_DOCTOR_PRODUCTION` is `true`, as in the production deploy. A missing or malformed catalog
 * reports nothing here: the `i18n` rule reports it, through `gco-i18n preflight`.
 */
async function checkSourceCatalog(projectRoot: string): Promise<RuleResult[]> {
  const content = await readFile(path.join(projectRoot, SOURCE_CATALOG), 'utf-8').catch(() => '');
  let catalog: unknown;
  try {
    catalog = JSON.parse(content);
  } catch {
    return [];
  }
  if (typeof catalog !== 'object' || catalog === null || Array.isArray(catalog)) return [];
  const production = process.env['GCO_DOCTOR_PRODUCTION'] === 'true';
  const results: RuleResult[] = [];
  for (const [key, entry] of Object.entries(catalog as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { message, translate } = entry as { message?: unknown; translate?: unknown };
    // Trimmed, as the `src/` scan would find the token with a space beside it. Inside a sentence it is prose.
    if (typeof message === 'string' && message.trim() === DESCRIPTION_PLACEHOLDER) {
      results.push({
        resource: 'project',
        file: SOURCE_CATALOG,
        line: lineOf(content, key, 'message'),
        message: 'Meta description is placeholder',
        action: `Replace ${DESCRIPTION_PLACEHOLDER} with your site description and remove "translate": false from that key, then run ${TRANSLATE}`,
      });
    } else if (key === DESCRIPTION_KEY && translate === false) {
      results.push({
        resource: 'project',
        file: SOURCE_CATALOG,
        line: lineOf(content, key, 'translate'),
        severity: production ? 'error' : 'warn',
        message: `Meta description is copied into every language instead of translated${production ? '' : ': this will stop the production deploy'}`,
        action: `Remove "translate": false from ${DESCRIPTION_KEY} in ${SOURCE_CATALOG}, then run ${TRANSLATE}`,
      });
    }
  }
  return results;
}

export const seoRule: Rule = {
  name: 'seo',
  async run(projectRoot, manifest) {
    const results: RuleResult[] = [];
    if (manifest.spec.components.some((component) => component.type === 'website')) {
      results.push(...(await checkSourceCatalog(projectRoot)));
    }
    for (const component of manifest.spec.components) {
      if (component.type !== 'website') continue;
      const componentDir = path.join(projectRoot, component.path);
      results.push(...(await checkSeoReadiness(componentDir, component.path)));
    }
    return results;
  },
};
