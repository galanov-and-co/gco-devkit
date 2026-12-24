import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'smol-toml';

import type { Component } from '../manifest.js';
import type { Rule, RuleResult } from '../types.js';

const BINDING = 'CF_VERSION_METADATA';

interface Level {
  version_metadata?: { binding?: unknown };
}

type Config = Level & { env?: Record<string, Level | undefined> };

async function checkHost(projectRoot: string, host: Component): Promise<RuleResult[]> {
  let config: Config;
  try {
    config = parse(await readFile(path.join(projectRoot, host.path, 'wrangler.toml'), 'utf-8'));
  } catch {
    return []; // a missing wrangler.toml, or one that is not TOML, is the deploy rule's to report
  }
  const levels: [label: string, table: string, level: Level | undefined][] = [
    ['The top level', '[version_metadata]', config],
    ['[env.staging]', '[env.staging.version_metadata]', config.env?.['staging']],
    ['[env.production]', '[env.production.version_metadata]', config.env?.['production']],
  ];
  return levels
    .filter(([, , level]) => level?.version_metadata?.binding !== BINDING)
    .map(([label, table]) => ({
      resource: host.path,
      file: 'wrangler.toml',
      message: `${label} does not bind ${BINDING}, which the scheduler of a Durable Object host reads its version from`,
      action: `Restore ${table} with binding = "${BINDING}" in the generated bindings region`,
    }));
}

/**
 * A Durable Object host, a worker of role `durable-object`, binds `CF_VERSION_METADATA` at the top level, in staging
 * and in production: its scheduler reads the deployed version from it, and a wrangler env inherits no binding from the
 * top level. create-gco-app writes the three tables, and an edit by hand can lose one with nothing else failing before
 * the deploy.
 *
 * A worker of another role that declares a class of its own does not run the scaffold's scheduler, so it is not asked.
 * Neither is a host with `deployments`, whose `wrangler.toml` is a template that is never deployed.
 */
export const versionMetadataRule: Rule = {
  name: 'version-metadata',
  async run(projectRoot, manifest) {
    const hosts = manifest.spec.components.filter(
      (c) => c.type === 'worker' && c.role === 'durable-object' && c.deployments === undefined,
    );
    return (await Promise.all(hosts.map((host) => checkHost(projectRoot, host)))).flat();
  },
};
