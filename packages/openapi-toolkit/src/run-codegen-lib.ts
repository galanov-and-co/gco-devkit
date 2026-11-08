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

/**
 * The type a bare entry declares through its config `path`, by the scaffold's layout: a Go service at
 * `server/<name>`, a Worker at `edge/workers/<name>`. The config has no type field and the parser defines no id
 * prefix, so the path is the one declared signal every config carries. Files in the directory never decide it: a
 * frontend writes its own `wrangler.toml`.
 */
function declaredServiceType(componentPath: string): 'go' | 'ts' | undefined {
  const normalized = componentPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (/^server\/[^/]+$/.test(normalized)) return 'go';
  if (/^edge\/workers\/[^/]+$/.test(normalized)) return 'ts';
  return undefined;
}

/**
 * Select the components the root runner regenerates: every component with an `api` block, plus every bare entry
 * declared a Go service (`server/<name>`) or a Worker (`edge/workers/<name>`). Such an entry is a later service: it
 * implements its type's shared spec (`server.yaml` / `edge.yaml`) and its own target generates from that spec, so a
 * spec change must regenerate it too.
 *
 * A declared Go or Worker entry fails loudly, as an `api` component would, when its directory is missing or it lacks
 * its codegen target (the Makefile's `openapi-codegen`, the package.json script `openapi:codegen`). Every other bare
 * entry (a frontend, a mobile app, any other path) only consumes: it is not selected and raises no error, whatever
 * files its directory holds.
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
    const type = declaredServiceType(component.path);
    if (type === undefined) continue;
    const missing = missingCodegenTarget(path.resolve(repoRoot, component.path), type);
    if (missing === undefined) selected.push(component);
    else errors.push(`Component "${component.name}" (${component.path}): ${missing}`);
  }
  return { components: selected, errors };
}

/** What a declared Go or Worker directory lacks to run its codegen target, or undefined when it has it. */
function missingCodegenTarget(dir: string, type: 'go' | 'ts'): string | undefined {
  if (!fs.existsSync(dir)) return 'directory not found';
  const target =
    LANGUAGE_DEFAULTS[type]?.target ?? (type === 'go' ? 'openapi-codegen' : 'openapi:codegen');
  if (type === 'go') {
    const makefilePath = path.join(dir, 'Makefile');
    if (!fs.existsSync(makefilePath)) return 'Makefile not found';
    return hasMakefileTarget(fs.readFileSync(makefilePath, 'utf8'), target)
      ? undefined
      : `Makefile is missing target "${target}"`;
  }
  const scripts = readScripts(path.join(dir, 'package.json'));
  if (scripts === undefined) return 'package.json is missing or not valid JSON';
  return scripts[target] ? undefined : `package.json is missing script "${target}"`;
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
