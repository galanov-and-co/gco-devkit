/**
 * Guard for the wiring gco-devkit#590 turned on, and for the narrowing it brought.
 *
 * `vitest.config.ts` no longer runs vitest's default glob: it delegates to two
 * include-scoped projects. That buys the default config (`test:watch`, a bare
 * `vitest`) the integration budgets and costs it breadth — a filename matching neither project's glob is collected by
 * NOTHING, and vitest reports a project that collects nothing as PASSING
 * (measured on 4.1.11, whatever `passWithNoTests` says). So nothing in a vitest
 * run can raise that alarm; this test is what raises it.
 *
 * It fails when:
 *  - the `projects` delegation is removed or renamed (which restores #590);
 *  - a test file on disk matches this package's lint rule and no project glob;
 *  - `local/test-filename-pattern` starts admitting a shape no project collects.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import rootConfig from '../../vitest.config.js';
import integrationConfig from '../../vitest.integration.config.js';
import unitConfig from '../../vitest.unit.config.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The scoped configs, keyed by the `extends` specifier the root config uses. */
const SCOPED_CONFIGS: Record<string, { test?: { include?: string[] } }> = {
  './vitest.unit.config.ts': unitConfig,
  './vitest.integration.config.ts': integrationConfig,
};

interface Project {
  name: string;
  extends: string;
  include: string[];
}

/** The projects the root config declares, with each one's effective include globs. */
function declaredProjects(): Project[] {
  const projects = rootConfig.test?.projects;
  if (!Array.isArray(projects)) {
    throw new Error(
      'vitest.config.ts declares no `test.projects` array — the delegation that gives the default config the integration budgets is gone (gco-devkit#590)',
    );
  }
  return projects.map((entry, i) => {
    if (typeof entry !== 'object' || entry === null || !('extends' in entry)) {
      throw new Error(
        `vitest.config.ts project ${String(i)} is not an { extends, test } object: ${JSON.stringify(entry)}`,
      );
    }
    const extendsPath = (entry as { extends?: unknown }).extends;
    const test = (entry as { test?: { name?: unknown; include?: unknown } }).test;
    if (typeof extendsPath !== 'string' || typeof test?.name !== 'string') {
      throw new Error(
        `vitest.config.ts project ${String(i)} needs a string \`extends\` and a \`test.name\`: ${JSON.stringify(entry)}`,
      );
    }
    const include = Array.isArray(test.include)
      ? (test.include as string[])
      : SCOPED_CONFIGS[extendsPath]?.test?.include;
    if (include === undefined) {
      throw new Error(
        `project "${test.name}" extends ${extendsPath}, which this test does not know how to read an \`include\` from`,
      );
    }
    return { name: test.name, extends: extendsPath, include };
  });
}

/**
 * The filename suffixes a glob admits. Deliberately narrow: it accepts only the
 * `**\/*<suffix>` shape, with at most one brace group per suffix, and throws on
 * anything else rather than guessing — a glob this cannot reason about must fail
 * the guard loudly instead of being waved through as "matches nothing".
 */
function suffixes(glob: string): string[] {
  const body = /^\*\*\/\*([^*?[\]]+)$/.exec(glob)?.[1];
  if (body === undefined) {
    throw new Error(
      `this guard only understands globs shaped \`**/*<suffix>\`; got ${glob}. Teach it the new shape rather than deleting the assertion.`,
    );
  }
  const brace = /^([^{}]*)\{([^{}]+)\}([^{}]*)$/.exec(body);
  if (brace === null) {
    if (body.includes('{') || body.includes('}')) {
      throw new Error(`this guard understands at most one brace group per glob; got ${glob}`);
    }
    return [body];
  }
  const [, before = '', alternatives = '', after = ''] = brace;
  return alternatives.split(',').map((alt) => `${before}${alt}${after}`);
}

