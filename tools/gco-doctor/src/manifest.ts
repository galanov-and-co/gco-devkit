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
 * Read a GCO project manifest from `<projectRoot>/.gco.spec.json` and
 * `<projectRoot>/package.json`. The spec is produced by `create-gco-app`, so
 * its shape is trusted; only light coercion is applied.
 */
export async function readManifest(projectRoot: string): Promise<ProjectManifest> {
  const specPath = path.join(projectRoot, '.gco.spec.json');
  const pkgPath = path.join(projectRoot, 'package.json');

  let specRaw: string;
  try {
    specRaw = await readFile(specPath, 'utf-8');
  } catch {
    throw new Error(`No .gco.spec.json found at ${specPath} — is this a GCO project?`);
  }
  const spec = JSON.parse(specRaw) as Record<string, unknown>;

  const pkg = JSON.parse(await readFile(pkgPath, 'utf-8')) as Record<string, unknown>;
  const name = typeof pkg['name'] === 'string' ? pkg['name'] : 'unknown';

  return {
    name,
    spec: {
      org: typeof spec['org'] === 'string' ? spec['org'] : '',
      domain: typeof spec['domain'] === 'string' ? spec['domain'] : '',
      components: (spec['components'] as Component[] | undefined) ?? [],
      databases: (spec['databases'] as DatabaseResource[] | undefined) ?? [],
    },
  };
}
