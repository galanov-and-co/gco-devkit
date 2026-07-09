/**
 * Proof-of-life acceptance test (execution plan §6 Part 2).
 *
 * This is the ONE end-to-end test that exercises the harness foundation. It is
 * deliberately small — later agents add the full per-check T1/T2/T3 matrix on
 * top of these same helpers. Its job is to prove the foundation works:
 *
 *  - Phase 1 — generate the `full-stack` scenario into an isolated temp dir
 *    with the current devkit checkout linked (`generateViaCreate`).
 *  - T1 structural — `docker compose config` PARSES and exposes exactly the
 *    expected service keys (§6.4 "service keys present, not just valid YAML").
 *  - T1 structural — the frontend Dockerfile has no dangling `COPY` source
 *    (the F4-class bug).
 *  - Capability gating — the Docker-dependent assertion `skip`s VISIBLY when
 *    Docker is unavailable, never silently passes (§6.8).
 *  - Cleanup — the scenario temp dir is removed on success and failure.
 *
 * `full-stack` = frontend:main + worker:api + go:api + d1:main.
 */

import { readFile } from 'node:fs/promises';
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
 * component + the per-D1 migrate pair (`d1-migrate-<db>` + `migrate-ready`).
 */
const EXPECTED_FULL_STACK_SERVICES = [
  'traefik',
  'frontend-main',
  'worker-api',
  'go-api',
  'd1-migrate-main',
  'migrate-ready',
];

describe('acceptance proof-of-life — full-stack [T1]', () => {
  let scaffold: GeneratedScaffold;

  // Phase 1 — generate once for the whole describe block. Structural T1 needs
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

  it('Phase 1 — generates an isolated full-stack scaffold', async () => {
    expect(scaffold.mode).toBe('create');
    expect(scaffold.projectDir).toContain('full-stack');
    // The manifest is the marker of a complete scaffold.
    expect(await scaffoldHas(scaffold.projectDir, '.gco.spec.json')).toBe(true);
    expect(await scaffoldHas(scaffold.projectDir, 'compose.yaml')).toBe(true);
  });

  it('T1 — wiki-native shape: name in manifest, no docs/ corpus', async () => {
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

  it('T1 — assistant configs register gco-wiki-mcp + ../gco-wiki roots', async () => {
    const mcp = (await readJsonFile(scaffold.projectDir, '.mcp.json')) as {
      mcpServers: Record<string, { args?: string[] }>;
    };
    expect(mcp.mcpServers['gco-wiki-mcp']).toBeDefined();
    expect(mcp.mcpServers['gco-mcp']).toBeUndefined();
    expect(mcp.mcpServers['gco-wiki-mcp']?.args).toContain('@galanov-and-co/gco-wiki-mcp');

    const aiMcp = (await readJsonFile(scaffold.projectDir, '.ai/mcp/mcp.json')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(aiMcp.mcpServers['gco-wiki-mcp']).toBeDefined();

    const settings = (await readJsonFile(scaffold.projectDir, '.claude/settings.json')) as {
      enabledMcpjsonServers: string[];
      permissions?: { additionalDirectories?: string[] };
    };
    expect(settings.enabledMcpjsonServers).toContain('gco-wiki-mcp');
    expect(settings.enabledMcpjsonServers).not.toContain('gco-mcp');
    expect(settings.permissions?.additionalDirectories).toContain('../gco-wiki');

    const codex = await readFile(
      path.join(scaffold.projectDir, '.codex/config.toml'),
      'utf-8',
    );
    expect(codex).toContain('[mcp_servers.gco-wiki-mcp]');
    expect(codex).not.toContain('gco-mcp]');
    expect(codex).toContain('writable_roots = ["../gco-wiki"]');
    expect(codex).toContain('sandbox_mode = "workspace-write"');
  });

  it('T1 — frontend Dockerfile has no dangling COPY source (F4 class)', async () => {
    const dangling = await findDanglingCopyRefs(
      scaffold.projectDir,
      'frontend/main/Dockerfile',
    );
    expect(
      dangling,
      `dangling COPY refs: ${dangling.map((d) => d.reference).join(', ')}`,
    ).toEqual([]);
  });

  // Docker-gated: VISIBLE skip when Docker is unavailable (§6.8).
  const dockerGate = requireCapabilities('docker');
  it.skipIf(dockerGate.skip)(
    `T1 — docker compose config parses with expected service keys (${dockerGate.reason})`,
    async () => {
      const config = await dockerComposeConfig(scaffold.projectDir);
      // §6.4: assert expected service keys, not merely valid YAML.
      assertComposeServices(config, EXPECTED_FULL_STACK_SERVICES);
    },
  );
});
