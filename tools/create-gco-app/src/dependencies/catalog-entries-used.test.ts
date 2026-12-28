import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * Every catalog entry has a consumer. The scaffold's `pnpm-workspace.yaml` carries the whole catalog, so a dead entry
 * is a version every product pins, audits and updates for nothing, and it can name a library the templates have left
 * (i18next, after the move to the shared message runtime). A consumer is a template manifest's `"<name>": "catalog:…"`
 * or a name in the website's `mode-packages.json`, which its mode switch installs as `catalog:` (the SSR adapter).
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.resolve(HERE, '../..');

const workspace = parse(readFileSync(path.join(TOOL, 'dependencies/pnpm/pnpm-workspace.yaml'), 'utf8')) as {
  catalog: Record<string, string>;
  catalogs?: Record<string, Record<string, string>>;
};

/** The text a consumer can sit in: templates and the tool's sources, never a test. */
function consumerText(): string {
  const roots = ['templates', 'src'].map((dir) => path.join(TOOL, dir));
  const texts: string[] = [];
  for (const root of roots) {
    for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
      const full = path.join(entry.parentPath, entry.name);
      if (!entry.isFile() || full.split(path.sep).includes('node_modules')) continue;
      if (/\.test\.ts$|\.(png|jpe?g|webp|ico|woff2?|ttf)$/.test(entry.name)) continue;
      texts.push(readFileSync(full, 'utf8'));
    }
  }
  return texts.join('\n');
}

const TEXT = consumerText();

/** The packages the website's mode switch installs, by mode. */
const MODE_PACKAGES = JSON.parse(
  readFileSync(path.join(TOOL, 'templates/components/website/scripts/mode-packages.json'), 'utf8'),
) as Record<string, string[]>;
const SWITCHED = new Set(Object.values(MODE_PACKAGES).flat());

function consumed(name: string, protocol: string): boolean {
  return TEXT.includes(`${JSON.stringify(name)}: "${protocol}"`) || (protocol === 'catalog:' && SWITCHED.has(name));
}

describe('catalog entries', () => {
  const groups: [string, Record<string, string>][] = [
    ['catalog:', workspace.catalog],
    ...Object.entries(workspace.catalogs ?? {}).map(
      ([name, entries]): [string, Record<string, string>] => [`catalog:${name}`, entries],
    ),
  ];

  it.each(groups)('every %s entry has a consumer', (protocol, entries) => {
    const names = Object.keys(entries);
    // Denominator: an empty group would pass vacuously.
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !consumed(name, protocol))).toEqual([]);
  });
});
