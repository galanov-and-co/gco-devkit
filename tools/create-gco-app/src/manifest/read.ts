import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';
import { SPEC_FILENAME } from './find.js';

export type DatabaseType = 'd1' | 'postgres';

export interface DatabaseResource {
  type: DatabaseType;
  name: string;
  path: string;
  schemas: string[];
}

export interface GcoSpec {
  org: string;
  domain: string;
  components: Component[];
  databases: DatabaseResource[];
}

export interface ProjectManifest {
  name: string;
  spec: GcoSpec;
}

/**
 * Read the project manifest: `.gco.spec.json` for scaffold state and
 * `package.json` for the project name.
 */
export async function readManifest(projectRoot: string): Promise<ProjectManifest> {
  const specPath = path.join(projectRoot, SPEC_FILENAME);
  const specContent = await readFile(specPath, 'utf-8');
  const spec = JSON.parse(specContent) as Record<string, unknown>;

  const org = spec['org'] as string | undefined;
  if (!org) {
    throw new Error(`"org" is required in ${specPath}`);
  }

  const domain = spec['domain'] as string | undefined;
  if (!domain) {
    throw new Error(`"domain" is required in ${specPath}`);
  }

  const components = (spec['components'] as Component[] | undefined) ?? [];
  const databases = (spec['databases'] as DatabaseResource[] | undefined) ?? [];

  const pkgPath = path.join(projectRoot, 'package.json');
  const pkgContent = await readFile(pkgPath, 'utf-8');
  const pkg = JSON.parse(pkgContent) as Record<string, unknown>;

  return {
    name: (pkg['name'] as string | undefined) ?? '',
    spec: { org, domain, components, databases },
  };
}
