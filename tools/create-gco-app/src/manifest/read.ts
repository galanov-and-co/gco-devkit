import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';
import { assertManifestDatabases } from './bindings.js';
import { SPEC_FILENAME } from './find.js';

export type DatabaseType = 'd1' | 'postgres';

export interface DatabaseResource {
  type: DatabaseType;
  name: string;
  path: string;
  schemas: string[];
}

/**
 * The spec's `i18n` block as the project declares it (`devkit/how-to/sync-and-check-locales.md` §1): read raw and
 * written back unchanged. `gco-i18n` owns its meaning and refuses a malformed one, naming the field; the scaffolder
 * only asks whether it is of the `maxTier` shape the templates are built for (`requireMaxTierShape`).
 */
export type I18nBlock = Record<string, unknown>;

/** What `gco create` declares: English, and every Tier 0 and Tier 1 language beside it. */
export const DEFAULT_I18N: I18nBlock = { defaultLocale: 'en', maxTier: 1 };

export interface GcoSpec {
  org: string;
  domain: string;
  /** Absent in a spec written before the block existed; `add` of a localized component refuses that spec. */
  i18n?: I18nBlock;
  components: Component[];
  databases: DatabaseResource[];
}

export interface ProjectManifest {
  name: string;
  spec: GcoSpec;
}

/** The block as declared, or `undefined` when there is none to pass through. */
function readI18n(raw: unknown): I18nBlock | undefined {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as I18nBlock) : undefined;
}

/**
 * Read the project manifest from `.gco.spec.json` — the single source of truth
 * for scaffold state and project identity (`name`). Falls back to
 * `package.json`'s `name` only when the spec predates the `name` field.
 */
export async function readManifest(projectRoot: string): Promise<ProjectManifest> {
  const specPath = path.join(projectRoot, SPEC_FILENAME);
  const specContent = await readFile(specPath, 'utf-8');
  const spec = JSON.parse(specContent) as Record<string, unknown>;

  const org = spec['org'] as string | undefined;
  if (!org) {
    throw new Error(`"org" is required in ${specPath}`);
  }

  const domain = spec['domain'] as string | undefined;
  if (!domain) {
    throw new Error(`"domain" is required in ${specPath}`);
  }

  const i18n = readI18n(spec['i18n']);
  const components = (spec['components'] as Component[] | undefined) ?? [];
  const databases = (spec['databases'] as DatabaseResource[] | undefined) ?? [];
  assertManifestDatabases(components, databases);

  const specName = spec['name'];
  let name = typeof specName === 'string' && specName.length > 0 ? specName : '';
  if (name.length === 0) {
    const pkgPath = path.join(projectRoot, 'package.json');
    const pkgContent = await readFile(pkgPath, 'utf-8');
    const pkg = JSON.parse(pkgContent) as Record<string, unknown>;
    name = (pkg['name'] as string | undefined) ?? '';
  }

  return {
    name,
    spec: { org, domain, ...(i18n === undefined ? {} : { i18n }), components, databases },
  };
}
