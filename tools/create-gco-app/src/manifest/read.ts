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
 * `locales` MAY carry one pseudo-locale alongside the market locales, bounded by
 * `portfolio/rules/i18n.md` §1: at most one, region subtag `XA`, `defaultLocale` `en`,
 * and appended AFTER the default. Surfaces a user, crawler or operating system
 * sees derive from the user-facing view of this list, which drops it —
 * `pseudo-locale.ts` holds both the predicate and the bounds.
 */
export interface I18nConfig {
  /**
   * BCP 47 tag served when no locale is negotiated. A member of `locales`, but
   * not necessarily its first entry: `resolveLocaleFlags`'s both-flags path
   * returns the list in `--locale` order, so `--locale de --locale en
   * --default-locale en` declares `['de', 'en']` with the default at index 1.
   */
  defaultLocale: string;
  /** BCP 47 tags the project declares, in declaration order. */
  locales: string[];
}

/**
 * The MARKET-locale floor: one locale, `en`. There is no i18n-less mode — a
 * single-market project is the degenerate multi-market one.
 *
 * Two consumers, and the difference between them is why this is not simply "what
 * a scaffold declares":
 *
 *  - `readI18n` back-fills it into a manifest written before the i18n contract,
 *    which has no `i18n` block at all. Such a project has one catalog and no
 *    pseudo-locale machinery, so the back-fill must stay exactly this.
 *  - `resolveLocaleFlags` builds a SCAFFOLDED declaration on top of it, and that
 *    one also carries the pseudo-locale. A fresh scaffold therefore declares
 *    `['en', 'en-XA']`, which is not this value.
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
 * Normalize a raw `i18n` value into a declaration.
 *
 * Exactly one tolerance, and it is load-bearing: every project scaffolded before
 * the i18n block existed has NO `i18n` key, and `gco add` must keep working
 * against those specs, so an absent (or non-object) value reads as the
 * single-locale default rather than throwing.
 *
 * A PRESENT block is reported as declared — never repaired. Backfilling an empty
 * `locales`, or dropping entries that are not non-empty strings, hides the defect
 * from `gco-doctor`'s `i18n` rule, which is the only thing that can tell the
 * user about it; and because `write.ts` re-emits whatever this returns, the
 * repair is also written back over the user's block with no error and no diff
 * anyone is prompted to read. Non-string entries are stringified rather than
 * dropped: the rule rejects them as malformed tags, which is the report the user
 * needs, whereas a dropped entry is silence.
 */
function normalizeI18n(raw: unknown): I18nConfig {
  if (!raw || typeof raw !== 'object') {
    return { defaultLocale: DEFAULT_I18N.defaultLocale, locales: [...DEFAULT_I18N.locales] };
  }

  const record = raw as Record<string, unknown>;
  const rawLocales = record['locales'];
  const locales = Array.isArray(rawLocales)
    ? rawLocales.map((l) => (typeof l === 'string' ? l : String(l)))
    : [];

  const rawDefault = record['defaultLocale'];
  const defaultLocale = typeof rawDefault === 'string' ? rawDefault : '';

  return { defaultLocale, locales };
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
