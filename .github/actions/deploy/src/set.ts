/**
 * The app's whole set, read at the commit checked out (every image the app publishes).
 *
 * Every package in `.github/release-please-config.json` that publishes an image is in the set: each Go
 * service (a path holding `go.mod`) at `ghcr.io/<repository>/<component>`, and each Postgres database package
 * (`server/postgres/<db>`) at its migration image `ghcr.io/<repository>/postgres-<db>`, the names
 * `gco-release-upload-artifacts.yml` publishes them under. Each is taken at the version
 * `.release-please-manifest.json` holds, and its digest read from GHCR.
 *
 * A package whose release tag (`<component>-v<version>`) does not exist has had no release yet: the set is
 * incomplete and names it, and nothing deploys. A package whose release exists but whose image version GHCR no
 * longer holds is an error: that release cannot be deployed.
 *
 * Node builtins only; the registry and the API are reached through an injected `fetch`.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface Registry {
  /** The repository, `owner/name`, as GitHub spells it. */
  readonly repository: string;
  /** The job's `GITHUB_TOKEN`: `contents: read` for the tags, `packages: read` for the images. */
  readonly token: string;
  readonly userAgent: string;
  readonly fetch: Fetch;
  readonly apiUrl?: string;
  readonly registryUrl?: string;
}

/** One package that publishes an image. */
export interface SetPackage {
  readonly path: string;
  readonly component: string;
  readonly version: string;
  readonly kind: 'go' | 'postgres';
  /** The image without a tag, lower-case. */
  readonly image: string;
  readonly releaseTag: string;
}

export type DeploySet =
  | { readonly complete: true; readonly images: readonly string[]; readonly packages: readonly SetPackage[] }
  | { readonly complete: false; readonly waiting: readonly SetPackage[]; readonly packages: readonly SetPackage[] };

export class SetError extends Error {}

const POSTGRES_PATH = /^server\/postgres\/([^/]+)$/;

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch (cause) {
    throw new SetError(`cannot read ${path.basename(file)}: ${(cause as Error).message}`);
  }
}

/** The packages that publish an image, in path order, read from the checkout at `root`. */
export function setPackages(root: string, repository: string): SetPackage[] {
  const config = readJson(path.join(root, '.github/release-please-config.json')) as {
    packages?: Record<string, { component?: unknown }>;
  };
  const manifest = readJson(path.join(root, '.release-please-manifest.json')) as Record<string, unknown>;
  const lowerRepository = repository.toLowerCase();
  const packages: SetPackage[] = [];
  for (const [pkgPath, entry] of Object.entries(config.packages ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const postgres = POSTGRES_PATH.exec(pkgPath);
    const isGo = postgres === null && existsSync(path.join(root, pkgPath, 'go.mod'));
    if (postgres === null && !isGo) continue;
    const component = entry.component;
    if (typeof component !== 'string' || component === '') {
      throw new SetError(`release-please-config.json names no component for ${pkgPath}`);
    }
    const version = manifest[pkgPath];
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(version)) {
      throw new SetError(`.release-please-manifest.json holds no version for ${pkgPath}`);
    }
    packages.push({
      path: pkgPath,
      component,
      version,
      kind: postgres === null ? 'go' : 'postgres',
      image: `ghcr.io/${lowerRepository}/${postgres === null ? component : `postgres-${postgres[1] ?? ''}`}`.toLowerCase(),
      releaseTag: `${component}-v${version}`,
    });
  }
  return packages;
}

function apiHeaders(registry: Registry): Record<string, string> {
  return {
    Authorization: `Bearer ${registry.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': registry.userAgent,
  };
}

/** Whether the repository holds the tag. */
export async function tagExists(registry: Registry, tag: string): Promise<boolean> {
  const api = registry.apiUrl ?? 'https://api.github.com';
  const response = await registry.fetch(
    `${api}/repos/${registry.repository}/git/ref/tags/${encodeURIComponent(tag)}`,
    { headers: apiHeaders(registry) },
  );
  if (response.status === 404) return false;
  if (!response.ok) throw new SetError(`reading tag ${tag}: HTTP ${String(response.status)}`);
  return true;
}

/** Whether the repository holds a GitHub release for the tag. */
export async function releaseExists(registry: Registry, tag: string): Promise<boolean> {
  const api = registry.apiUrl ?? 'https://api.github.com';
  const response = await registry.fetch(
    `${api}/repos/${registry.repository}/releases/tags/${encodeURIComponent(tag)}`,
    { headers: apiHeaders(registry) },
  );
  if (response.status === 404) return false;
  if (!response.ok) throw new SetError(`reading release ${tag}: HTTP ${String(response.status)}`);
  return true;
}

const MANIFEST_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

/** The digest GHCR holds for `image:tag`, or undefined when it holds no such version. */
export async function imageDigest(registry: Registry, image: string, tag: string): Promise<string | undefined> {
  const base = registry.registryUrl ?? 'https://ghcr.io';
  const name = image.replace(/^ghcr\.io\//, '');
  const tokenResponse = await registry.fetch(
    `${base}/token?service=ghcr.io&scope=${encodeURIComponent(`repository:${name}:pull`)}`,
    {
      headers: {
        Authorization: `Basic ${Buffer.from(`x-access-token:${registry.token}`).toString('base64')}`,
        'User-Agent': registry.userAgent,
      },
    },
  );
  if (!tokenResponse.ok) throw new SetError(`GHCR refused a pull token for ${image}: HTTP ${String(tokenResponse.status)}`);
  const pull = ((await tokenResponse.json()) as { token?: unknown }).token;
  if (typeof pull !== 'string') throw new SetError(`GHCR answered no pull token for ${image}`);

  const response = await registry.fetch(`${base}/v2/${name}/manifests/${encodeURIComponent(tag)}`, {
    headers: { Authorization: `Bearer ${pull}`, Accept: MANIFEST_TYPES, 'User-Agent': registry.userAgent },
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new SetError(`reading ${image}:${tag} from GHCR: HTTP ${String(response.status)}`);
  const body = Buffer.from(await response.arrayBuffer());
  const computed = `sha256:${createHash('sha256').update(body).digest('hex')}`;
  const header = response.headers.get('docker-content-digest');
  if (header !== null && header !== computed) {
    throw new SetError(`GHCR's digest for ${image}:${tag} (${header}) is not its manifest's (${computed})`);
  }
  return computed;
}

/** The set at the checkout `root`: every image at its digest, or the packages still waiting for a release. */
export async function readSet(root: string, registry: Registry): Promise<DeploySet> {
  const packages = setPackages(root, registry.repository);
  if (packages.length === 0) {
    throw new SetError('release-please-config.json holds no Go service and no Postgres database package: nothing to deploy');
  }
  const waiting: SetPackage[] = [];
  for (const pkg of packages) {
    if (!(await tagExists(registry, pkg.releaseTag))) waiting.push(pkg);
  }
  if (waiting.length > 0) return { complete: false, waiting, packages };

  const images: string[] = [];
  for (const pkg of packages) {
    const digest = await imageDigest(registry, pkg.image, pkg.version);
    if (digest === undefined) {
      throw new SetError(
        `${pkg.component} ${pkg.version} was released (${pkg.releaseTag}), but GHCR no longer holds ${pkg.image}:${pkg.version}`,
      );
    }
    images.push(`${pkg.image}@${digest}`);
  }
  return { complete: true, images, packages };
}
