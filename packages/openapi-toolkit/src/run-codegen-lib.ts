/**
 * Shared library for run-codegen.ts — exported for unit testing.
 */

import fs from 'node:fs';
import path from 'node:path';

import { hasMakefileTarget } from './check-manifest-coverage-lib.js';
import { parseConfig, resolveConfigPath } from './config-parser.js';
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
// Component loading
// ---------------------------------------------------------------------------

/**
 * Load packages/openapi/config.yaml and return only components that have an
 * `api` block (i.e. components with a self-codegen target).
 *
 * Components without an `api` block (e.g. frontend) are consumers-only and
 * have no local self-codegen target — their client generation is handled
 * separately.
 *
 * @param configPath - Path to config.yaml (typically from resolveConfigPath()).
 * @param openapiDir - Directory containing OpenAPI spec files (defaults to
 *   directory containing configPath).
 */
export function loadComponents(configPath: string, openapiDir?: string): ComponentConfig[] {
  const config = parseConfig(configPath, openapiDir);
  return config.components.filter((c) => c.api !== undefined);
}

/**
 * Select the components the root runner regenerates: every component with an
 * `api` block, plus every bare component that declares its language's
 * self-codegen target. A bare entry is a later Go service or Worker: it
 * implements its type's shared spec (`server.yaml` / `edge.yaml`) and its own
 * target generates from that spec, so a spec change must regenerate it too.
 * Bare consumers without the target (frontend, mobile) are left to client
 * codegen.
 */
export function selectSelfCodegenComponents(
  components: readonly ComponentConfig[],
  repoRoot: string,
): ComponentConfig[] {
  return components.filter(
    (c) => c.api !== undefined || declaresSelfCodegen(path.resolve(repoRoot, c.path)),
  );
}

function declaresSelfCodegen(componentAbsPath: string): boolean {
  const makefilePath = path.join(componentAbsPath, 'Makefile');
  if (fs.existsSync(makefilePath)) {
    const target = LANGUAGE_DEFAULTS['go']?.target ?? '';
    if (hasMakefileTarget(fs.readFileSync(makefilePath, 'utf8'), target)) return true;
  }
  const pkgPath = path.join(componentAbsPath, 'package.json');
  if (!fs.existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, string>;
    };
    const script = LANGUAGE_DEFAULTS['ts']?.target ?? '';
    return Boolean(pkg.scripts?.[script]);
  } catch {
    return false;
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
