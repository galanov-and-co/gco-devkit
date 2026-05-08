import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';
import { SPEC_FILENAME } from './find.js';

export interface GcoSpec {
  version: string;
  org: string;
  domain: string;
  components: Component[];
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

  const version = (spec['version'] as string | undefined) ?? '0.0.1';
  const components = (spec['components'] as Component[] | undefined) ?? [];

  const pkgPath = path.join(projectRoot, 'package.json');
  const pkgContent = await readFile(pkgPath, 'utf-8');
  const pkg = JSON.parse(pkgContent) as Record<string, unknown>;

  return {
    name: (pkg['name'] as string | undefined) ?? '',
    spec: { version, org, domain, components },
  };
}
