import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';
import { SPEC_FILENAME } from './find.js';

export type DatabaseType = 'd1' | 'postgres';

export interface DatabaseResource {
  type: DatabaseType;
  name: string;
  path: string;
  schemas: string[];
}

/**
 * A project's locale declaration — the single source of truth every derived
 * surface (Astro's locale list, Expo's `supportedLocales`, the catalog
 * directories) is reconciled against by `gco-doctor`'s `i18n` rule.
 *
 * `locales` carries PRODUCTION locales only. A pseudo-locale is a dev-build
 * artifact and is never declared here.
 */
export interface I18nConfig {
  /** BCP 47 tag served when no locale is negotiated. A member of `locales`. */
  defaultLocale: string;
  /** BCP 47 tags the project ships, in declaration order. */
  locales: string[];
}

/**
 * The declaration every project scaffolds with. There is no i18n-less mode: a
 * single-locale project is the degenerate multi-locale one.
 */
export const DEFAULT_I18N: I18nConfig = { defaultLocale: 'en', locales: ['en'] };

export interface GcoSpec {
  org: string;
  domain: string;
  i18n: I18nConfig;
  components: Component[];
  databases: DatabaseResource[];
}

export interface ProjectManifest {
  name: string;
  spec: GcoSpec;
}

/**
 * Normalize a raw `i18n` value into a usable declaration.
 *
 * Tolerant by contract: every project scaffolded before the i18n block existed
 * has no `i18n` key, and `gco add` must keep working against those specs. An
 * absent, non-object, or empty value reads as the single-locale default rather
 * than throwing. Well-formedness of what IS declared is `gco-doctor`'s job —
 * this reader must never be the thing that blocks an `add`.
 */
function normalizeI18n(raw: unknown): I18nConfig {
  if (!raw || typeof raw !== 'object') {
    return { defaultLocale: DEFAULT_I18N.defaultLocale, locales: [...DEFAULT_I18N.locales] };
  }

  const record = raw as Record<string, unknown>;
  const rawLocales = record['locales'];
  const locales = Array.isArray(rawLocales)
    ? rawLocales.filter((l): l is string => typeof l === 'string' && l.length > 0)
    : [];

  const rawDefault = record['defaultLocale'];
  const defaultLocale =
    typeof rawDefault === 'string' && rawDefault.length > 0
      ? rawDefault
      : (locales[0] ?? DEFAULT_I18N.defaultLocale);

  return { defaultLocale, locales: locales.length > 0 ? locales : [defaultLocale] };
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

  const i18n = normalizeI18n(spec['i18n']);
  const components = (spec['components'] as Component[] | undefined) ?? [];
  const databases = (spec['databases'] as DatabaseResource[] | undefined) ?? [];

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
    spec: { org, domain, i18n, components, databases },
  };
}
