import { getPseudoLocale } from '@galanov-and-co/i18n/registry';
import type { Page } from '@playwright/test';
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
  /**
   * The path the website is served under: `/` when it has a `domain` of its own or is the only one on the project's
   * domain, `/<name>/` when it shares that domain with others.
   */
  readonly base: string;
  /**
   * The host the stack's Traefik serves it on when there are several, `<name>.localhost`, every path on it: `astro
   * dev` loads its client assets from the origin root. `undefined` for the only website, which owns `localhost`.
   */
  readonly host: string | undefined;
  /** The site's name, `package.json`'s `config.PROJECT_NAME`: configuration, never a message. */
  readonly siteName: string;
}

interface Spec {
  readonly domain?: string;
  readonly components?: readonly { type: string; name: string; path: string; domain?: string }[];
}

const spec = readJson<Spec>('.gco.spec.json');
const declared = (spec.components ?? []).filter((component) => component.type === 'website');

/** Whether a website serves on a host of its own: its `domain`, not the project's. */
const ownHost = (component: (typeof declared)[number]): boolean =>
  component.domain !== undefined && component.domain !== spec.domain;

/** The websites that share the project's domain. */
const sharing = declared.filter((component) => !ownHost(component)).length;

/** Every website `.gco.spec.json` declares. */
export const WEBSITES: readonly Website[] = declared.map((component) => ({
  name: component.name,
  dir: component.path,
  base: ownHost(component) || sharing === 1 ? '/' : `/${component.name}/`,
  host: declared.length === 1 ? undefined : `${component.name}.localhost`,
  siteName: readJson<{ config: { PROJECT_NAME: string } }>(
    path.join(component.path, 'package.json'),
  ).config.PROJECT_NAME,
}));

/** Whether the server renders the website's pages on request (`pnpm mode:ssr`), not the build (`pnpm mode:static`). */
export function serverRendered(website: Website): boolean {
  const mode = path.join(REPO_ROOT, website.dir, 'src', 'config', 'frontend-mode.ts');
  return readFileSync(mode, 'utf8').includes('ssr-workers');
}

/** The website `.gco.spec.json` declares as `name`. */
export function websiteNamed(name: string): Website {
  const website = WEBSITES.find((candidate) => candidate.name === name);
  if (website === undefined) throw new Error(`.gco.spec.json declares no website ${name}`);
  return website;
}

/**
 * The URL of `pathUnderBase` on `website`: relative to the config's `baseURL` for the only website, and on the
 * website's own host, at the stack's port, when there are several. Read at call time: global setup sets `BASE_URL`
 * after this module may have loaded, and a value that is no URL (a Vitest worker passes `/`) leaves `HOST_PORT`.
 */
export function websiteURL(website: Website, pathUnderBase = ''): string {
  const url = `${website.base}${pathUnderBase}`;
  if (website.host === undefined) return url;
  const stack =
    URL.parse(process.env['BASE_URL'] ?? '') ??
    new URL(`http://localhost:${process.env['HOST_PORT'] ?? '3000'}`);
  return `${stack.protocol}//${website.host}${stack.port === '' ? '' : `:${stack.port}`}${url}`;
}

/**
 * A JSON file at `pathname` on the origin the page is on, fetched by the page itself: with several websites that
 * origin is `<name>.localhost`, which the browser resolves itself and a request from Node leaves to the system
 * resolver. Call it once the page is on the website the file belongs to.
 */
export async function pageJson<T>(page: Page, pathname: string): Promise<T> {
  const result = await page.evaluate(async (target) => {
    const response = await fetch(target);
    return {
      status: response.status,
      body: response.ok ? ((await response.json()) as unknown) : null,
    };
  }, pathname);
  if (result.status !== 200)
    throw new Error(`GET ${pathname} on ${page.url()}: ${String(result.status)}`);
  return result.body as T;
}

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
