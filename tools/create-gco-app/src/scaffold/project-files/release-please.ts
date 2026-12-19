import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import type { Component } from '../../engine/template.js';
import type { DatabaseResource } from '../../manifest/read.js';

/**
 * What release-please versions: a component, or a Postgres database package,
 * whose release publishes its migration image (`gco-release-upload-artifacts.yml`).
 */
export type ReleasedEntry = Pick<Component, 'type' | 'name' | 'path'> | DatabaseResource;

interface ReleasePleaseConfig {
  $schema?: string;
  packages?: Record<string, { 'release-type': string; component: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

type ReleasePleaseManifest = Record<string, string>;

function releaseTypeFor(type: ReleasedEntry['type']): string {
  return type === 'go' ? 'go' : 'node';
}

/**
 * Whether `updateReleasePlease` enrolls `entry` as a `node` package: one `scripts/release-deps.mjs` pins, so it
 * commits a `release-deps.txt`.
 */
export function releasesAsNodePackage(entry: ReleasedEntry): boolean {
  return releaseTypeFor(entry.type) === 'node';
}

function componentId(component: ReleasedEntry): string {
  // Uniform `<type>-<name>` across all component types. Component names are
  // unique across types now, so the prefix names the type rather than
  // disambiguating (worker:api + go:api once both produced "api"). A Postgres
  // database package is `postgres-<name>`, its image's name.
  return `${component.type}-${component.name}`;
}

/**
 * Each type's folders that hold only tests: no build or deploy reads them, so a commit that changes nothing else
 * releases nothing. release-please matches folder prefixes alone, so a Go service's `_test.go` files, beside the code
 * they test, cannot be listed, and a commit to them alone still releases.
 */
const TEST_FOLDERS: Partial<Record<ReleasedEntry['type'], readonly string[]>> = {
  website: ['tests'],
  worker: ['tests'],
  mobile: ['tests', '.maestro'],
};

/** The label release-please applies, and the `Issue Reference` check accepts. */
const BOT_LABEL = 'bot';

/**
 * Whether a comma-separated release-please `extra-label` includes the bot label, matched
 * trimmed and case-insensitively, as the `Issue Reference` check reads labels.
 */
function includesBotLabel(value: string): boolean {
  return value.split(',').some((label) => label.trim().toLowerCase() === BOT_LABEL);
}

/** What an owner-written `extra-label` lacking the bot label costs, or `null` if it has it. */
function releaseLabelWarning(value: unknown): string | null {
  const cost =
    'every release pull request in this repository will fail the required Issue Reference check.';
  const prefix = `release-please-config.json sets "extra-label": ${JSON.stringify(value)}`;
  if (typeof value !== 'string') {
    return `${prefix}, which is not a comma-separated string: ${cost} ` +
      `Set extra-label to a string that includes "${BOT_LABEL}".`;
  }
  if (includesBotLabel(value)) return null;
  return `${prefix}, which does not include "${BOT_LABEL}": ${cost} Add "${BOT_LABEL}" to extra-label.`;
}

/**
 * Add the component, or Postgres database package, to `release-please-config.json`, and give the config the `bot`
 * `extra-label` when it has none.
 *
 * Every scaffold ships the `Issue Reference` caller, which a release pull request passes
 * only by carrying `bot`. A value the owner wrote is never rewritten: when it lacks `bot`,
 * the returned string says so, for `add` to print. Returns `null` otherwise.
 */
export async function updateReleasePlease(
  projectRoot: string,
  component: ReleasedEntry,
): Promise<string | null> {

  const githubDir = path.join(projectRoot, '.github');
  const configPath = path.join(githubDir, 'release-please-config.json');

  await mkdir(githubDir, { recursive: true });

  let config: ReleasePleaseConfig = {
    packages: {},
  };

  if (existsSync(configPath)) {
    const content = await readFile(configPath, 'utf-8');
    config = JSON.parse(content) as ReleasePleaseConfig;
  }

  config.packages ??= {};

  let changed = !existsSync(configPath);
  let warning: string | null = null;
  if (config['extra-label'] === undefined) {
    config['extra-label'] = BOT_LABEL;
    changed = true;
  } else {
    warning = releaseLabelWarning(config['extra-label']);
  }

  // Don't add duplicates
  if (!config.packages[component.path]) {
    const testFolders = TEST_FOLDERS[component.type];
    config.packages[component.path] = {
      'release-type': releaseTypeFor(component.type),
      component: componentId(component),
      ...(testFolders && { 'exclude-paths': testFolders.map((folder) => `${component.path}/${folder}`) }),
    };
    changed = true;
  }

  if (changed) {
    await writeFile(configPath, JSON.stringify(config, null, 2) + '\n', 'utf-8');
  }
  return warning;
}

/**
 * Add the component's initial version to `.release-please-manifest.json`.
 */
export async function updateReleasePleaseManifest(
  projectRoot: string,
  component: ReleasedEntry,
): Promise<void> {

  const manifestPath = path.join(projectRoot, '.release-please-manifest.json');

  let manifest: ReleasePleaseManifest = {};

  if (existsSync(manifestPath)) {
    const content = await readFile(manifestPath, 'utf-8');
    manifest = JSON.parse(content) as ReleasePleaseManifest;
  }

  if (manifest[component.path] !== undefined) return;

  manifest[component.path] = '0.0.0';

  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
}
