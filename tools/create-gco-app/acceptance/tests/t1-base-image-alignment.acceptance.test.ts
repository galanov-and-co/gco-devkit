/**
 * T1 structural — emitted Dockerfiles pin the same toolchain their CI runs.
 *
 * The bug class: a scaffolded project's CI gets its Node from the devkit
 * composite `setup-node-pnpm` (`node-version` default), while its containers get
 * Node from a `FROM node:<tag>` literal in a template. Nothing coupled the two,
 * so a Node bump across the workflows/composites left every emitted Dockerfile
 * a major behind — the project typechecked on one runtime and ran on another.
 * The same shape applies to Go: `dependencies/go/go.mod` sets the language
 * version, but each `FROM golang:<tag>` is an independent literal (the postgres
 * migration image sat on 1.24 while the Go service built on 1.26).
 *
 * These assertions read BOTH sides — the devkit's own composite/go.mod and the
 * scaffold's emitted Dockerfiles — so a one-sided bump fails here instead of in
 * a user's `docker build`.
 *
 * Additionally: Node 26 dropped the bundled corepack, so a bare tag bump breaks
 * every image at `RUN corepack enable`. The pnpm-acquisition line is therefore
 * asserted to be BYTE-IDENTICAL across every emitted Node image — four
 * Dockerfiles diverging on how they obtain pnpm is exactly how this drifted.
 *
 * No-op guard (§6.4): every scenario asserts the number of Dockerfiles actually
 * inspected against what its own component/database list implies — derived, not
 * a hardcoded skip list, so a scenario added later cannot silently inspect zero.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  DEVKIT_ROOT,
  generateViaCreate,
  SCENARIOS,
  type GeneratedScaffold,
} from '../harness/index.js';
import type { Scenario } from '../scenarios.js';

/**
 * The exact line every emitted Node image uses to obtain pnpm. Node ≥25 does not
 * ship corepack, so it is installed explicitly and pinned; corepack (not a bare
 * `npm i -g pnpm@x`) keeps the project's `packageManager` field the single
 * source of truth for the pnpm version, matching `pnpm/action-setup` in CI.
 */
const PNPM_SETUP_LINE = 'RUN npm install --global corepack@0.35.0 && corepack enable';

/** `FROM node:26-slim AS base` → `26-slim`. */
const NODE_FROM = /^FROM\s+node:(\S+)/gm;
/** `FROM golang:1.26-alpine AS base` → `1.26-alpine`. */
const GOLANG_FROM = /^FROM\s+golang:(\S+)/gm;

/** One emitted Dockerfile and its parsed base-image tags. */
interface InspectedDockerfile {
  /** Project-relative path, e.g. `edge/api/Dockerfile`. */
  readonly relPath: string;
  readonly contents: string;
  readonly nodeTags: readonly string[];
  readonly golangTags: readonly string[];
}

// ─── Sources of truth ─────────────────────────────────────────────────────────

/**
 * The Node major a scaffolded project's CI actually runs, read from the devkit
 * composite every scaffolded workflow ultimately funnels through.
 */
async function ciNodeMajor(): Promise<string> {
  const actionPath = path.join(
    DEVKIT_ROOT,
    '.github/actions/setup-node-pnpm/action.yml',
  );
  const doc = parseYaml(await readFile(actionPath, 'utf-8')) as {
    inputs?: { 'node-version'?: { default?: unknown } };
  };
  const declared = doc.inputs?.['node-version']?.default;
  expect(
    typeof declared === 'string' && declared.length > 0,
    `${actionPath}: expected a string inputs['node-version'].default`,
  ).toBe(true);
  return String(declared).split('.')[0]!;
}

/** The Go `<major>.<minor>` a scaffolded `go.mod` declares. */
async function goMajorMinor(): Promise<string> {
  const goModPath = path.join(
    DEVKIT_ROOT,
    'tools/create-gco-app/dependencies/go/go.mod',
  );
  const version = /^go\s+(\S+)$/m.exec(await readFile(goModPath, 'utf-8'))?.[1];
  expect(version, `${goModPath}: expected a 'go <version>' directive`).toBeTruthy();
  return version!.split('.').slice(0, 2).join('.');
}

