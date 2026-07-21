/**
 * Toolchain-alignment guard — the templates pin the same toolchain the CI they
 * emit actually runs.
 *
 * The bug this exists to prevent: a scaffolded project's CI gets its Node from
 * the devkit composite `setup-node-pnpm` (`node-version` default), while its
 * containers get Node from a `FROM node:<tag>` literal in a template. Nothing
 * coupled the two, so a Node bump across the workflows/composites left every
 * emitted Dockerfile a major behind — projects typechecked on one runtime and
 * ran their containers on another. The same shape applies to Go:
 * `dependencies/go/go.mod` sets the language version, but each
 * `FROM golang:<tag>` is an independent literal (the postgres migration image
 * sat on 1.24 while the Go service built on 1.26).
 *
 * Every assertion here reads BOTH sides — the devkit's own composite / go.mod
 * and the template sources — so a one-sided bump fails in CI instead of in a
 * user's `docker build`.
 *
 * These are static reads of `templates/`, so they belong in the DEFAULT vitest
 * config (`src/**`), which `pnpm -r --if-present run test` runs in devkit CI.
 * The acceptance suite has its own config and is NOT wired into CI, so a guard
 * placed there would never execute — the appearance of coverage with none of
 * the substance.
 *
 * Node ≥25 no longer bundles corepack, so bumping the base-image tag is not a
 * one-token change: a bare `RUN corepack enable` fails with `corepack: not
 * found`. The pnpm-acquisition line is therefore asserted to be BYTE-IDENTICAL
 * across every Node template — four Dockerfiles each obtaining pnpm their own
 * way is precisely how this drifted.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { beforeAll, describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, '..');
const TEMPLATES_DIR = path.join(PKG_ROOT, 'templates');
/** The gco-devkit repo root — these tests only ever run from the checkout. */
const DEVKIT_ROOT = path.resolve(PKG_ROOT, '../..');

/**
 * The exact line every Node-based template uses to obtain pnpm. corepack (not a
 * bare `npm i -g pnpm@x`) keeps the scaffolded project's `packageManager` field
 * the single sha512-verified source of truth for the pnpm version — the same
 * thing `pnpm/action-setup` resolves in CI. Pinned, so a third-party release
 * cannot break every image build.
 */
const PNPM_SETUP_LINE =
  'RUN npm install --global corepack@0.35.0 && corepack enable';

const NODE_FROM = /^FROM\s+node:(\S+)/gm;
const GOLANG_FROM = /^FROM\s+golang:(\S+)/gm;
/** `uses: actions/checkout@v7` → `v7`. */
const CHECKOUT_USES = /uses:\s*actions\/checkout@(\S+)/g;

interface TemplateFile {
  /** Templates-relative path, e.g. `databases/d1/Dockerfile.eta`. */
  readonly relPath: string;
  readonly contents: string;
}

/** Recursively collect template files whose basename matches `predicate`. */
async function collectTemplates(
  predicate: (basename: string) => boolean,
  rel = '',
): Promise<TemplateFile[]> {
  const found: TemplateFile[] = [];
  for (const entry of await readdir(path.join(TEMPLATES_DIR, rel), {
    withFileTypes: true,
  })) {
    const entryRel = path.join(rel, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await collectTemplates(predicate, entryRel)));
    } else if (predicate(entry.name)) {
      found.push({
        relPath: entryRel,
        contents: await readFile(path.join(TEMPLATES_DIR, entryRel), 'utf-8'),
      });
    }
  }
  return found;
}

/** The Node major a scaffolded project's CI runs, per the devkit composite. */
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

/** The Go `<major>.<minor>` the scaffolded `go.mod` declares. */
async function goMajorMinor(): Promise<string> {
  const goModPath = path.join(PKG_ROOT, 'dependencies/go/go.mod');
  const version = /^go\s+(\S+)$/m.exec(await readFile(goModPath, 'utf-8'))?.[1];
  expect(
    version,
    `${goModPath}: expected a 'go <version>' directive`,
  ).toBeTruthy();
  return version!.split('.').slice(0, 2).join('.');
}

