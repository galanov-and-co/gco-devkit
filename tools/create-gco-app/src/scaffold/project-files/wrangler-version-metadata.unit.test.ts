/**
 * A host's `wrangler.toml` binds `CF_VERSION_METADATA` in every environment it deploys to: the scheduler stamps
 * a breaker trip with the version, and a wrangler env inherits no binding from the top level.
 */
import { parse } from 'smol-toml';
import { describe, expect, it } from 'vitest';

import { renderTemplate } from '../../engine/template.js';
import { fixtureContext } from '../../engine/template-fixture.js';
import { componentTemplateFiles } from '../layers.js';

interface VersionMetadataTables {
  version_metadata?: { binding?: string };
  env?: Record<string, { version_metadata?: { binding?: string } }>;
}

async function rendered(role: 'durable-object' | undefined): Promise<VersionMetadataTables> {
  const template = (await componentTemplateFiles('worker')).get('wrangler.toml.eta')!;
  const host = role === undefined ? {} : { role, classes: ['Tenant'] };
  return parse(await renderTemplate(template, { ...fixtureContext, bindings: [], ...host }));
}

describe('version metadata in wrangler.toml', () => {
  it('binds CF_VERSION_METADATA at the top level, in staging and in production for a host', async () => {
    const toml = await rendered('durable-object');
    expect(toml.version_metadata?.binding).toBe('CF_VERSION_METADATA');
    expect(toml.env?.['staging']?.version_metadata?.binding).toBe('CF_VERSION_METADATA');
    expect(toml.env?.['production']?.version_metadata?.binding).toBe('CF_VERSION_METADATA');
  });

  it('binds no version metadata in a worker that hosts no class', async () => {
    const toml = await rendered(undefined);
    expect(toml.version_metadata).toBeUndefined();
    expect(toml.env?.['staging']?.version_metadata).toBeUndefined();
    expect(toml.env?.['production']?.version_metadata).toBeUndefined();
  });
});
