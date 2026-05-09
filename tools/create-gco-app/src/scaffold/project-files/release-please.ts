import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import type { Component } from '../../engine/template.js';

interface ReleasePleaseConfig {
  $schema?: string;
  packages?: Record<string, { 'release-type': string; component: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

type ReleasePleaseManifest = Record<string, string>;

function releaseTypeFor(type: Component['type']): string {
  return type === 'backend' ? 'go' : 'node';
}

function componentId(component: Component): string {
  // frontend/main → frontend-main, cloudflare/workers/api → api
  const parts = component.path.split('/');
  return parts[parts.length - 1] ?? component.name;
}

/**
 * Add the component to `release-please-config.json`.
 * No-op for d1 (no release-please entry).
 */
export async function updateReleasePlease(
  projectRoot: string,
  component: Component,
): Promise<void> {
  // d1 components don't get a release-please entry
  if (component.type === 'd1') return;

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

  // Don't add duplicates
  if (config.packages[component.path]) return;

  config.packages[component.path] = {
    'release-type': releaseTypeFor(component.type),
    component: componentId(component),
  };

  await writeFile(configPath, JSON.stringify(config, null, 2) + '\n', 'utf-8');
}

/**
 * Add the component's initial version to `.release-please-manifest.json`.
 * No-op for d1.
 */
export async function updateReleasePleaseManifest(
  projectRoot: string,
  component: Component,
): Promise<void> {
  if (component.type === 'd1') return;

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
