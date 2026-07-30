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
 * reconciles every derived surface against. Production locales only; a
 * pseudo-locale is a dev-build artifact and is never declared here.
 */
export interface I18nConfig {
  defaultLocale: string;
  locales: string[];
}

/** The declaration every project scaffolds with. */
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
 * Tolerant, unlike `name`: a project scaffolded before the i18n contract has no
 * `i18n` key, and the doctor must still be able to check it. An absent or
 * malformed value reads as the single-locale default; the `i18n` rule is what
 * reports the surfaces that disagree with it.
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
