import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';
import { assertManifestExpected, refuseUnexpectedProject } from './check.js';
import type { CheckOptions } from './check.js';
import { SPEC_FILENAME } from './find.js';

export type DatabaseType = 'd1' | 'postgres';

export interface DatabaseResource {
  type: DatabaseType;
  name: string;
  path: string;
  schemas: string[];
  /**
   * The table a D1 database journals its applied migrations in, set as `migrations_table` in every D1 block of its
   * package's and each bound Worker's `wrangler.toml`: `D1_MIGRATIONS_TABLE` for a new database. A database
   * recorded without it keeps wrangler's default, `d1_migrations`. A Postgres database records none.
   */
  migrationsTable?: string;
}

/** The journal table of a new D1 database: machinery tables are named `__<name>`. */
export const D1_MIGRATIONS_TABLE = '__d1_migrations';

/** The record of a new database: a D1 journals in `D1_MIGRATIONS_TABLE`. */
export function journalFor(type: DatabaseType): Pick<DatabaseResource, 'migrationsTable'> {
  return type === 'd1' ? { migrationsTable: D1_MIGRATIONS_TABLE } : {};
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
  /**
   * The name of the GitHub secret that holds the project's own Cloudflare token. The generated workflows deploy with
   * it; absent, they use the shared workflows' default.
   */
  cloudflareTokenSecret?: string;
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

/** A GitHub secret's name, since the generated workflows write it into an expression. */
function readTokenSecret(raw: unknown, specPath: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') throw new Error(`"cloudflareTokenSecret" in ${specPath} must be a string`);
  return requireSecretName(raw, `"cloudflareTokenSecret" in ${specPath}`);
}

/** `name`, refused when GitHub would take no secret of that name; `where` names its source in the refusal. */
export function requireSecretName(name: string, where: string): string {
  if (!/^(?!GITHUB_)[A-Z_][A-Z0-9_]*$/.test(name)) {
    throw new Error(`${where} must name a GitHub secret (capitals, digits and _); got "${name}".`);
  }
  return name;
}

/** The spec file's object, refused with its path when the file is not valid JSON or holds anything else. */
export async function readSpecObject(specPath: string): Promise<Record<string, unknown>> {
  const content = await readFile(specPath, 'utf-8');
  let spec: unknown;
  try {
    spec = JSON.parse(content);
  } catch (err) {
    throw new Error(`${specPath} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) {
    throw new Error(`${specPath} must hold a JSON object.`);
  }
  return spec as Record<string, unknown>;
}

async function parseSpec(projectRoot: string): Promise<{ specName: unknown; spec: GcoSpec }> {
  const specPath = path.join(projectRoot, SPEC_FILENAME);
  const spec = await readSpecObject(specPath);

  const org = spec['org'] as string | undefined;
  if (!org) {
    throw new Error(`"org" is required in ${specPath}`);
  }

  const domain = spec['domain'] as string | undefined;
  if (!domain) {
    throw new Error(`"domain" is required in ${specPath}`);
  }

  const i18n = readI18n(spec['i18n']);
  const cloudflareTokenSecret = readTokenSecret(spec['cloudflareTokenSecret'], specPath);
  const components = (spec['components'] as Component[] | undefined) ?? [];
  const databases = (spec['databases'] as DatabaseResource[] | undefined) ?? [];

  return {
    specName: spec['name'],
    spec: {
      org,
      domain,
      ...(i18n === undefined ? {} : { i18n }),
      ...(cloudflareTokenSecret === undefined ? {} : { cloudflareTokenSecret }),
      components,
      databases,
    },
  };
}

async function projectName(projectRoot: string, specName: unknown): Promise<string> {
  if (typeof specName === 'string' && specName.length > 0) return specName;
  const pkgPath = path.join(projectRoot, 'package.json');
  const pkgContent = await readFile(pkgPath, 'utf-8');
  const pkg = JSON.parse(pkgContent) as Record<string, unknown>;
  return (pkg['name'] as string | undefined) ?? '';
}

/**
 * Read the project manifest from `.gco.spec.json` — the single source of truth
 * for scaffold state and project identity (`name`). Falls back to
 * `package.json`'s `name` only when the spec predates the `name` field.
 * Refuses a manifest that breaks an expectation.
 */
export async function readManifest(projectRoot: string): Promise<ProjectManifest> {
  const { specName, spec } = await parseSpec(projectRoot);
  assertManifestExpected(spec.components, spec.databases);
  return { name: await projectName(projectRoot, specName), spec };
}

/** Read the manifest for a command about to act: one refusal names every manifest and structure mismatch. */
export async function readCheckedManifest(projectRoot: string, options: CheckOptions = {}): Promise<ProjectManifest> {
  const { specName, spec } = await parseSpec(projectRoot);
  await refuseUnexpectedProject(projectRoot, { spec }, options);
  return { name: await projectName(projectRoot, specName), spec };
}
