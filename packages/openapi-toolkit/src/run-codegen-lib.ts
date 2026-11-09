/**
 * Shared library for run-codegen.ts — exported for unit testing.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  hasMakefileTarget,
  isGoServicePath,
  isWorkerServicePath,
} from './check-manifest-coverage-lib.js';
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

interface LanguageDefaults {
  runner: string;
  target: string;
  check: string;
}

const KNOWN_LANGUAGE_DEFAULTS = {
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
} satisfies Record<'go' | 'ts', LanguageDefaults>;

const LANGUAGE_DEFAULTS: Record<string, LanguageDefaults | undefined> = KNOWN_LANGUAGE_DEFAULTS;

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

/** The type a bare entry's config `path` declares: Go at a Go service path, a Worker at a Worker path. */
function declaredServiceType(componentPath: string): 'go' | 'ts' | undefined {
  if (isGoServicePath(componentPath)) return 'go';
  if (isWorkerServicePath(componentPath)) return 'ts';
  return undefined;
}

/**
 * Select the components the root runner regenerates: every component with an `api` block, plus every bare entry
 * whose type, read from the config's declared path, is a Go service (`server/<name>` or `server/<group>/<name>`) or a
 * Worker (`edge/workers/<name>`). Such an entry is a later service: it implements its type's shared spec
 * (`server.yaml` / `edge.yaml`) and its own target generates from that spec, so a spec change must regenerate it too.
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
    const dir = path.resolve(repoRoot, component.path);
    const gaps = fs.existsSync(dir)
      ? codegenTargetGaps(dir, type, [KNOWN_LANGUAGE_DEFAULTS[type].target])
      : ['directory not found'];
    if (gaps.length === 0) selected.push(component);
    for (const gap of gaps)
      errors.push(`Component "${component.name}" (${component.path}): ${gap}`);
  }
  return { components: selected, errors };
}

/**
 * What a Go or TS component directory lacks to run the named targets: its Makefile or package.json, or each
 * target (Makefile) or script (package.json) it does not declare. Empty when it has them all.
 */
function codegenTargetGaps(dir: string, language: 'go' | 'ts', names: readonly string[]): string[] {
  if (language === 'go') {
    const makefilePath = path.join(dir, 'Makefile');
    if (!fs.existsSync(makefilePath)) return ['Makefile not found'];
    const content = fs.readFileSync(makefilePath, 'utf8');
    return names
      .filter((name) => !hasMakefileTarget(content, name))
      .map((name) => `Makefile is missing target "${name}"`);
  }
  const pkgPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) return ['package.json not found'];
  let scripts: Record<string, string>;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, string>;
    };
    scripts = pkg.scripts ?? {};
  } catch {
    return ['package.json is not valid JSON'];
  }
  return names
    .filter((name) => !scripts[name])
    .map((name) => `package.json is missing script "${name}"`);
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
    // For non-go/ts languages: skip structural validation.
    if (consumer.language !== 'go' && consumer.language !== 'ts') continue;
    const consumerAbsPath = path.resolve(repoRoot, consumer.path);
    for (const gap of codegenTargetGaps(consumerAbsPath, consumer.language, [
      consumer.target,
      consumer.check,
    ])) {
      errors.push(`Component "${consumer.path}": ${gap}`);
    }
  }

  return errors;
}

// ---------------------------------------------------------------------------
// resolveConfigPath re-export (convenience for callers)
// ---------------------------------------------------------------------------

export { resolveConfigPath };