describe('toolchain alignment — Dockerfile templates vs the CI they emit', () => {
  let dockerfiles: TemplateFile[];
  let nodeMajor: string;
  let goVersion: string;

  beforeAll(async () => {
    [dockerfiles, nodeMajor, goVersion] = await Promise.all([
      collectTemplates((name) => name === 'Dockerfile.eta'),
      ciNodeMajor(),
      goMajorMinor(),
    ]);
  });

  it('finds every Dockerfile template (no-op guard)', () => {
    // If a refactor moves or renames the templates, every assertion below would
    // vacuously pass over an empty list. 5 = frontend, worker, go, d1, postgres.
    expect(dockerfiles.map((d) => d.relPath).sort()).toEqual([
      'components/frontend/Dockerfile.eta',
      'components/go/Dockerfile.eta',
      'components/worker/Dockerfile.eta',
      'databases/d1/Dockerfile.eta',
      'databases/postgres/Dockerfile.eta',
    ]);
  });

  it('pins every node base image to the Node major CI runs', () => {
    const tagged = dockerfiles.flatMap((df) =>
      [...df.contents.matchAll(NODE_FROM)].map((m) => ({
        relPath: df.relPath,
        tag: m[1]!,
      })),
    );

    expect(tagged.length, 'expected ≥1 node-based Dockerfile template').toBeGreaterThan(0);
    for (const { relPath, tag } of tagged) {
      expect(
        tag,
        `${relPath}: FROM node:${tag} but CI runs Node ${nodeMajor} ` +
          `(.github/actions/setup-node-pnpm/action.yml)`,
      ).toBe(`${nodeMajor}-slim`);
    }
  });

  it('obtains pnpm identically in every node base image', () => {
    const nodeTemplates = dockerfiles.filter((df) =>
      NODE_FROM.test(df.contents),
    );
    NODE_FROM.lastIndex = 0;

    expect(nodeTemplates.length, 'expected ≥1 node-based template').toBeGreaterThan(0);
    for (const df of nodeTemplates) {
      expect(
        df.contents,
        `${df.relPath}: every node image must use the shared pnpm setup line`,
      ).toContain(PNPM_SETUP_LINE);
    }
  });

  it('never uses a bare `corepack enable` (absent from node:25+ images)', () => {
    for (const df of dockerfiles) {
      expect(
        df.contents,
        `${df.relPath}: bare 'corepack enable' fails with 'corepack: not found' ` +
          `on node:${nodeMajor}-slim — corepack must be installed explicitly`,
      ).not.toMatch(/^RUN corepack enable\s*$/m);
    }
  });

  it('pins every golang base image to the go.mod language version', () => {
    const tagged = dockerfiles.flatMap((df) =>
      [...df.contents.matchAll(GOLANG_FROM)].map((m) => ({
        relPath: df.relPath,
        tag: m[1]!,
      })),
    );

    expect(tagged.length, 'expected ≥1 golang-based Dockerfile template').toBeGreaterThan(0);
    for (const { relPath, tag } of tagged) {
      expect(
        tag,
        `${relPath}: FROM golang:${tag} but dependencies/go/go.mod declares ` +
          `go ${goVersion}`,
      ).toBe(`${goVersion}-alpine`);
    }
  });
});

describe('toolchain alignment — scaffolded workflow action pins', () => {
  it('pins actions/checkout to one version across every workflow template', async () => {
    const workflows = await collectTemplates(
      (name) => name.endsWith('.yml') || name.endsWith('.yml.eta'),
    );
    const pins = workflows.flatMap((wf) =>
      [...wf.contents.matchAll(CHECKOUT_USES)].map((m) => ({
        relPath: wf.relPath,
        ref: m[1]!,
      })),
    );

    // No-op guard — the templates do emit checkout steps.
    expect(pins.length, 'expected ≥1 actions/checkout in workflow templates').toBeGreaterThan(0);

    const distinct = [...new Set(pins.map((p) => p.ref))];
    expect(
      distinct,
      `actions/checkout pinned to multiple versions across templates: ` +
        pins.map((p) => `${p.relPath}→${p.ref}`).join(', '),
    ).toHaveLength(1);
  });
});
