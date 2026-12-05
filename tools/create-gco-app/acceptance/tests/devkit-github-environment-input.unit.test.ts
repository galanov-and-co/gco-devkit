/**
 * UNIT — hub host plan steps 13.1b and 13.6(b) (`portfolio/rules/secrets.md` §7): a production-capable CI secret
 * moves from the organization to `prod` (and, for the Workers token, `stg`) environment copies in each repository that
 * reads it. GitHub reads an environment secret from the environment the reading job binds, so every `gco-*` reusable
 * job that reads one of those secrets binds a GitHub environment its caller names through the `github-environment`
 * input. The input is separate from any wrangler or EAS environment the reusable also takes, and its default keeps
 * the binding a caller had before it passed one.
 */

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const WORKFLOWS = path.join(DEVKIT_ROOT, '.github', 'workflows');
const read = (name: string) => readFileSync(path.join(WORKFLOWS, name), 'utf-8');

/** The production-capable organization secrets 13.1b and 13.6(b) move to environment copies. */
const MOVING = [
  'CLOUDFLARE__CI__WORKERS_RW_TOKEN',
  'EXPO__CI__RW_TOKEN',
  'GH__CI__RELEASE_PLEASE_RW_TOKEN',
  'GH__CI__RENOVATE_RW_TOKEN',
  'GH__CI__ORG_BOT_PRIVATE_KEY',
] as const;

/** Each reusable's `github-environment` default: the GitHub environment its reading jobs bound before the input. */
const DEFAULTS: Record<string, string> = {
  'gco-check-overrides.yml': '',
  'gco-issues-schema-verify.yml': '',
  'gco-mobile-deploy.yml': '',
  'gco-release.yml': '',
  'gco-website-deploy-production.yml': 'production',
  'gco-website-deploy-staging.yml': 'staging',
  'gco-workers-deploy.yml': '',
};

/** Each reusable's binding expression: the input alone, or the input falling back to the reusable's `environment`. */
const BINDINGS: Record<string, string> = {
  'gco-mobile-deploy.yml': '${{ inputs.github-environment || inputs.environment }}',
  'gco-workers-deploy.yml': '${{ inputs.github-environment || inputs.environment }}',
};
const binding = (file: string) => BINDINGS[file] ?? '${{ inputs.github-environment }}';

/** `gco-release-deploy-staging.yml` binds its `environment` input already, apart from its wrangler environment. */
const BOUND_BY_ENVIRONMENT = new Set(['gco-release-deploy-staging.yml']);

interface Job {
  environment?: unknown;
}
interface Input {
  required?: boolean;
  type?: string;
  default?: string;
}
interface Workflow {
  on: {
    workflow_call?: { inputs?: Record<string, Input> };
    workflow_dispatch?: { inputs?: Record<string, Input> } | null;
  };
  jobs: Record<string, Job>;
}

/** Each job's YAML text, cut at the next job key: a job reads a secret when its own text names it. */
function jobTexts(text: string): Record<string, string> {
  const body = text.slice(text.search(/^jobs:\s*$/m));
  const starts = [...body.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)];
  return Object.fromEntries(
    starts.map((match, i) => [
      match[1]!,
      body.slice(match.index, starts[i + 1]?.index ?? body.length),
    ]),
  );
}

/** A read by name, or `gco-workers-deploy.yml`'s read by the name its caller passes (the Workers token by default). */
const readsMoving = (jobText: string) =>
  MOVING.some((name) => jobText.includes(`secrets.${name}`)) || jobText.includes('secrets[inputs.');

/** The `gco-frontend-deploy-*` twins are left out: `devkit-website-frontend-pair.unit.test.ts` holds each equal to
 * its website reusable, which this file checks. */
const reusables = readdirSync(WORKFLOWS).filter(
  (f) => /^gco-.*\.yml$/.test(f) && !f.startsWith('gco-frontend-'),
);
/** Each job that reads a moving secret, with the environment it binds: what the binding cases hold to `binding`. */
function boundEnvironments(text: string): Record<string, unknown> {
  const jobs = (parseYaml(text) as Workflow).jobs;
  return Object.fromEntries(
    Object.entries(jobTexts(text))
      .filter(([, jobText]) => readsMoving(jobText))
      .map(([name]) => [name, jobs[name]?.environment]),
  );
}

const readers = reusables.filter((file) => Object.values(jobTexts(read(file))).some(readsMoving));

describe('every gco-* reusable job reading a moving secret binds the caller-named GitHub environment', () => {
  it('finds the readers, and names each one', () => {
    // A scan that found nothing would pass every assertion below.
    expect(readers.length).toBeGreaterThanOrEqual(7);
    expect(readers.filter((file) => !BOUND_BY_ENVIRONMENT.has(file)).sort()).toEqual(
      Object.keys(DEFAULTS).sort(),
    );
  });

  it.each(Object.entries(DEFAULTS))(
    '%s declares an optional string github-environment defaulting to %j',
    (file, d) => {
      const input = (parseYaml(read(file)) as Workflow).on.workflow_call?.inputs?.[
        'github-environment'
      ];
      expect(input).toMatchObject({ required: false, type: 'string', default: d });
    },
  );

  it.each(Object.keys(DEFAULTS))('%s binds it on every job that reads a moving secret', (file) => {
    const bound = boundEnvironments(read(file));
    expect(Object.keys(bound).length).toBeGreaterThan(0);
    for (const [name, environment] of Object.entries(bound))
      expect({ [name]: environment }).toEqual({ [name]: binding(file) });
  });

  it('gives a dispatched production deploy the same github-environment default', () => {
    const on = (parseYaml(read('gco-website-deploy-production.yml')) as Workflow).on;
    expect(on.workflow_dispatch?.inputs?.['github-environment']).toMatchObject({
      required: false,
      type: 'string',
      default: 'production',
    });
  });

  it('binds gco-release-deploy-staging.yml by its environment input, apart from its wrangler environment', () => {
    const bound = Object.values(boundEnvironments(read('gco-release-deploy-staging.yml')));
    // A file that stopped reading a moving secret would pass the check below vacuously.
    expect(bound.length).toBeGreaterThan(0);
    for (const environment of bound) expect(environment).toBe('${{ inputs.environment }}');
  });

  it('fails a reading job that binds a fixed environment', () => {
    const drifted = read('gco-website-deploy-staging.yml').replace(
      'environment: ${{ inputs.github-environment }}',
      'environment: staging',
    );
    const bound = Object.values(boundEnvironments(drifted));
    expect(bound.length).toBeGreaterThan(0);
    expect(
      bound.every((environment) => environment === binding('gco-website-deploy-staging.yml')),
    ).toBe(false);
  });
});
