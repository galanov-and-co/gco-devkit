import { getPseudoLocale } from '@galanov-and-co/i18n/registry';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** The repository root, the e2e workspace's parent. */
export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

/** A JSON file under the repository root. */
export function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8')) as T;
}

export interface Website {
  readonly name: string;
  /** The website's directory, relative to the repository root. */
  readonly dir: string;
  /** The path the website is served under: `/` when it is the only one, `/<name>/` otherwise. */
  readonly base: string;
  /** The site's name, `package.json`'s `config.PROJECT_NAME`: configuration, never a message. */
  readonly siteName: string;
}

interface Spec {
  readonly components?: readonly { type: string; name: string; path: string }[];
}

const declared = (readJson<Spec>('.gco.spec.json').components ?? []).filter(
  (component) => component.type === 'website',
);

/** Every website `.gco.spec.json` declares. */
export const WEBSITES: readonly Website[] = declared.map((component) => ({
  name: component.name,
  dir: component.path,
  base: declared.length === 1 ? '/' : `/${component.name}/`,
  siteName: readJson<{ config: { PROJECT_NAME: string } }>(
    path.join(component.path, 'package.json'),
  ).config.PROJECT_NAME,
}));

/** The languages a website ships, pseudo-locales left out (`i18n/resolved-sets.json`). */
export function shippedLanguages(website: Website): string[] {
  const sets = readJson<{ components: Record<string, { shipped?: string[] }> }>(
    'i18n/resolved-sets.json',
  );
  const shipped = sets.components[website.name]?.shipped;
  if (shipped === undefined)
    throw new Error(`i18n/resolved-sets.json lists no shipped languages for ${website.name}`);
  return shipped.filter((tag) => getPseudoLocale(tag) === undefined);
}