// ─── Collection ───────────────────────────────────────────────────────────────

/** Recursively collect every emitted Dockerfile, skipping installed deps. */
async function collectDockerfiles(
  projectDir: string,
  rel = '',
): Promise<InspectedDockerfile[]> {
  const found: InspectedDockerfile[] = [];
  for (const entry of await readdir(path.join(projectDir, rel), {
    withFileTypes: true,
  })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const entryRel = path.join(rel, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await collectDockerfiles(projectDir, entryRel)));
    } else if (entry.name === 'Dockerfile') {
      const contents = await readFile(path.join(projectDir, entryRel), 'utf-8');
      found.push({
        relPath: entryRel,
        contents,
        nodeTags: [...contents.matchAll(NODE_FROM)].map((m) => m[1]!),
        golangTags: [...contents.matchAll(GOLANG_FROM)].map((m) => m[1]!),
      });
    }
  }
  return found;
}

/**
 * How many Dockerfiles this scenario's own definition implies — the no-op
 * denominator. One per frontend/worker/go component and one per database;
 * mobile is a compose opt-out and emits none.
 */
function expectedDockerfileCount(scenario: Scenario): number {
  const buildable = scenario.components.filter((c) => c.type !== 'mobile');
  return buildable.length + scenario.databases.length;
}

/** True when this scenario emits ≥1 Node-based image (frontend/worker/any db). */
function expectsNodeImages(scenario: Scenario): boolean {
  return (
    scenario.databases.length > 0 ||
    scenario.components.some((c) => c.type === 'frontend' || c.type === 'worker')
  );
}

// ─── Assertions ───────────────────────────────────────────────────────────────

describe('T1 — emitted Dockerfiles match the toolchain CI runs (all scenarios) [T1]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();
  let nodeMajor: string;
  let goVersion: string;

  beforeAll(async () => {
    [nodeMajor, goVersion] = await Promise.all([ciNodeMajor(), goMajorMinor()]);
    for (const scenario of SCENARIOS) {
      scaffolds.set(
        scenario.slug,
        await generateViaCreate(scenario, { generateLockfile: false }),
      );
    }
  });

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  for (const scenario of SCENARIOS) {
    it(`${scenario.slug} — base images and pnpm setup are aligned`, async () => {
      const scaffold = scaffolds.get(scenario.slug)!;
      const dockerfiles = await collectDockerfiles(scaffold.projectDir);

      // §6.4 no-op guard — inspect exactly what this scenario implies.
      expect(
        dockerfiles.length,
        `${scenario.slug}: found ${dockerfiles.length} Dockerfiles ` +
          `(${dockerfiles.map((d) => d.relPath).join(', ')})`,
      ).toBe(expectedDockerfileCount(scenario));

      const nodeImages = dockerfiles.filter((d) => d.nodeTags.length > 0);
      expect(
        nodeImages.length > 0,
        `${scenario.slug}: expected ${expectsNodeImages(scenario) ? '≥1' : '0'} Node-based Dockerfile`,
      ).toBe(expectsNodeImages(scenario));

      for (const df of nodeImages) {
        for (const tag of df.nodeTags) {
          // The image major must be the major CI runs, or the project
          // typechecks on one runtime and executes on another.
          expect(
            tag,
            `${df.relPath}: FROM node:${tag} but CI runs Node ${nodeMajor}`,
          ).toBe(`${nodeMajor}-slim`);
        }

        // Every Node image obtains pnpm identically — divergence here is how
        // the four Dockerfiles drifted apart in the first place.
        expect(
          df.contents,
          `${df.relPath}: expected the shared pnpm setup line`,
        ).toContain(PNPM_SETUP_LINE);
        expect(
          df.contents,
          `${df.relPath}: bare 'corepack enable' is unusable on node:${nodeMajor}-slim ` +
            '(the image does not ship corepack) — install it explicitly',
        ).not.toMatch(/^RUN corepack enable$/m);
      }

      for (const df of dockerfiles) {
        for (const tag of df.golangTags) {
          expect(
            tag,
            `${df.relPath}: FROM golang:${tag} but go.mod declares go ${goVersion}`,
          ).toBe(`${goVersion}-alpine`);
        }
      }
    });
  }
});
