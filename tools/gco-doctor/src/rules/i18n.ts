import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Rule, RuleResult } from '../types.js';
import { DEFAULT_I18N } from '../manifest.js';
import type { Component, I18nConfig } from '../manifest.js';
import { canonicalizeLocaleTag } from '../i18n/locale-tag.js';
import { checkPseudoLocaleBounds } from '../i18n/pseudo-locale.js';

/**
 * i18n — reconcile every derived locale surface against the manifest.
 *
 * `.gco.spec.json`'s `i18n` block is the single source of truth. Astro's locale
 * list, Expo's `supportedLocales`, and the message-catalog directories are all
 * DERIVED from it, and nothing keeps them in step automatically: each is edited
 * by hand, in a different file, in a different syntax. This rule is what makes a
 * divergence visible instead of shipping as a market that half-works — a locale
 * declared but absent from `supportedLocales` produces an app the OS will never
 * offer in that language, and the failure is silent on every device that does
 * not speak it.
 *
 * One divergence is SANCTIONED, and `core/rules/i18n.md` §1 says so: a surface a
 * user, crawler or operating system sees derives from the block's USER-FACING
 * view — the declared list minus the pseudo-locale. Mobile ships no
 * pseudo-locale at all, so `supportedLocales` and the MOBILE catalog directory
 * must be reconciled against that narrower view rather than the whole list.
 * Astro's locale list and the FRONTEND catalog directory stay on the full
 * declared list, and that guarantee must not be spent while exempting mobile:
 * the catalog comparison is SHARED by both component types.
 *
 * That mobile exemption is NOT yet implemented — see the "Current devkit gap"
 * note in `core/rules/i18n.md` §3. Until it is, this rule reconciles every
 * surface against the full declared list, so a hand-declared pseudo-locale is
 * reported as a mobile divergence.
 *
 * Three surfaces, per component type:
 *
 *   1. `astro.config.ts` `i18n.locales` / `i18n.defaultLocale`  (frontend)
 *   2. `app.config.ts` expo-localization `supportedLocales`     (mobile)
 *   3. `messages/<tag>.json` catalog files                      (frontend + mobile)
 *
 * ## The unwired-surface carve-out
 *
 * A surface that carries NO locale configuration at all is reported only when
 * the manifest declares MORE THAN ONE locale. A single-locale project whose
 * surfaces are unconfigured is the scaffold's own starting state — emitting
 * those configs belongs to the i18n machinery, and flagging their absence here
 * would fail every fresh scaffold for a condition it cannot fix. The moment a
 * second locale is declared, an unwired surface is a promise the project cannot
 * keep, and it is reported.
 *
 * A surface that IS wired is always reconciled, single-locale or not.
 */

/** Catalog directory name, relative to a component root (see `add-a-locale`). */
const CATALOG_DIR = 'messages';

/** Component types that carry user-facing strings, and so carry catalogs. */
const CATALOG_COMPONENT_TYPES = new Set<Component['type']>(['frontend', 'mobile']);

// ─── Extraction ───────────────────────────────────────────────────────────────

/**
 * Slice the balanced `{ … }` block that follows the first match of `opener`.
 * Returns null when the key is absent — brace-counting rather than a regex,
 * because a nested object inside the block ends a lazy `[\s\S]*?` early.
 */
