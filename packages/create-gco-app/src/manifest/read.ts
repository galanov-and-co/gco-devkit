import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';

export interface GcoScaffoldManifest {
  version: string;
  org: string;
  domain: string;
  components: Component[];
}

export interface ProjectManifest {
  name: string;
  gcoScaffold: GcoScaffoldManifest;
  /** Raw parsed package.json (to preserve all other fields on write) */
  raw: Record<string, unknown>;
}

/**
 * Read and parse the `gco-scaffold` manifest from `<projectRoot>/package.json`.
 */
export async function readManifest(projectRoot: string): Promise<ProjectManifest> {
  const pkgPath = path.join(projectRoot, 'package.json');
  const content = await readFile(pkgPath, 'utf-8');
  const pkg = JSON.parse(content) as Record<string, unknown>;

  const scaffold = pkg['gco-scaffold'] as Record<string, unknown> | undefined;

  if (!scaffold) {
    throw new Error(`No "gco-scaffold" field found in ${pkgPath}`);
  }

  const components = (scaffold['components'] as Component[] | undefined) ?? [];
  const version = (scaffold['version'] as string | undefined) ?? '0.0.1';

  const org = (scaffold['org'] as string | undefined) ?? '';
  if (!org) {
    throw new Error(`gco-scaffold.org is required in ${pkgPath}`);
  }

  const domain = (scaffold['domain'] as string | undefined) ?? '';
  if (!domain) {
    throw new Error(`gco-scaffold.domain is required in ${pkgPath}`);
  }

  return {
    name: (pkg['name'] as string | undefined) ?? '',
    gcoScaffold: { version, org, domain, components },
    raw: pkg,
  };
}
