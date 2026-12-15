/**
 * Proof-of-life acceptance test.
 *
 * This is the ONE end-to-end test that exercises the harness foundation. It is
 * deliberately small — later agents add the full per-check structure/build/run matrix on
 * top of these same helpers. Its job is to prove the foundation works:
 *
 *  - generate — the `full-stack` scenario into an isolated temp dir
 *    with the current devkit checkout linked (`generateViaCreate`).
 *  - structure — `docker compose config` PARSES and exposes exactly the
 *    expected service keys ("service keys present, not just valid YAML").
 *  - structure — the website Dockerfile has no dangling `COPY` source
 *    (a missing `COPY` source).
 *  - Capability gating — the Docker-dependent assertion `skip`s VISIBLY when
 *    Docker is unavailable, never silently passes.
 *  - Cleanup — the scenario temp dir is removed on success and failure.
 *
 * `full-stack` = website:main + worker:api + go:server + d1:main.
 */

import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertComposeServices,
  cleanupDir,
  dockerComposeConfig,
  findDanglingCopyRefs,
  generateViaCreate,
  getScenario,
  readJsonFile,
  requireCapabilities,
  scaffoldHas,
  type GeneratedScaffold,
} from '../harness/index.js';

/**
 * Service keys a clean `full-stack` compose.yaml must expose. Derived from the
 * scaffolder's compose assembly: `traefik` base + `<type>-<name>` per
 * component + the worker-scoped D1 chain. The scenario's single D1 makes
 * `worker:api`'s binding unambiguous, so that worker — and only that worker —
 * migrates it, against its own `wrangler-state-api` volume. There is no
 * top-level `d1-migrate-main` and no shared `migrate-ready`: that barrier is
 * postgres-only, and this scenario has no postgres.
 */
const EXPECTED_FULL_STACK_SERVICES = [
  'traefik',
  'website-main',
  'worker-api',
  'go-server',
  'worker-d1-migrate-api-main',
  'worker-d1-ready-api',
];

describe('acceptance proof-of-life — full-stack [structure]', () => {
  let scaffold: GeneratedScaffold;

  // Generate once for the whole describe block. Structural structure needs
  // no install and no lockfile, so generation is fast.
  beforeAll(async () => {
    scaffold = await generateViaCreate(getScenario('full-stack'), {
      generateLockfile: false,
    });
  });

  // Success-path cleanup; the global setup `afterAll` is the failure-path net.
  afterAll(async () => {
    if (scaffold) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  it('generates an isolated full-stack scaffold', async () => {
    // `scaffold.mode` and the directory name are values the harness ASSIGNED,
    // not observations of the tree — `generateViaCreate` returns the literal
    // `mode: 'create'` and names the dir from the slug it was handed. Asserting
    // them proved nothing: a harness routed through the add path while keeping
    // the label passed both, and the whole file stayed green.
    // The manifest is the marker of a complete scaffold.
    expect(await scaffoldHas(scaffold.projectDir, '.gco.spec.json')).toBe(true);
    expect(await scaffoldHas(scaffold.projectDir, 'compose.yaml')).toBe(true);
  });

  it('structure — wiki-native shape: name in manifest, no docs/ corpus', async () => {
    // Identity field is emitted and defaults to the project directory name.
    const spec = (await readJsonFile(scaffold.projectDir, '.gco.spec.json')) as {
      name?: unknown;
    };
    expect(typeof spec.name).toBe('string');
    expect(spec.name).toBe(path.basename(scaffold.projectDir));

    // Wiki-native: the old local docs corpus is gone.
    expect(await scaffoldHas(scaffold.projectDir, 'docs')).toBe(false);
    expect(await scaffoldHas(scaffold.projectDir, 'docs/INDEX.md')).toBe(false);
  });

  // The assistant-config block that stood here was a near-duplicate of
  // `src/create.integration.test.ts`'s "registers gco-wiki-mcp and the
  // ../gco-wiki writable roots across assistant configs", which runs in the
  // default `pnpm test`. Its one unique assertion — that the `gco-wiki-mcp`
  // entry's `args` actually launch `@galanov-and-co/gco-wiki-mcp` — was ported
  // there first and proven to fail on a wrong package name.

  it('structure — website Dockerfile has no dangling COPY source', async () => {
    const dangling = await findDanglingCopyRefs(
      scaffold.projectDir,
      'website/main/Dockerfile',
    );
    expect(
      dangling,
      `dangling COPY refs: ${dangling.map((d) => d.reference).join(', ')}`,
    ).toEqual([]);
  });

  it('structure — release-please excludes the test folders each component ships, and nothing else', async () => {
    const config = (await readJsonFile(scaffold.projectDir, '.github/release-please-config.json')) as {
      packages: Record<string, { 'exclude-paths'?: string[] }>;
    };
    const excluded = Object.entries(config.packages).flatMap(([component, entry]) =>
      (entry['exclude-paths'] ?? []).map((folder) => [component, folder]),
    );
    expect(excluded.sort()).toEqual([
      ['edge/workers/api', 'edge/workers/api/tests'],
      ['website/main', 'website/main/tests'],
    ]);
    // A folder the scaffold lacks would exclude nothing.
    for (const [, folder] of excluded) {
      expect(await scaffoldHas(scaffold.projectDir, folder!), folder).toBe(true);
    }
  });

  // Docker-gated: VISIBLE skip when Docker is unavailable.
  const dockerGate = requireCapabilities('docker');
  it.skipIf(dockerGate.skip)(
    `structure — docker compose config parses with expected service keys (${dockerGate.reason})`,
    async () => {
      const config = await dockerComposeConfig(scaffold.projectDir);
      // Assert expected service keys, not merely valid YAML.
      assertComposeServices(config, EXPECTED_FULL_STACK_SERVICES);
    },
  );
});
