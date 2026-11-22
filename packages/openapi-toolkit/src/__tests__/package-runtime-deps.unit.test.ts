/**
 * Guards the packaging contract: everything the *shipped* code reaches for at
 * runtime must be a declared `dependency`, or a required `peerDependency` the
 * consumer declares itself (orval, gco-devkit#1232: every scaffold importer of this
 * package declares `orval: catalog:`).
 *
 * A consumer installs this package from the registry — it gets exactly the
 * files listed in `files:`, and node_modules holds exactly the `dependencies`,
 * plus each `peerDependency` resolved to the consumer's own copy.
 * Anything the shipped code imports, spawns, or is executed by that only lives
 * in `devDependencies` resolves inside this monorepo (hoisted) and explodes on
 * a consumer machine. That is invisible to a workspace install, so it is
 * asserted here instead.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { builtinModules } from 'node:module';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';

import { REDOCLY_PACKAGE, resolveRedoclyBin } from '../redocly.js';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');

interface Manifest {
  name: string;
  bin: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  devDependencies?: Record<string, string>;
}

const manifest = JSON.parse(
  fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'),
) as Manifest;

const dependencies = Object.keys(manifest.dependencies ?? {});
const peerDependencies = Object.keys(manifest.peerDependencies ?? {});
/** Peers pnpm installs for every consumer. An optional peer may be absent, so it cannot carry a shipped import. */
const requiredPeers = peerDependencies.filter(
  (name) => manifest.peerDependenciesMeta?.[name]?.optional !== true,
);
const devDependencies = manifest.devDependencies ?? {};

// Interpreters every machine already has; they are not npm packages.
const AMBIENT_INTERPRETERS = new Set(['node', 'sh', 'bash']);

// ---------------------------------------------------------------------------
// Shipped source discovery
// ---------------------------------------------------------------------------

/**
 * Every file a consumer can execute or import: the bin launchers, plus the
 * library sources they pull in. `src/__tests__/` is excluded from `files:` and
 * never runs on a consumer machine, so its vitest/hono/zod imports are dev-only.
 */
function shippedSourceFiles(): string[] {
  const files: string[] = [];

  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__') continue;
        walk(abs);
      } else if (/\.(ts|mjs|js)$/.test(entry.name)) {
        files.push(abs);
      }
    }
  };

  walk(path.join(PACKAGE_ROOT, 'bin'));
  walk(path.join(PACKAGE_ROOT, 'src'));
  return files.sort();
}

// ---------------------------------------------------------------------------
// Import extraction
// ---------------------------------------------------------------------------

/**
 * Module specifiers that survive to runtime. Parsed with the TypeScript AST
 * rather than matched with a regex: several shipped files *emit* import
 * statements inside template literals, and those are not imports of this
 * package. `import type` / `export type` are erased at compile time and need
 * nothing installed, so they are skipped.
 */
function runtimeSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );

  const specifiers: string[] = [];

  const record = (node: ts.Expression | undefined): void => {
    if (node !== undefined && ts.isStringLiteral(node)) {
      specifiers.push(node.text);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly !== true) {
      record(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
      record(node.moduleSpecifier);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if (isDynamicImport || isRequire) {
        record(node.arguments[0]);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(source);
  return specifiers;
}

/**
 * The npm package a specifier resolves to, or `null` when nothing has to be
 * installed for it: relative paths, node builtins, and self-references.
 */
function packageOf(specifier: string): string | null {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return null;
  if (specifier.startsWith('node:')) return null;
  if (builtinModules.includes(specifier)) return null;

  const segments = specifier.split('/');
  const name = specifier.startsWith('@')
    ? segments.slice(0, 2).join('/')
    : (segments[0] ?? specifier);

  return name === manifest.name ? null : name;
}

// ---------------------------------------------------------------------------
// Peer ranges
// ---------------------------------------------------------------------------

type Version = readonly [number, number, number];

function exactVersion(spec: string): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(spec);
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Whether an exact version satisfies a `||` union of `^MAJOR.MINOR.PATCH` members, the
 * shapes a published peer range takes. Any other member shape satisfies nothing.
 */
function satisfiesCaretUnion(version: Version, range: string): boolean {
  return range.split('||').some((member) => {
    const floor = exactVersion(member.trim().replace(/^\^/, ''));
    if (floor === null || !member.trim().startsWith('^')) return false;
    // A caret admits its first non-zero part's line: `^0.0.PATCH` only its own patch,
    // `^0.MINOR.PATCH` only its own minor, `^MAJOR.MINOR.PATCH` its own major.
    const fixed = floor[0] !== 0 ? 1 : floor[1] !== 0 ? 2 : 3;
    const sameLine = floor.slice(0, fixed).every((part, i) => version[i] === part);
    if (!sameLine) return false;
    for (let i = 0; i < 3; i++) {
      if (version[i] !== floor[i]) return (version[i] ?? 0) > (floor[i] ?? 0);
    }
    return true;
  });
}

/**
 * Each peer the package does not test against: one with no exact `devDependencies` pin,
 * or whose pin falls outside the published peer range.
 */
function untestedPeers(peers: Record<string, string>, devPins: Record<string, string>): string[] {
  return Object.entries(peers).flatMap(([name, range]) => {
    const pin = devPins[name];
    const version = pin === undefined ? null : exactVersion(pin);
    if (version === null) return [`${name}: no exact devDependencies pin (${pin ?? 'none'})`];
    return satisfiesCaretUnion(version, range) ? [] : [`${name}: ${pin} is outside ${range}`];
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('shipped runtime dependencies', () => {
  test('every package the shipped sources import is a dependency or a required peer', () => {
    const undeclared: string[] = [];

    for (const file of shippedSourceFiles()) {
      const relative = path.relative(PACKAGE_ROOT, file);
      for (const specifier of runtimeSpecifiers(file)) {
        const name = packageOf(specifier);
        if (name !== null && !dependencies.includes(name) && !requiredPeers.includes(name)) {
          undeclared.push(`${relative} imports "${name}"`);
        }
      }
    }

    expect([...new Set(undeclared)].sort()).toEqual([]);
  });

  test('every bin shebang interpreter is declared in dependencies', () => {
    const undeclared: string[] = [];

    for (const [name, binPath] of Object.entries(manifest.bin)) {
      const source = fs.readFileSync(path.join(PACKAGE_ROOT, binPath), 'utf8');
      const shebang = /^#!\/usr\/bin\/env\s+(\S+)/.exec(source);
      const interpreter = shebang?.[1];
      if (interpreter === undefined) continue;

      if (!AMBIENT_INTERPRETERS.has(interpreter) && !dependencies.includes(interpreter)) {
        undeclared.push(`bin "${name}" runs under "${interpreter}"`);
      }
    }

    expect(undeclared).toEqual([]);
  });

  test('the redocly CLI the toolkit shells out to is declared and resolvable', () => {
    expect(dependencies).toContain(REDOCLY_PACKAGE);
    expect(fs.existsSync(resolveRedoclyBin())).toBe(true);
  });

  test('declared dependencies and peers resolve from the package itself', () => {
    const require = createRequire(import.meta.url);

    for (const name of [...dependencies, ...peerDependencies]) {
      expect(() => require.resolve(`${name}/package.json`)).not.toThrow();
    }
  });
});

describe('peer dependencies', () => {
  test('every peer is tested at an exact devDependencies pin inside its published range', () => {
    expect(untestedPeers(manifest.peerDependencies ?? {}, devDependencies)).toEqual([]);
  });

  test('a pin outside the range, a range pin, or no pin fails the check', () => {
    expect(untestedPeers({ orval: '^8.46.0' }, { orval: '8.47.0' })).toEqual([]);
    expect(untestedPeers({ orval: '^8.46.0 || ^9.0.0' }, { orval: '9.1.0' })).toEqual([]);
    expect(untestedPeers({ orval: '^8.46.0' }, { orval: '8.45.9' })).toEqual([
      'orval: 8.45.9 is outside ^8.46.0',
    ]);
    expect(untestedPeers({ orval: '^8.46.0' }, { orval: '9.0.0' })).toEqual([
      'orval: 9.0.0 is outside ^8.46.0',
    ]);
    expect(untestedPeers({ orval: '^0.4.0' }, { orval: '0.5.0' })).toEqual([
      'orval: 0.5.0 is outside ^0.4.0',
    ]);
    expect(untestedPeers({ orval: '^0.0.3' }, { orval: '0.0.4' })).toEqual([
      'orval: 0.0.4 is outside ^0.0.3',
    ]);
    expect(untestedPeers({ orval: '^0.0.3' }, { orval: '0.0.3' })).toEqual([]);
    expect(untestedPeers({ orval: '^8.46.0' }, { orval: '^8.47.0' })).toEqual([
      'orval: no exact devDependencies pin (^8.47.0)',
    ]);
    expect(untestedPeers({ orval: '^8.46.0' }, {})).toEqual([
      'orval: no exact devDependencies pin (none)',
    ]);
  });
});