/** The filenames `local/test-filename-pattern` admits, read from the rule itself. */
function lintAdmittedNames(): string[] {
  const require = createRequire(import.meta.url);
  const rulePath = path.join(
    path.dirname(require.resolve('@galanov-and-co/eslint-rules/package.json')),
    'src/plugin/rules/test-filename-pattern.ts',
  );
  const source = fs.readFileSync(rulePath, 'utf8');
  const pattern = /const DEFAULT_PATTERN = '([^']+)'/.exec(source)?.[1];
  if (pattern === undefined) {
    throw new Error(`no DEFAULT_PATTERN found in ${rulePath}`);
  }
  const groups = [...pattern.matchAll(/\(([^)]+)\)/g)].map((m) => (m[1] ?? '').split('|'));
  if (groups.length !== 2) {
    throw new Error(
      `${rulePath} DEFAULT_PATTERN is no longer <infixes> + <extensions> (${pattern}); re-derive the shapes this guard checks`,
    );
  }
  const [infixes = [], extensions = []] = groups;
  return infixes.flatMap((infix) => extensions.map((ext) => `x.${infix}.test.${ext}`));
}

/** Every file under the package that the lint rule would accept as a test file. */
function testFilesOnDisk(pattern: RegExp): string[] {
  const skip = new Set(['node_modules', 'coverage', 'dist', '.git']);
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (pattern.test(entry.name)) found.push(path.relative(PACKAGE_ROOT, full));
    }
  };
  walk(PACKAGE_ROOT);
  return found.sort();
}

const LINT_PATTERN = /^.+\.(unit|integration|e2e|vrt)\.test\.(ts|js)$/;

/**
 * Anything a reader would call a test file, which is DELIBERATELY broader than
 * the lint rule: measured, this package's eslint config applies
 * `local/test-filename-pattern` to `src/__tests__/**\/*.ts` only, so a
 * `foo.integration.test.tsx` or `foo.test.js` is neither a lint error nor
 * collected by any project. This pattern is what makes such a file red here.
 */
const ANY_TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

function matchingProjects(filename: string, projects: Project[]): string[] {
  return projects
    .filter((project) =>
      project.include.flatMap(suffixes).some((suffix) => filename.endsWith(suffix)),
    )
    .map((project) => project.name);
}

describe('vitest.config.ts project wiring', () => {
  it('delegates to both scoped configs, so the default config carries their budgets', () => {
    const projects = declaredProjects();

    expect(projects.map((p) => `${p.name} -> ${p.extends}`)).toEqual([
      'unit -> ./vitest.unit.config.ts',
      'integration -> ./vitest.integration.config.ts',
    ]);
  });

  it('collects every filename the lint rule admits, in exactly one project', () => {
    const projects = declaredProjects();
    const names = lintAdmittedNames();

    // Non-vacuous: the four infixes × two extensions the rule declares today.
    expect(names).toHaveLength(8);
    expect(names).toContain('x.e2e.test.ts');
    expect(names).toContain('x.unit.test.js');

    const collectedBy = Object.fromEntries(
      names.map((name) => [name, matchingProjects(name, projects)]),
    );
    expect(collectedBy).toEqual({
      'x.unit.test.ts': ['unit'],
      'x.unit.test.js': ['unit'],
      'x.integration.test.ts': ['integration'],
      'x.integration.test.js': ['integration'],
      'x.e2e.test.ts': ['integration'],
      'x.e2e.test.js': ['integration'],
      'x.vrt.test.ts': ['integration'],
      'x.vrt.test.js': ['integration'],
    });
  });

  it('collects every test file on disk in exactly one project', () => {
    const projects = declaredProjects();
    const files = testFilesOnDisk(ANY_TEST_FILE);

    // Non-vacuous: this file, and one file of each scope that must keep running.
    expect(files.length).toBeGreaterThanOrEqual(13);
    // Every file found is one the lint rule would also accept — if this fails, the
    // orphan assertion below is what names the offender.
    expect(files.filter((file) => !LINT_PATTERN.test(path.basename(file)))).toEqual([]);
    expect(files).toContain('src/__tests__/vitest-project-globs.unit.test.ts');
    expect(files).toContain('src/__tests__/build-zero-spec.integration.test.ts');
    expect(files).toContain('src/__tests__/workers-strict-gen-fixture.integration.test.ts');

    const orphans = files.filter(
      (file) => matchingProjects(path.basename(file), projects).length !== 1,
    );
    expect(orphans).toEqual([]);
  });
});
