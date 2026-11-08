/**
 * Shared library for run-codegen.ts — exported for unit testing.
 */

import fs from 'node:fs';
import path from 'node:path';

import { hasMakefileTarget } from './check-manifest-coverage-lib.js';
import { resolveConfigPath } from './config-parser.js';
import type { ComponentConfig } from './config-types.js';

export type { ComponentConfig };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Fully resolved component — all invocation fields are present.
 * `path` doubles as the display identifier in runner output.
 */
export interface Consumer {
  path: string;
  language: string;
  runner: string;
  target: string;
  check: string;
}

// ---------------------------------------------------------------------------
// Language defaults
// ---------------------------------------------------------------------------

const LANGUAGE_DEFAULTS: Record<string, { runner: string; target: string; check: string }> = {
  go: {
    runner: 'make',
    target: 'openapi-codegen',
    check: 'openapi-codegen-check',
  },
  ts: {
    runner: 'pnpm',
    target: 'openapi:codegen',
    check: 'openapi:codegen:check',
  },
};

// ---------------------------------------------------------------------------
// Language auto-detection
// ---------------------------------------------------------------------------

/**
 * Detect the language of a component from its directory contents.
 *
 * - Makefile only  → "go"
 * - package.json only → "ts"
 * - Both → throws (ambiguous — directory must contain exactly one)
 * - Neither → throws (undetectable — directory must contain exactly one)
 */
export function detectLanguage(componentAbsPath: string): string {
  const hasMakefile = fs.existsSync(path.join(componentAbsPath, 'Makefile'));
  const hasPackageJson = fs.existsSync(path.join(componentAbsPath, 'package.json'));

  if (hasMakefile && !hasPackageJson) return 'go';
  if (hasPackageJson && !hasMakefile) return 'ts';

  if (hasMakefile && hasPackageJson) {
    throw new Error(
      `Component at "${componentAbsPath}" has both a Makefile and a package.json — language is ambiguous. ` +
        `Directory must contain exactly one of Makefile (Go) or package.json (TypeScript).`,
    );
  }

  throw new Error(
    `Component at "${componentAbsPath}" has neither a Makefile nor a package.json — cannot detect language. ` +
      `Directory must contain exactly one of Makefile (Go) or package.json (TypeScript).`,
  );
}

// ---------------------------------------------------------------------------
// Component selection
// ---------------------------------------------------------------------------

/** The components the root runner regenerates, and why any bare entry could not be selected. */
export interface SelfCodegenSelection {
  components: ComponentConfig[];
  errors: string[];
}

/** Files that mark a directory as a Worker (wrangler's config formats). */
const WORKER_MARKERS = ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc'] as const;

/**
 * Select the components the root runner regenerates: every component with an
 * `api` block, plus every bare entry that declares its language's self-codegen
 * target. A bare entry with a target is a later Go service or Worker: it
 * implements its type's shared spec (`server.yaml` / `edge.yaml`) and its own
 * target generates from that spec, so a spec change must regenerate it too.
 *
 * A bare entry fails loudly, as an `api` component would, when its directory is
 * missing, or when it is a Go service (a Makefile) or a Worker (a wrangler
 * config) without its codegen target. Any other bare entry (a frontend, a
 * mobile app) only consumes, and is left to client codegen.
 */
export function selectSelfCodegenComponents(
  components: readonly ComponentConfig[],
  repoRoot: string,
): SelfCodegenSelection {
  const selected: ComponentConfig[] = [];
  const errors: string[] = [];
  for (const component of components) {
    if (component.api !== undefined) {
      selected.push(component);
      continue;
    }
    const verdict = judgeBareEntry(path.resolve(repoRoot, component.path));
    if (verdict.kind === 'generate') selected.push(component);
    else if (verdict.kind === 'broken') {
      errors.push(`Component "${component.name}" (${component.path}): ${verdict.missing}`);
    }
  }
  return { components: selected, errors };
}

type BareEntryVerdict =
  { kind: 'generate' } | { kind: 'consumer' } | { kind: 'broken'; missing: string };