function sliceBalancedBlock(source: string, opener: RegExp): string | null {
  const match = opener.exec(source);
  if (!match) return null;

  const start = source.indexOf('{', match.index);
  if (start === -1) return null;

  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

/** Pull the quoted string entries out of a `<key>: [ … ]` array literal. */
function extractStringArray(source: string, key: string): string[] | null {
  const match = new RegExp(`\\b${key}\\s*:\\s*\\[([^\\]]*)\\]`).exec(source);
  if (!match) return null;
  const entries = [...match[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]!);
  // An empty literal is a real declaration. A non-literal expression such as
  // the generated `[...LOCALES]` must instead be resolved from its binding.
  return entries.length > 0 || match[1]!.trim() === '' ? entries : null;
}

/** Pull a string-array constant out of the generated locale data module. */
function extractStringArrayBinding(source: string | null, name: string): string[] | null {
  if (source === null) return null;
  const match = new RegExp(`\\b(?:export\\s+)?const\\s+${name}\\s*=\\s*\\[([^\\]]*)\\]`).exec(
    source,
  );
  if (!match) return null;
  return [...match[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((entry) => entry[1]!);
}

/** Pull a `<key>: '<value>'` string literal. */
function extractString(source: string, key: string): string | null {
  const match = new RegExp(`\\b${key}\\s*:\\s*['"]([^'"]+)['"]`).exec(source);
  return match ? match[1]! : null;
}

/** Pull a string constant out of the generated locale data module. */
function extractStringBinding(source: string | null, name: string): string | null {
  if (source === null) return null;
  const match = new RegExp(
    `\\b(?:export\\s+)?const\\s+${name}\\s*=\\s*['"]([^'"]+)['"]`,
  ).exec(source);
  return match ? match[1]! : null;
}

/** Pull an identifier assigned to an object key. */
function extractIdentifier(source: string, key: string): string | null {
  const match = new RegExp(`\\b${key}\\s*:\\s*(?:\\[\\s*\\.\\.\\.\\s*)?([A-Za-z_$][\\w$]*)`).exec(
    source,
  );
  return match ? match[1]! : null;
}

/** What one derived surface declares. `null` locales ⇒ the surface is unwired. */
interface DerivedLocales {
  locales: string[] | null;
  defaultLocale?: string | null;
}

/**
 * Astro's native i18n block: `i18n: { defaultLocale, locales }`.
 *
 * Phase 8 keeps the declaration in `src/i18n/locales.ts` and passes the
 * imported constants to Astro (`defaultLocale: DEFAULT_LOCALE`,
 * `locales: [...LOCALES]`). Resolve those data-only bindings without executing
 * project code; direct literals remain supported for hand-written configs.
 */
export function readAstroLocales(
  source: string,
  localeModuleSource: string | null = null,
): DerivedLocales {
  const block = sliceBalancedBlock(source, /\bi18n\s*:\s*\{/);
  if (!block) return { locales: null };

  const localeBinding = extractIdentifier(block, 'locales');
  const defaultBinding = extractIdentifier(block, 'defaultLocale');
  return {
    locales:
      extractStringArray(block, 'locales') ??
      (localeBinding === null
        ? null
        : extractStringArrayBinding(localeModuleSource, localeBinding)),
    defaultLocale:
      extractString(block, 'defaultLocale') ??
      (defaultBinding === null
        ? null
        : extractStringBinding(localeModuleSource, defaultBinding)),
  };
}

/** The expo-localization plugin's `supportedLocales`. */
export function readExpoLocales(source: string): DerivedLocales {
  const block = sliceBalancedBlock(source, /['"]expo-localization['"]\s*,\s*\{/);
  if (!block) return { locales: null };
  return { locales: extractStringArray(block, 'supportedLocales') };
}

/** Catalog tags = the `<tag>.json` basenames in a component's `messages/`. */
async function readCatalogLocales(componentDir: string): Promise<string[] | null> {
  const dir = path.join(componentDir, CATALOG_DIR);
  if (!existsSync(dir)) return null;
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.json'))
    .map((e) => e.name.slice(0, -'.json'.length));
}

// ─── Comparison ───────────────────────────────────────────────────────────────

interface SurfaceCheck {
  resource: string;
  /** Where the drift is fixed, relative to the project root. */
  file: string;
  /** Human name of the derived list, used in the messages. */
  label: string;
  derived: DerivedLocales;
  /** The remedy when the surface carries no locale configuration at all. */
  unwiredAction: string;
}

/**
 * Compare one derived surface against the declaration.
 * Reports each direction separately — a missing locale and an extra one are
 * different defects with different fixes.
 */
function compareSurface(declared: I18nConfig, check: SurfaceCheck): RuleResult[] {
  const results: RuleResult[] = [];
  const { resource, file, label, derived } = check;

  if (derived.locales === null) {
    // Suppress only when the declaration is exactly what the templates already
    // emit. `locales.length === 1` is NOT that test: a single non-`en` locale is
    // a real misconfiguration, not a not-yet-wired one — the templates emit
    // English pages, `lang`, and routing, so the project serves the wrong
    // language on every route while declaring it ships another. The user can act
    // on that today (wire it by hand, or fix the declaration), and a condition
    // the user can act on is a report, not noise.
    if (!isTemplateDefault(declared)) {
      results.push({
        resource,
        file,
        message: `${label} declares no locales, but .gco.spec.json declares ${declared.locales.join(', ')}`,
        action: check.unwiredAction,
      });
    }
    // Do NOT return before comparing the default. A surface can report a
    // `defaultLocale` without a `locales` array, and returning early leaves a
    // present-but-contradicting default unmentioned.
    results.push(...compareDefaultLocale(declared, check));
    return results;
  }

  const declaredSet = new Set(declared.locales);
  const derivedSet = new Set(derived.locales);

  const missing = declared.locales.filter((l) => !derivedSet.has(l));
  if (missing.length > 0) {
    results.push({
      resource,
      file,
      message: `${label} is missing declared locale(s): ${missing.join(', ')}`,
      action: `Add ${missing.join(', ')} to ${label}, or remove them from .gco.spec.json i18n.locales`,
    });
  }

  const extra = derived.locales.filter((l) => !declaredSet.has(l));
  if (extra.length > 0) {
    results.push({
      resource,
      file,
      message: `${label} declares undeclared locale(s): ${extra.join(', ')}`,
      action: `Remove ${extra.join(', ')} from ${label}, or declare them in .gco.spec.json i18n.locales`,
    });
  }

  results.push(...compareDefaultLocale(declared, check));

  return results;
}

/**
 * True when the declaration is byte-for-byte what a fresh scaffold emits. This
 * is the only condition under which an unwired surface is not worth reporting,
 * because it is the only condition under which the unwired state is *correct*.
 */
function isTemplateDefault(declared: I18nConfig): boolean {
  return (
    declared.defaultLocale === DEFAULT_I18N.defaultLocale &&
    declared.locales.length === DEFAULT_I18N.locales.length &&
    declared.locales.every((l, i) => l === DEFAULT_I18N.locales[i])
  );
}

/** Compare a surface's own default against the declaration, when it reports one. */
function compareDefaultLocale(declared: I18nConfig, check: SurfaceCheck): RuleResult[] {
  const { resource, file, label, derived } = check;
  if (derived.defaultLocale == null || derived.defaultLocale === declared.defaultLocale) {
    return [];
  }
  return [
    {
      resource,
      file,
      message: `${label} defaults to "${derived.defaultLocale}" but .gco.spec.json declares "${declared.defaultLocale}"`,
      action: `Set ${label} defaultLocale to "${declared.defaultLocale}"`,
    },
  ];
}

/** Read a file, or null when it does not exist / cannot be read. */
async function readIfPresent(filePath: string): Promise<string | null> {
  if (!existsSync(filePath)) return null;
  return readFile(filePath, 'utf-8').catch(() => null);
}

// ─── Declaration self-consistency ─────────────────────────────────────────────

/**
 * Report a tag that is not a well-formed, canonically-spelled BCP 47 locale.
 *
 * `create --locale` validates what it writes, so this covers the one path CLI
 * validation cannot: a hand-edited `.gco.spec.json`, which `add-a-locale`
 * instructs the user to produce. The definition is shared with the CLI
 * (`locale-tag.ts`) — a tag the CLI refuses must not be one the doctor accepts.
 *
 * A non-canonical spelling is reported too, and is not pedantry: every surface
 * is reconciled against the declared tag by exact string equality, so `pt-br`
 * against `messages/pt-BR.json` reports a missing locale AND an orphan, neither
 * of which names the spelling as the cause.
 */
function checkTag(tag: string, field: string): RuleResult | null {
  const canonical = canonicalizeLocaleTag(tag);

  if (canonical === null) {
    return {
      resource: 'project',
      file: '.gco.spec.json',
      message: `${field} "${tag}" is not a well-formed BCP 47 locale tag`,
      action: `Replace "${tag}" with a BCP 47 tag (e.g. "en", "de", "pt-BR")`,
    };
  }

  if (canonical !== tag) {
    return {
      resource: 'project',
      file: '.gco.spec.json',
      message: `${field} "${tag}" is not canonically spelled — the canonical form is "${canonical}"`,
      action: `Spell it "${canonical}" in .gco.spec.json, and in every surface derived from it`,
    };
  }

  return null;
}

/**
 * The declaration must be usable before anything is reconciled against it: an
 * unnegotiated request resolves to `defaultLocale`, so a default outside
 * `locales` routes every such request at a locale with no catalog.
 */
function checkDeclaration(declared: I18nConfig): RuleResult[] {
  const results: RuleResult[] = [];

  if (declared.locales.length === 0) {
    results.push({
      resource: 'project',
      file: '.gco.spec.json',
      message: 'i18n.locales is empty',
      action: 'Declare at least one BCP 47 locale in i18n.locales (e.g. ["en"])',
    });
    return results;
  }

  for (const locale of declared.locales) {
    const malformed = checkTag(locale, 'i18n.locales entry');
    if (malformed) results.push(malformed);
  }

  // Membership is only meaningful once the default is a tag at all — reporting
  // `"" is not in i18n.locales` on top of `"" is not well-formed` is one defect
  // told twice.
  const malformedDefault = checkTag(declared.defaultLocale, 'i18n.defaultLocale');
  if (malformedDefault) {
    results.push(malformedDefault);
    return results;
  }

  if (!declared.locales.includes(declared.defaultLocale)) {
    results.push({
      resource: 'project',
      file: '.gco.spec.json',
      message: `i18n.defaultLocale "${declared.defaultLocale}" is not in i18n.locales (${declared.locales.join(', ')})`,
      action: `Add "${declared.defaultLocale}" to i18n.locales, or point defaultLocale at one of them`,
    });
  }

  const seen = new Set<string>();
  for (const locale of declared.locales) {
    if (seen.has(locale)) {
      results.push({
        resource: 'project',
        file: '.gco.spec.json',
        message: `i18n.locales lists "${locale}" more than once`,
        action: `Remove the duplicate "${locale}" entry from i18n.locales`,
      });
    }
    seen.add(locale);
  }

  // `core/rules/i18n.md` §1 PERMITS a pseudo-locale here, bounded. This is the
  // only validator that reads a hand-edited `.gco.spec.json`, so it is the only
  // place those bounds are seen on a manifest the CLI never wrote — and a
  // declaration that escapes them is not cosmetic: a pseudo-locale listed before
  // the default makes every `en-*` header negotiate to mangled copy, and a
  // non-`en` default makes the fixed `en-XA` tag a locale of a language the
  // project does not ship.
  for (const violation of checkPseudoLocaleBounds(declared)) {
    results.push({
      resource: 'project',
      file: '.gco.spec.json',
      message: violation.message,
      action: violation.action,
    });
  }

  return results;
}

// ─── Rule ─────────────────────────────────────────────────────────────────────

export const i18nRule: Rule = {
  name: 'i18n',
  async run(projectRoot, manifest) {
    const declared = manifest.spec.i18n;
    const results: RuleResult[] = checkDeclaration(declared);

    // Nothing to reconcile a surface against. Every comparison below would name
    // the empty locale set in its message ("…but .gco.spec.json declares "),
    // burying the one defect the user has to fix under a report per surface.
    if (declared.locales.length === 0) return results;

    for (const component of manifest.spec.components) {
      const componentDir = path.join(projectRoot, component.path);

      if (component.type === 'frontend') {
        const source = await readIfPresent(path.join(componentDir, 'astro.config.ts'));
        if (source !== null) {
          const localeModuleSource = await readIfPresent(
            path.join(componentDir, 'src/i18n/locales.ts'),
          );
          results.push(
            ...compareSurface(declared, {
              resource: component.path,
              file: 'astro.config.ts',
              label: 'astro.config.ts i18n',
              derived: readAstroLocales(source, localeModuleSource),
              unwiredAction:
                'Add an `i18n: { defaultLocale, locales }` block to astro.config.ts matching .gco.spec.json',
            }),
          );
        }
      }

      if (component.type === 'mobile') {
        const source = await readIfPresent(path.join(componentDir, 'app.config.ts'));
        if (source !== null) {
          results.push(
            ...compareSurface(declared, {
              resource: component.path,
              file: 'app.config.ts',
              label: 'expo-localization supportedLocales',
              derived: readExpoLocales(source),
              unwiredAction:
                'Add the expo-localization plugin with `supportedLocales` matching .gco.spec.json',
            }),
          );
        }
      }

      if (CATALOG_COMPONENT_TYPES.has(component.type)) {
        results.push(
          ...compareSurface(declared, {
            resource: component.path,
            file: `${CATALOG_DIR}/`,
            label: `the ${CATALOG_DIR}/ catalog directory`,
            derived: { locales: await readCatalogLocales(componentDir) },
            unwiredAction: `Create ${CATALOG_DIR}/<tag>.json for every locale in .gco.spec.json i18n.locales`,
          }),
        );
      }
    }

    return results;
  },
};
