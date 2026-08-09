import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type DatabaseType = 'd1' | 'postgres';

export interface Component {
  name: string;
  type: 'frontend' | 'worker' | 'go' | 'mobile';
  path: string;
}

export interface DatabaseResource {
  type: DatabaseType;
  name: string;
  path: string;
  schemas: string[];
}

/**
 * The project's locale declaration — the single source of truth the `i18n` rule
 * reconciles every derived surface against.
 *
 * `locales` is the declared list, in declaration order. It carries the market
 * locales and MAY carry one pseudo-locale, appended after the default
 * (`portfolio/rules/i18n.md` §1, which also bounds it: at most one, region `XA`,
 * `defaultLocale` `en`). It is NOT the list every surface derives from: a
 * surface a user, crawler or operating system sees derives from the user-facing
 * view, which drops the pseudo-locale. `defaultLocale` is a member of `locales`
 * but is not necessarily its first entry.
 */
export interface I18nConfig {
  defaultLocale: string;
  locales: string[];
}

/**
 * The MARKET-locale floor: one locale, `en`. It is what `readI18n` back-fills
 * into a manifest written before the i18n contract, and the base a scaffolded
 * declaration is built on — a fresh scaffold declares `['en', 'en-XA']`, which
 * is NOT this value. `isTemplateDefault` accepts both.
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
 * Exactly one tolerance, and it is load-bearing: a project scaffolded before the
 * i18n contract has NO `i18n` key, and the doctor must still be able to check
 * it, so an absent (or non-object) value reads as the single-locale default.
 *
 * A PRESENT block is reported as declared — never repaired. Backfilling an empty
 * `locales`, or dropping entries that are not non-empty strings, makes the very
 * defect the `i18n` rule exists to report unreachable: the rule can only see what
 * this function returns. Non-string entries are stringified rather than dropped
 * so the rule rejects them as malformed tags.
 *
 * This function is the twin of `create-gco-app`'s `normalizeI18n`. The two read
 * the same file and MUST agree — a divergence makes the scaffolder and the
 * doctor disagree about what a project declares.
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
 * Read a GCO project manifest from `<projectRoot>/.gco.spec.json` — the single
 * source of truth for project identity and scaffold state.
 *
 * `name` is the authoritative project identity (emitted by `create-gco-app`).
 * A missing/empty `name` is a hard error: it signals a spec that predates the
 * identity model or was hand-edited, which downstream rules cannot trust.
 */
export async function readManifest(projectRoot: string): Promise<ProjectManifest> {
  const specPath = path.join(projectRoot, '.gco.spec.json');

  let specRaw: string;
  try {
    specRaw = await readFile(specPath, 'utf-8');
  } catch {
    throw new Error(`No .gco.spec.json found at ${specPath} — is this a GCO project?`);
  }
  const spec = JSON.parse(specRaw) as Record<string, unknown>;

  const name = spec['name'];
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error(
      `"name" is required in ${specPath}. Add the project identity field ` +
        `(e.g. the project directory name) and re-run.`,
    );
  }

  return {
    name,
    spec: {
      org: typeof spec['org'] === 'string' ? spec['org'] : '',
      domain: typeof spec['domain'] === 'string' ? spec['domain'] : '',
      i18n: normalizeI18n(spec['i18n']),
      components: (spec['components'] as Component[] | undefined) ?? [],
      databases: (spec['databases'] as DatabaseResource[] | undefined) ?? [],
    },
  };
}