function judgeBareEntry(dir: string): BareEntryVerdict {
  if (!fs.existsSync(dir)) return { kind: 'broken', missing: 'directory not found' };
  const goTarget = LANGUAGE_DEFAULTS['go']?.target ?? 'openapi-codegen';
  const tsTarget = LANGUAGE_DEFAULTS['ts']?.target ?? 'openapi:codegen';

  const makefilePath = path.join(dir, 'Makefile');
  if (fs.existsSync(makefilePath)) {
    return hasMakefileTarget(fs.readFileSync(makefilePath, 'utf8'), goTarget)
      ? { kind: 'generate' }
      : { kind: 'broken', missing: `Makefile is missing target "${goTarget}"` };
  }

  const pkgPath = path.join(dir, 'package.json');
  const scripts = readScripts(pkgPath);
  if (scripts?.[tsTarget]) return { kind: 'generate' };
  if (WORKER_MARKERS.some((marker) => fs.existsSync(path.join(dir, marker)))) {
    return {
      kind: 'broken',
      missing:
        scripts === undefined
          ? 'package.json is missing or not valid JSON'
          : `package.json is missing script "${tsTarget}"`,
    };
  }
  return { kind: 'consumer' };
}

function readScripts(pkgPath: string): Record<string, string> | undefined {
  if (!fs.existsSync(pkgPath)) return undefined;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, string>;
    };
    return pkg.scripts ?? {};
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Component resolution
// ---------------------------------------------------------------------------

/**
 * Resolve a ComponentConfig into a fully typed Consumer (with invocation
 * fields). Language is auto-detected from the component directory
 * (Makefile → go, package.json → ts).
 */
export function resolveComponent(component: ComponentConfig, repoRoot: string): Consumer {
  const componentAbsPath = path.resolve(repoRoot, component.path);
  const language = detectLanguage(componentAbsPath);
  const defaults = LANGUAGE_DEFAULTS[language];

  if (defaults === undefined) {
    throw new Error(
      `Component "${component.path}" has unknown language "${language}" with missing invocation fields. ` +
        `Use a known language (go, ts).`,
    );
  }

  return {
    path: component.path,
    language,
    runner: defaults.runner,
    target: defaults.target,
    check: defaults.check,
  };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Validate that each resolved consumer's codegen targets actually exist in
 * its service directory.
 *
 * - Go consumers: checks that Makefile contains both target and check targets
 * - TS consumers: checks that package.json scripts contain both target and check
 *
 * Returns an array of error messages (empty if all consumers are compliant).
 */
export function validateComponentCompliance(consumers: Consumer[], repoRoot: string): string[] {
  const errors: string[] = [];

  for (const consumer of consumers) {
    const consumerAbsPath = path.resolve(repoRoot, consumer.path);

    if (consumer.language === 'go') {
      const makefilePath = path.join(consumerAbsPath, 'Makefile');
      if (!fs.existsSync(makefilePath)) {
        errors.push(`Component "${consumer.path}": Makefile not found at ${makefilePath}`);
        continue;
      }
      const content = fs.readFileSync(makefilePath, 'utf8');
      if (!hasMakefileTarget(content, consumer.target)) {
        errors.push(
          `Component "${consumer.path}": Makefile is missing target "${consumer.target}"`,
        );
      }
      if (!hasMakefileTarget(content, consumer.check)) {
        errors.push(`Component "${consumer.path}": Makefile is missing target "${consumer.check}"`);
      }
    } else if (consumer.language === 'ts') {
      const pkgPath = path.join(consumerAbsPath, 'package.json');
      if (!fs.existsSync(pkgPath)) {
        errors.push(`Component "${consumer.path}": package.json not found at ${pkgPath}`);
        continue;
      }
      let pkg: { scripts?: Record<string, string> };
      try {
        pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
          scripts?: Record<string, string>;
        };
      } catch {
        errors.push(`Component "${consumer.path}": package.json is not valid JSON`);
        continue;
      }
      if (!pkg.scripts?.[consumer.target]) {
        errors.push(
          `Component "${consumer.path}": package.json is missing script "${consumer.target}"`,
        );
      }
      if (!pkg.scripts?.[consumer.check]) {
        errors.push(
          `Component "${consumer.path}": package.json is missing script "${consumer.check}"`,
        );
      }
    }
    // For non-go/ts languages: skip structural validation.
  }

  return errors;
}

// ---------------------------------------------------------------------------
// resolveConfigPath re-export (convenience for callers)
// ---------------------------------------------------------------------------

export { resolveConfigPath };
