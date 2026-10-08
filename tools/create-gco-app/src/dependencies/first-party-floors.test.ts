import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * The first-party floors the templates depend on. A scaffold resolves `catalog:` from the published registry, never
 * from this checkout, so a template that uses a release's feature needs a floor at that release: below it, a fresh
 * scaffold can install a tool that refuses the template's own command.
 */
const REQUIRED: readonly { name: string; floor: string; because: string; source: string }[] = [
  {
    name: '@galanov-and-co/i18n-cli',
    floor: '4.2.0',
    because: '`gco-i18n sync` writes `src/i18n/catalog.ts` from 4.2.0, the module the Worker imports `catalogFor` from',
    source: 'tools/i18n-cli/package.json',
  },
  {
    name: '@galanov-and-co/gco-doctor',
    floor: '3.4.0',
    because: 'its i18n rule recognises `@galanov-and-co/i18n-cli`, the only name the templates declare (PD-121)',
    source: 'tools/gco-doctor/package.json',
  },
  {
    name: '@galanov-and-co/i18n',
    floor: '3.1.0',
    because: 'it exports `@galanov-and-co/i18n/workers/lean` from 3.1.0, which that module names for a Tier 0 Worker',
    source: 'packages/i18n/package.json',
  },
];

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.resolve(HERE, '../..');
const REPO = path.resolve(TOOL, '../..');

const catalog = (
  parse(readFileSync(path.join(TOOL, 'dependencies/pnpm/pnpm-workspace.yaml'), 'utf8')) as {
    catalog: Record<string, string>;
  }
).catalog;

function parts(version: string): number[] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`not a plain version: ${version}`);
  return match.slice(1).map(Number);
}

function compare(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

describe('first-party catalog floors', () => {
  it.each(REQUIRED)('$name is at or above $floor: $because', ({ name, floor, source }) => {
    const spec = catalog[name];
    expect(spec, `${name} in the catalog`).toMatch(/^\^\d+\.\d+\.\d+$/);
    const declared = spec!.slice(1);
    expect(compare(declared, floor), `${name} ${spec} admits releases below ${floor}`).toBeGreaterThanOrEqual(0);

    // A floor above this checkout's version names a release that does not exist yet.
    const { version } = JSON.parse(readFileSync(path.join(REPO, source), 'utf8')) as { version: string };
    expect(compare(declared, version), `${name} ${spec} is above ${source}'s ${version}`).toBeLessThanOrEqual(0);
  });
});
