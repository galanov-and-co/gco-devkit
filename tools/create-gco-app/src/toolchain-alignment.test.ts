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
 * config (`src/**`), which `pnpm -r --workspace-concurrency=1 --if-present run test` runs in devkit CI.
 * The acceptance suite has its own config and is NOT wired into CI, so a guard
 * placed there would never execute — the appearance of coverage with none of
 * the substance.
 *
 * Node ≥25 no longer bundles corepack, so bumping the base-image tag is not a
 * one-token change: a bare `RUN corepack enable` fails with `corepack: not
 * found`. The pnpm-acquisition line is therefore asserted to be BYTE-IDENTICAL
 * across every Node template — four Dockerfiles each obtaining pnpm their own
 * way is precisely how this drifted.
 *
 * The corepack version itself is no longer written here, or in the templates: it
 * is declared once as `COREPACK_VERSION` in `src/dependencies/toolchain.ts` and
 * rendered in. This file imports that constant, so the guard and the templates
 * cannot disagree by construction. Three guards protect the seams that creates:
 *
 * - no-literal — nothing in the tracked tree may reintroduce a second pinned
 *   copy of the version;
 * - render-level — Eta stringifies an unknown LEAF property instead of throwing,
 *   so a typo in `it.dependencies.corepackVersion` would emit
 *   `corepack@undefined` and break every image build;
 * - Renovate reachability — the shared preset's own regexes must still capture
 *   the pin, or bumps stop silently across the whole portfolio.
 *
 * The reachability guard reimplements Renovate's matcher in JS RegExp, which
 * accepts patterns RE2 rejects, so it does not replace running
 * `renovate-config-validator` against the preset.
 */

import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { beforeAll, describe, expect, it } from 'vitest';
import { COREPACK_VERSION } from './dependencies/toolchain.js';
import { renderTemplate } from './engine/template.js';
import type { TemplateContext } from './engine/template.js';
import { fixtureContext } from './engine/template-fixture.js';
import { GOOSE_VERSION, GOOSE_VERSION_FILE } from '../../postgres-migrate/src/goose.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, '..');
const TEMPLATES_DIR = path.join(PKG_ROOT, 'templates');
/** The gco-devkit repo root — these tests only ever run from the checkout. */
const DEVKIT_ROOT = path.resolve(PKG_ROOT, '../..');
/** Repo-relative path of the module that declares the pin. */
const TOOLCHAIN_REL_PATH = 'tools/create-gco-app/src/dependencies/toolchain.ts';

/**
 * The exact line every Node-based template uses to obtain pnpm. corepack (not a
 * bare `npm i -g pnpm@x`) keeps the scaffolded project's `packageManager` field
 * the single sha512-verified source of truth for the pnpm version — the same
 * thing `pnpm/action-setup` resolves in CI. Pinned, so a third-party release
 * cannot break every image build.
 *
 * This is the TEMPLATE form: the version is interpolated from
 * `COREPACK_VERSION`, so no literal appears here or in the four templates.
 */
const PNPM_SETUP_LINE =
  'RUN npm install --global corepack@<%= it.dependencies.corepackVersion %> && corepack enable';

/**
 * A pinned corepack reference — `corepack@` followed by a DIGIT.
 *
 * The digit is load-bearing. A bare `corepack@` also matches the post-change
 * template expression (`corepack@<%= … %>`) and the preset's own capture group
 * (`corepack@(?<currentValue>…)`), so it would go red on a correct tree. Written
 * so this file's own source does not match itself: the character after `@` here
 * is a backslash, not a digit.
 */
const PINNED_COREPACK_REF = /corepack@\d/;

/** The four Node templates that render the pnpm-acquisition line. */
const NODE_DOCKERFILE_TEMPLATES = [
  'components/website/Dockerfile.eta',
  'components/worker/base/Dockerfile.eta',
  'databases/d1/Dockerfile.eta',
  'databases/postgres/Dockerfile.eta',
] as const;

const NODE_FROM = /^FROM\s+node:(\S+)/gm;
/**
 * `FROM [--platform=…] golang:<tag>` → `<tag>`.
 *
 * The optional flag is load-bearing, not defensive. `components/go/Dockerfile.eta`
 * pins its toolchain stage with `--platform=$BUILDPLATFORM` so a multi-arch build
 * cross-compiles instead of running an emulated toolchain. Without the flag group
 * here that line stops matching — and the guard below still went GREEN, because
 * `databases/postgres/Dockerfile.eta`'s `goose-builder` stage satisfied the
 * ">= 1 golang template" no-op proof on its own while the Go component's pin went
 * unchecked. That is why the no-op proof below names the templates it must reach
 * instead of counting them.
 */
const GOLANG_FROM = /^FROM\s+(?:--\S+\s+)*golang:(\S+)/gm;

/** Every template that pins a golang base image, by path. */
const GOLANG_DOCKERFILE_TEMPLATES = [
  'components/go/Dockerfile.eta',
  'databases/postgres/Dockerfile.eta',
] as const;
/**
 * Non-global twin of `NODE_FROM`, for `.test()` predicates.
 *
 * `NODE_FROM` carries the `g` flag, and `RegExp.prototype.test` on a global
 * regex advances `lastIndex` and resumes from it on the next call. Using one
 * shared global regex as a `.filter()` predicate therefore SKIPS files whose
 * match sits before the offset left by the previous file — silently, with the
 * filter still returning a non-empty list. That is exactly what happened here:
 * the pnpm-setup assertion below ran against 3 of the 4 Node templates,
 * skipping `databases/d1/Dockerfile.eta`, so a divergent pnpm line in that one
 * file passed the guard. Never use a `g` regex as a predicate.
 */
const IS_NODE_IMAGE = /^FROM\s+node:\S+/m;
/** `uses: actions/checkout@v7` → `v7`. */
const CHECKOUT_USES = /uses:\s*actions\/checkout@(\S+)/g;

/** The workflow templates that pin `actions/checkout`, by path. */
const CHECKOUT_TEMPLATES = [
  '.github/workflows/common/release.yml.eta',
  '.github/workflows/common/renovate-config.yml',
  '.github/workflows/common/renovate.yml',
] as const;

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

/**
 * The full Go version the scaffolded `go.mod` declares. Official golang images set GOTOOLCHAIN=local, so an image
 * tag looser than that version (`1.26`) can resolve to a cached older image that refuses `go mod download`.
 */
async function goModVersion(): Promise<string> {
  const goModPath = path.join(PKG_ROOT, 'dependencies/go/go.mod');
  const version = /^go\s+(\S+)$/m.exec(await readFile(goModPath, 'utf-8'))?.[1];
  expect(
    version,
    `${goModPath}: expected a 'go <version>' directive`,
  ).toBeTruthy();
  return version!;
}

describe('toolchain alignment — Dockerfile templates vs the CI they emit', () => {
  let dockerfiles: TemplateFile[];
  let nodeMajor: string;
  let goVersion: string;

  beforeAll(async () => {
    [dockerfiles, nodeMajor, goVersion] = await Promise.all([
      collectTemplates((name) => name === 'Dockerfile.eta'),
      ciNodeMajor(),
      goModVersion(),
    ]);
  });

  it('finds every Dockerfile template (no-op guard)', () => {
    // If a refactor moves or renames the templates, every assertion below would
    // vacuously pass over an empty list. 5 = website, worker, go, d1, postgres.
    expect(dockerfiles.map((d) => d.relPath).sort()).toEqual([
      'components/go/Dockerfile.eta',
      'components/website/Dockerfile.eta',
      'components/worker/base/Dockerfile.eta',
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

    // §6.4 no-op proof, by NAME. A `≥1` count cannot tell "every Node template was
    // inspected" from "one was, and the rest silently stopped matching" — which is
    // exactly what a flag added to a `FROM` line does, and exactly what happened on
    // the golang side below when `--platform=` was introduced: the guard stayed green
    // on a sibling template's match while the pin it existed for went unchecked.
    expect(
      [...new Set(tagged.map((t) => t.relPath))].sort(),
      'every Node-based Dockerfile template must contribute a matched `FROM node:` tag',
    ).toEqual([...NODE_DOCKERFILE_TEMPLATES].sort());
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
      IS_NODE_IMAGE.test(df.contents),
    );

    // No-op guard (§6.4): assert the EXACT count, not merely ≥1. A `≥1` check
    // cannot tell "all four were inspected" from "one was inspected and three
    // were silently skipped" — which is precisely how the `g`-flag `lastIndex`
    // bug hid a missing d1 assertion behind a passing test.
    expect(
      nodeTemplates.map((df) => df.relPath).sort(),
      'expected every Node-based template to be inspected',
    // Cross-checked against the ONE list every other corepack guard iterates,
    // so a fifth Node template extends all of them at once. Enumerating the
    // paths per-guard would reintroduce, inside the guard, the duplication this
    // whole change exists to remove: the author would fix the list that failed,
    // go green, and leave the render and no-literal guards blind to it.
    ).toEqual([...NODE_DOCKERFILE_TEMPLATES].sort());
    for (const df of nodeTemplates) {
      expect(
        df.contents,
        `${df.relPath}: every node image must use the shared pnpm setup line`,
      ).toContain(PNPM_SETUP_LINE);
    }
  });

  it("starts every node image on its build's install, never a reinstall", () => {
    // pnpm 11 defaults `verifyDepsBeforeRun` to `install`: a `pnpm run`/`exec` whose
    // `package.json` is newer than `node_modules` reinstalls, as the image's `node`
    // user, which cannot write /app. The switch sits in the `node` stage every other
    // stage builds on, so no CMD and no build-time RUN can reach that path.
    for (const relPath of NODE_DOCKERFILE_TEMPLATES) {
      const df = dockerfiles.find((d) => d.relPath === relPath);
      expect(df, `${relPath} is not among the Dockerfile templates`).toBeDefined();
      const nodeStage = df!.contents
        .split(/^(?=FROM\s)/m)
        .find((stage) => IS_NODE_IMAGE.test(stage));
      expect(
        nodeStage,
        `${relPath}: the stage FROM node: must set pnpm_config_verify_deps_before_run=false`,
      ).toMatch(/^ENV pnpm_config_verify_deps_before_run=false$/m);
    }
  });

  it('installs CA certificates in every node stage of an image that starts workerd', () => {
    // workerd loads the system's CA certificates at start and exits without them, and node:*-slim ships none. The
    // worker's `wrangler dev`, the D1 image's local migration and an SSR website's dev server all start it; the
    // postgres image never does. The package may sit anywhere in the install's package list, on a continuation line
    // or after `RUN ... &&`.
    const WORKERD_DOCKERFILE_TEMPLATES = [
      'components/website/Dockerfile.eta',
      'components/worker/base/Dockerfile.eta',
      'databases/d1/Dockerfile.eta',
    ];
    const INSTALLS_CA_CERTIFICATES =
      /^\s*(?:RUN\s+(?:.*?&&\s*)?)?apt-get install --yes --no-install-recommends(?:\s+[\w.+:-]+)*?\s+ca-certificates(?=\s|$)/m;
    for (const relPath of WORKERD_DOCKERFILE_TEMPLATES) {
      const df = dockerfiles.find((d) => d.relPath === relPath);
      expect(df, `${relPath} is not among the Dockerfile templates`).toBeDefined();
      const nodeStages = df!.contents
        .split(/^(?=FROM\s)/m)
        .filter((stage) => IS_NODE_IMAGE.test(stage));
      expect(nodeStages.length, `${relPath} has no stage FROM node:`).toBeGreaterThan(0);
      for (const stage of nodeStages) {
        expect(
          stage,
          `${relPath}: every stage FROM node: must run apt-get install --yes --no-install-recommends ca-certificates`,
        ).toMatch(INSTALLS_CA_CERTIFICATES);
      }
    }
  });

  it('copies the i18n inputs after the install, so a message edit keeps the install layer', () => {
    // A COPY's layer and every layer after it rebuild when its files change. `i18n/` and
    // `.gco.spec.json` change with every message edit; the install reads neither, so copied
    // before it they would rerun the install on each edit.
    let copies = 0;
    for (const relPath of NODE_DOCKERFILE_TEMPLATES) {
      const df = dockerfiles.find((d) => d.relPath === relPath);
      expect(df, `${relPath} is not among the Dockerfile templates`).toBeDefined();
      const nodeStage = df!.contents
        .split(/^(?=FROM\s)/m)
        .find((stage) => IS_NODE_IMAGE.test(stage))!
        .split('\n');
      const install = nodeStage.findIndex((line) => /\bpnpm install\b/.test(line));
      expect(install, `${relPath}: the node stage installs`).toBeGreaterThanOrEqual(0);
      nodeStage.forEach((line, index) => {
        if (!/^COPY\s+(\.gco\.spec\.json|i18n\/)\s/.test(line)) return;
        copies++;
        expect(index, `${relPath}: "${line}" comes after the install`).toBeGreaterThan(install);
      });
    }
    // Denominator: the website and the Worker each copy both inputs.
    expect(copies).toBe(4);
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

  it('pins every golang base image to the full go.mod version', () => {
    const tagged = dockerfiles.flatMap((df) =>
      [...df.contents.matchAll(GOLANG_FROM)].map((m) => ({
        relPath: df.relPath,
        tag: m[1]!,
      })),
    );

    // §6.4 no-op proof, by NAME and by SET — the same form the Node block above uses.
    // Set equality is the stronger of the two: per-path `toContain` would still pass
    // if a sixth template started matching without being declared here.
    expect(
      [...new Set(tagged.map((t) => t.relPath))].sort(),
      "every golang-based Dockerfile template must contribute a matched " +
        "'FROM [--platform=…] golang:<tag>' — a template missing here has an unchecked pin",
    ).toEqual([...GOLANG_DOCKERFILE_TEMPLATES].sort());
    for (const { relPath, tag } of tagged) {
      expect(
        tag,
        `${relPath}: FROM golang:${tag} but dependencies/go/go.mod declares ` +
          `go ${goVersion}`,
      ).toBe(`${goVersion}-alpine`);
    }
  });
});

describe('corepack pin — single source of truth', () => {
  it('leaves no pinned corepack reference anywhere in the tracked tree', async () => {
    // Scan `git ls-files`, NOT a directory walk. `.scaffolded-dev-app/` is
    // gitignored but sits on disk after a `scaffold:dev` run, and it holds
    // RENDERED Dockerfiles that legitimately carry the literal — a readdir walk
    // false-positives on them and this guard becomes unrunnable.
    const tracked = execFileSync('git', ['ls-files', '-z'], {
      cwd: DEVKIT_ROOT,
      encoding: 'utf-8',
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\0')
      .filter((entry) => entry.length > 0);

    // No-op guards (§6.4). The scan must cover files at all, and specifically
    // the files that WOULD carry a literal if this refactor regressed.
    expect(tracked.length, 'expected `git ls-files` to list tracked files').toBeGreaterThan(0);
    for (const rel of NODE_DOCKERFILE_TEMPLATES) {
      expect(tracked, `the scan must reach templates/${rel}`).toContain(
        `tools/create-gco-app/templates/${rel}`,
      );
    }
    expect(tracked, 'the scan must reach the constant module').toContain(TOOLCHAIN_REL_PATH);

    // ...and the pattern must actually fire on what it is hunting for. Built at
    // runtime: writing the reference out literally here would plant it in a
    // tracked file, which the scan below would then rightly report.
    expect(
      PINNED_COREPACK_REF.test(`corepack@${COREPACK_VERSION}`),
      'the no-literal pattern no longer matches a real pinned reference',
    ).toBe(true);

    const offenders: string[] = [];
    for (const rel of tracked) {
      const contents = await readFile(path.join(DEVKIT_ROOT, rel), 'utf-8').catch(() => '');
      if (PINNED_COREPACK_REF.test(contents)) {
        offenders.push(rel);
      }
    }

    expect(
      offenders,
      `a pinned corepack reference must appear in NO tracked file — the version exists ` +
        `only as the COREPACK_VERSION value in ${TOOLCHAIN_REL_PATH}, and the templates ` +
        `render it. Do not satisfy this guard by rewording a comment: the Renovate ` +
        `manager would then extract from two sites in one file, restoring exactly the ` +
        `duplication this removed. Offending files: ${offenders.join(', ')}`,
    ).toEqual([]);
  });
});

/**
 * DB templates are rendered DB-scoped; the component templates take the shared
 * fixture as-is. `fixtureContext` omits `dependencies` on purpose, so
 * `renderTemplate()` falls through to the real loader — the same path a scaffold
 * takes, and the only one that would surface a missing `it.dependencies.*`.
 */
function renderContextFor(relPath: string): TemplateContext {
  if (relPath.startsWith('databases/d1/')) {
    return { ...fixtureContext, dbName: 'main', dbPath: 'edge/d1/main' };
  }
  if (relPath.startsWith('databases/postgres/')) {
    return { ...fixtureContext, dbName: 'core', dbPath: 'server/postgres/core' };
  }
  return fixtureContext;
}

describe('corepack pin — render level', () => {
  it('renders the pinned version into all four Node Dockerfile templates', async () => {
    const rendered = await Promise.all(
      NODE_DOCKERFILE_TEMPLATES.map(async (relPath) => ({
        relPath,
        output: await renderTemplate(
          path.join(TEMPLATES_DIR, relPath),
          renderContextFor(relPath),
        ),
      })),
    );

    // (No count assertion here: `rendered` is built by mapping over
    // NODE_DOCKERFILE_TEMPLATES, so its length is that list's length by
    // construction and could only fail if someone edited the constant. The real
    // no-op guard is the byte-identity test above, which cross-checks that list
    // against templates discovered on disk. A rename throws ENOENT here anyway.)
    for (const { relPath, output } of rendered) {
      expect(output, `${relPath}: must render the pinned corepack version`).toContain(
        `corepack@${COREPACK_VERSION}`,
      );
      // Eta stringifies an unknown LEAF property instead of throwing (a missing
      // PARENT object throws). A typo in `it.dependencies.corepackVersion`
      // therefore emits `corepack@undefined` — every `docker build` then fails
      // at `npm install`, in the user's project rather than in our CI.
      expect(
        output,
        `${relPath}: rendered the string 'undefined' — a template expression names ` +
          `a property the render context does not carry`,
      ).not.toContain('undefined');
      expect(output, `${relPath}: unprocessed Eta tag in the output`).not.toContain('<%');
    }
  });
});

/** The subset of a Renovate `customManagers[]` entry this guard reads. */
interface CustomManager {
  fileMatch?: string[];
  managerFilePatterns?: string[];
  matchStrings?: string[];
  depNameTemplate?: string;
}

/**
 * The manager's file patterns as regexes, reading whichever key the preset uses.
 *
 * Renovate 43 auto-migrates `fileMatch` to `managerFilePatterns`. Under the new
 * key an entry is a GLOB unless wrapped in `/…/`, so a later hand-migration of
 * `(^|/)Dockerfile$` to a bare string would silently match nothing — and a guard
 * that read every entry as a regex would keep passing right through it.
 */
function filePatternsOf(manager: CustomManager, label = 'corepack'): RegExp[] {
  const modern = manager.managerFilePatterns;
  if (modern) {
    return modern.map((entry) => {
      const delimited = /^!?\/(.*)\/([gimsuy]*)$/.exec(entry);
      expect(
        delimited,
        `managerFilePatterns entry ${JSON.stringify(entry)} is not /…/-delimited — ` +
          `Renovate reads a bare entry as a glob, which would not match this path`,
      ).toBeTruthy();
      // Strip `g`: these are used as `.test()` predicates over several subjects,
      // and `.test()` on a global regex advances `lastIndex` and resumes from it
      // on the next call — the same defect that made the pnpm-setup guard skip
      // `databases/d1`. A preset author who hand-migrates and writes `/…/g`
      // would otherwise make this guard skip subjects silently.
      return new RegExp(delimited![1]!, (delimited![2] ?? '').replace(/g/g, ''));
    });
  }

  const legacy = manager.fileMatch;
  expect(
    legacy,
    `the ${label} manager declares neither fileMatch nor managerFilePatterns`,
  ).toBeTruthy();
  // Flagless by construction — `fileMatch` entries carry no delimiters or flags.
  return legacy!.map((entry) => new RegExp(entry));
}

describe('corepack pin — Renovate reachability', () => {
  it("the shared preset's own regexes still capture the pin from both paths", async () => {
    // The preset is extended with NO ref by devkit's own renovate.json and by
    // the scaffolded `templates/root/renovate.json`, so it resolves from the
    // default branch: a wrong pattern here stops corepack bumps in EVERY repo in
    // the portfolio, with no error message anywhere.
    const presetPath = path.join(DEVKIT_ROOT, 'configs/renovate/default.json');
    const preset = JSON.parse(await readFile(presetPath, 'utf-8')) as {
      customManagers?: CustomManager[];
    };

    const managers = preset.customManagers ?? [];
    expect(managers.length, `${presetPath}: expected customManagers`).toBeGreaterThan(0);

    const corepackManagers = managers.filter((m) => m.depNameTemplate === 'corepack');
    expect(
      corepackManagers.length,
      `${presetPath}: expected exactly one customManager with depNameTemplate "corepack"`,
    ).toBe(1);

    const manager = corepackManagers[0]!;
    const patterns = filePatternsOf(manager);
    const matchStrings = manager.matchStrings ?? [];
    expect(patterns.length, 'the corepack manager declares no file patterns').toBeGreaterThan(0);
    expect(matchStrings.length, 'the corepack manager declares no matchStrings').toBeGreaterThan(0);

    // BOTH subjects are real bytes: `toolchain.ts` is read from disk, and the
    // Dockerfile is a real render of a real template. A synthetic string would
    // prove nothing about what Renovate actually reads, and would sail straight
    // through the silent reformat this guard exists to catch (decisions.md §4) —
    // matchStrings[1] hardcodes single quotes and the spacing around `=`, and
    // nothing in this package's gates enforces either.
    const subjects = [
      {
        repoPath: TOOLCHAIN_REL_PATH,
        contents: await readFile(path.join(DEVKIT_ROOT, TOOLCHAIN_REL_PATH), 'utf-8'),
      },
      {
        repoPath: `${fixtureContext.componentPath!}/Dockerfile`,
        contents: await renderTemplate(
          path.join(TEMPLATES_DIR, 'components/worker/base/Dockerfile.eta'),
          fixtureContext,
        ),
      },
    ];

    for (const { repoPath, contents } of subjects) {
      expect(
        patterns.some((pattern) => pattern.test(repoPath)),
        `no file pattern of the corepack manager matches ${repoPath} — Renovate would ` +
          `never open the file, so the pin would silently stop being bumped`,
      ).toBe(true);

      // `matchStringsStrategy` defaults to "any", so the patterns are
      // ALTERNATIVES: `toolchain.ts` matches only matchStrings[1] and a rendered
      // Dockerfile only matchStrings[0]. Requiring every pattern to match every
      // file would go red against a correct config. Exactly one capture per file
      // though — a pattern that starts over-matching must not slip through.
      const captured = matchStrings.flatMap((matchString) =>
        [...contents.matchAll(new RegExp(matchString, 'g'))].map(
          (match) => match.groups?.['currentValue'],
        ),
      );

      expect(
        captured,
        `expected exactly one corepack version captured from ${repoPath}, got ` +
          `${captured.length} [${captured.join(', ')}]`,
      ).toHaveLength(1);
      expect(
        captured[0],
        `${repoPath}: the captured version must be COREPACK_VERSION`,
      ).toBe(COREPACK_VERSION);
    }
  });
});

/**
 * Repo-relative path of the file that pins all three scanner images.
 *
 * This file — not a rendered `package.json` — is the source of truth every
 * scaffolded project renders from, and the only subject that exists in this
 * repository today (gco-devkit's own root `package.json` gains the scripts in a
 * later phase). If Renovate cannot read the pin here, the pin never moves
 * anywhere.
 */
const SCANNER_TEMPLATE_REL_PATH =
  'tools/create-gco-app/templates/root/package.json.eta';

/**
 * The three security-scanner images, keyed by the `depNameTemplate` that makes
 * each one findable in the shared preset.
 *
 * One manager per image, not one loose manager for all three: the registries and
 * version shapes differ (GHCR carries a leading `v`, Docker Hub does not), and a
 * pattern wide enough to span them would over-match. `occurrences` is the number
 * of `scan:*` scripts that reference the image — gitleaks appears in all three
 * `scan:secrets*` scripts, which is why a bare "exactly one capture" assertion
 * would go red against a correct tree.
 */
const SCANNER_IMAGES = [
  { depName: 'ghcr.io/gitleaks/gitleaks', occurrences: 3 },
  { depName: 'semgrep/semgrep', occurrences: 1 },
  { depName: 'ghcr.io/google/osv-scanner', occurrences: 1 },
] as const;

/**
 * A pinned container image reference: `<name-with-at-least-one-slash>:<version>`.
 *
 * The slash is load-bearing — it keeps `/src/gitleaks.json` and other in-script
 * paths out of the match set.
 */
const PINNED_IMAGE_REF = /\b([a-z0-9][a-z0-9._-]*(?:\/[a-z0-9._-]+)+):(v?\d+\.\d+\.\d+)\b/g;

/**
 * The shape a captured scanner pin must have — `1.163.0` or `v8.30.1`.
 *
 * Renovate reads the version from the `currentValue` named group and from
 * NOWHERE else. Rename that group, or drop it, and Renovate silently stops
 * reading the pin while the pattern still matches the file — so a guard that
 * only counts matches sees `[undefined, undefined, undefined]` and stays green
 * through exactly the blinding it exists to catch. The corepack guard closes
 * the same hole by asserting the captured value equals `COREPACK_VERSION`;
 * a scanner pin has no second source of truth, so the assertion is on shape.
 */
const SCANNER_VERSION_SHAPE = /^v?\d+(?:\.\d+){0,2}$/;

/**
 * The paths each scanner manager must be able to reach.
 *
 * Both are load-bearing, which is why every scanner manager carries two
 * `fileMatch` entries rather than one:
 *
 * - the `.eta` template is the source of truth every scaffolded project renders
 *   from — lose it and new projects scaffold with a stale pin;
 * - a rendered `package.json` is every already-scaffolded project plus the four
 *   hand-maintained repos — lose it and none of them is ever bumped.
 *
 * `(^|/)package\.json$` is `$`-anchored and cannot reach the template, so one
 * pattern genuinely cannot cover both.
 */
const SCANNER_REACHABLE_PATHS = [
  // Reference the constant, never a second copy of the literal: the loop below
  // asserts reachability of this path while `readFile` reads that one, so a
  // template move that updated only one of them would leave the guard asserting
  // against a path the pin no longer lives at.
  SCANNER_TEMPLATE_REL_PATH,
  'package.json',
  'some/nested/project/package.json',
] as const;

/** Read the shared preset's `customManagers[]`. */
async function readCustomManagers(): Promise<CustomManager[]> {
  const presetPath = path.join(DEVKIT_ROOT, 'configs/renovate/default.json');
  const preset = JSON.parse(await readFile(presetPath, 'utf-8')) as {
    customManagers?: CustomManager[];
  };
  const managers = preset.customManagers ?? [];
  expect(managers.length, `${presetPath}: expected customManagers`).toBeGreaterThan(0);
  return managers;
}

describe('scanner image pins — Renovate reachability', () => {
  it.each(SCANNER_IMAGES)(
    'the preset captures the $depName pin from the template',
    async ({ depName, occurrences }) => {
      const managers = await readCustomManagers();
      const matching = managers.filter((m) => m.depNameTemplate === depName);
      expect(
        matching.length,
        `expected exactly one customManager with depNameTemplate "${depName}" — ` +
          `the guard finds each manager by name, as the corepack manager is found`,
      ).toBe(1);

      const manager = matching[0]!;
      const patterns = filePatternsOf(manager, depName);
      const matchStrings = manager.matchStrings ?? [];
      expect(patterns.length, `the ${depName} manager declares no file patterns`).toBeGreaterThan(0);
      expect(matchStrings.length, `the ${depName} manager declares no matchStrings`).toBeGreaterThan(0);

      // Both the template AND a rendered manifest must be reachable — see
      // SCANNER_REACHABLE_PATHS for why one pattern cannot cover both.
      for (const subject of SCANNER_REACHABLE_PATHS) {
        expect(
          patterns.some((pattern) => pattern.test(subject)),
          `no file pattern of the ${depName} manager matches ${subject} — ` +
            `Renovate would never open the file, so the pin would silently stop being bumped`,
        ).toBe(true);
      }

      // Real bytes, exactly as Renovate reads them. A synthetic string would
      // sail straight through the silent reformat this guard exists to catch.
      const contents = await readFile(
        path.join(DEVKIT_ROOT, SCANNER_TEMPLATE_REL_PATH),
        'utf-8',
      );
      const captured = matchStrings.flatMap((matchString) =>
        [...contents.matchAll(new RegExp(matchString, 'g'))].map(
          (match) => match.groups?.['currentValue'],
        ),
      );

      expect(
        captured,
        `expected ${occurrences} ${depName} pin(s) captured from ` +
          `${SCANNER_TEMPLATE_REL_PATH}, got ${captured.length} [${captured.join(', ')}]`,
      ).toHaveLength(occurrences);

      // Counting matches is NOT enough — the count above is satisfied by
      // `[undefined, …]`, and so is the uniqueness check below. Renovate reads
      // the version from the `currentValue` named group alone, so a renamed or
      // deleted group blinds it while the pattern still matches. Assert every
      // entry is a real, version-shaped value. (See SCANNER_VERSION_SHAPE.)
      for (const value of captured) {
        expect(
          value,
          `the ${depName} manager matches ${SCANNER_TEMPLATE_REL_PATH} but captured no ` +
            `\`currentValue\` — Renovate reads the version from that named group and ` +
            `nowhere else, so it can no longer see the pin`,
        ).toBeDefined();
        expect(
          value,
          `${depName}: captured ${JSON.stringify(value)} from ${SCANNER_TEMPLATE_REL_PATH}, ` +
            `which is not a version`,
        ).toMatch(SCANNER_VERSION_SHAPE);
      }

      // Every occurrence must be the SAME version. gitleaks is referenced by three
      // separate scripts; if they ever drift apart, `scan:secrets:staged` and the CI
      // gate stop being the same scanner — and the pre-commit hook would pass
      // something the PR gate rejects, or the reverse.
      expect(
        [...new Set(captured)],
        `${depName} is pinned to more than one version in ${SCANNER_TEMPLATE_REL_PATH} — ` +
          `local and CI would no longer run the same scanner`,
      ).toHaveLength(1);
    },
  );

  it('every pinned scanner image in the scan scripts has a manager', async () => {
    // The assertion that catches a FOURTH scanner being added without a manager —
    // the silent-blindness failure, rather than a mutation of an existing pin.
    const contents = await readFile(
      path.join(DEVKIT_ROOT, SCANNER_TEMPLATE_REL_PATH),
      'utf-8',
    );
    const scanScriptLines = contents
      .split('\n')
      .filter((line) => /^\s*"scan:[^"]*":/.test(line));
    expect(
      scanScriptLines.length,
      `${SCANNER_TEMPLATE_REL_PATH}: expected scan:* scripts`,
    ).toBeGreaterThan(0);

    const referenced = new Set<string>();
    for (const line of scanScriptLines) {
      for (const match of line.matchAll(PINNED_IMAGE_REF)) {
        referenced.add(match[1]!);
      }
    }
    expect(
      [...referenced].sort(),
      'the images referenced by the scan:* scripts changed — add or remove the ' +
        'matching Renovate customManager in configs/renovate/default.json, then update ' +
        'SCANNER_IMAGES here',
    ).toEqual([...SCANNER_IMAGES].map((s) => s.depName).sort());

    const managers = await readCustomManagers();
    const covered = new Set(
      managers.map((m) => m.depNameTemplate).filter((n): n is string => Boolean(n)),
    );
    for (const image of referenced) {
      expect(
        covered.has(image),
        `${image} is pinned in a scan:* script but no customManager declares ` +
          `depNameTemplate "${image}" — Renovate cannot see the pin, so it would drift by hand`,
      ).toBe(true);
    }
  });

  describe('holds the blocked majors (gco-devkit#1513)', () => {
    // A lost cap can stay quiet: Renovate's reopened PR is green wherever the suite
    // that would fail skips catalog and lockfile changes. Retiring a cap removes its
    // row here, in the same PR.
    const CAPS: Record<string, string> = {
      '@formatjs/intl-datetimeformat': '<9',
      '@formatjs/intl-listformat': '<10',
      '@formatjs/intl-numberformat': '<11',
      '@formatjs/intl-pluralrules': '<8',
      '@formatjs/intl-relativetimeformat': '<14',
      typescript: '<7',
      stylelint: '<18',
      'stylelint-config-standard': '<41',
      msw: '<3',
      dotenv: '<18',
    };

    interface CapRule {
      matchPackageNames?: string[];
      matchDepNames?: string[];
      matchCurrentValue?: string;
      matchUpdateTypes?: string[];
      matchFileNames?: string[];
      allowedVersions?: string;
      groupName?: string;
      enabled?: boolean;
      matchRepositories?: string[];
    }

    // The FormatJS ties (`<=x.y.z`, after the caps) hold a product at the release packages/i18n tests;
    // `sources.unit.test.ts` holds their versions. They are not caps.
    const isTie = (rule: CapRule): boolean =>
      rule.allowedVersions?.startsWith('<=') === true && rule.matchFileNames !== undefined;

    const readRules = async (): Promise<CapRule[]> => {
      const preset = JSON.parse(
        await readFile(path.join(DEVKIT_ROOT, 'configs/renovate/default.json'), 'utf-8'),
      ) as { packageRules?: CapRule[] };
      return preset.packageRules ?? [];
    };

    const readCapRules = async (name: string): Promise<CapRule[]> =>
      (await readRules()).filter(
        (rule) =>
          rule.allowedVersions !== undefined &&
          !isTie(rule) &&
          rule.matchPackageNames?.includes(name) === true,
      );

    it.each(Object.entries(CAPS))('caps %s at %s in exactly one rule', async (name, bound) => {
      const rules = await readCapRules(name);
      expect(rules.map((rule) => rule.allowedVersions)).toEqual([bound]);
      expect(rules[0]?.matchPackageNames).toEqual([name]);
      // Any other matcher narrows the cap, so the major reaches what it leaves out.
      const keys = Object.keys(rules[0] ?? {})
        .filter((key) => key !== 'description')
        .sort();
      expect(keys).toEqual(
        name === 'typescript'
          ? ['allowedVersions', 'matchCurrentValue', 'matchPackageNames']
          : ['allowedVersions', 'matchPackageNames'],
      );
    });

    // i18n-cli 7 depends on i18n `^3`, so a product that took the FormatJS majors without i18n 4 and
    // i18n-cli 8 would write its format data through i18n 3. One PR moves the three together.
    it('moves the FormatJS majors, i18n and i18n-cli in one group', async () => {
      const rules = await readRules();
      const members = ['@formatjs/intl-*', '@galanov-and-co/i18n', '@galanov-and-co/i18n-cli'];
      const groups = rules.filter((rule) =>
        members.some(
          (name) => rule.matchPackageNames?.includes(name) === true && rule.groupName !== undefined,
        ),
      );
      expect(groups).toHaveLength(1);
      const [group] = groups;
      expect(group?.matchPackageNames).toEqual(members);
      expect(group?.matchUpdateTypes).toEqual(['major']);
      expect(
        Object.keys(group ?? {})
          .filter((key) => key !== 'description')
          .sort(),
      ).toEqual(['groupName', 'groupSlug', 'matchPackageNames', 'matchUpdateTypes']);
    });

    // intl-datetimeformat 8.2.2 changes what dates print, and the i18n releases before the one that
    // re-baselines to it are tested on 8.2.0. Until that release publishes, products take none of
    // the five; gco-devkit takes 8.2.2 with the re-baseline. `enabled: false` and no `allowedVersions`,
    // so no `allowedVersions` rule before or after it loosens it. Retiring the hold removes this case.
    it("turns off products' updates of the five FormatJS packages that carry locale data", async () => {
      const five = [
        '@formatjs/intl-datetimeformat',
        '@formatjs/intl-listformat',
        '@formatjs/intl-numberformat',
        '@formatjs/intl-pluralrules',
        '@formatjs/intl-relativetimeformat',
      ];
      const holds = (await readRules()).filter(
        (rule) =>
          rule.enabled !== undefined &&
          five.some((name) => rule.matchPackageNames?.includes(name) === true),
      );
      expect(holds).toHaveLength(1);
      const [hold] = holds;
      expect(hold?.matchPackageNames).toEqual(five);
      expect(hold?.enabled).toBe(false);
      expect(hold?.matchRepositories).toEqual(['!galanov-and-co/gco-devkit']);
      expect(
        Object.keys(hold ?? {})
          .filter((key) => key !== 'description')
          .sort(),
      ).toEqual(['enabled', 'matchPackageNames', 'matchRepositories']);
      // A later rule wins, and one matching by glob, regex, dep name or update type turns the five
      // back on without naming them, so no rule in the preset may set `enabled: true`, at any depth.
      let reenabled = 0;
      JSON.parse(
        await readFile(path.join(DEVKIT_ROOT, 'configs/renovate/default.json'), 'utf-8'),
        (key: string, value: unknown) => {
          if (key === 'enabled' && value === true) reenabled += 1;
          return value;
        },
      );
      expect(reenabled, 'a preset rule sets enabled: true').toBe(0);
    });

    // gco-devkit's own copies (the catalog, packages/i18n, i18n-cli, the preset) are left out by file, and its lock
    // file with them: Renovate matches matchFileNames against the lock file too, so without that negation the tie
    // would also match packages/i18n and i18n-cli through it and freeze gco-devkit's own `formatjs` group.
    it('ties each locale-data FormatJS package once, after the caps, outside the gco-devkit copies', async () => {
      const rules = await readRules();
      const ties = rules.filter(isTie);
      const names = Object.keys(CAPS).filter((name) => name.startsWith('@formatjs/intl-'));
      expect(ties.map((rule) => rule.matchPackageNames)).toEqual(names.map((name) => [name]));
      const lastCap = Math.max(...names.map((name) => rules.findIndex((rule) => rule.allowedVersions === CAPS[name])));
      for (const tie of ties) {
        expect(rules.indexOf(tie)).toBeGreaterThan(lastCap);
        expect(tie.allowedVersions).toMatch(/^<=\d+\.\d+\.\d+$/);
        expect(tie.matchFileNames).toEqual([
          '!tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml',
          '!packages/i18n/package.json',
          '!tools/i18n-cli/package.json',
          '!configs/renovate/default.json',
          '!pnpm-lock.yaml',
        ]);
        expect(
          Object.keys(tie)
            .filter((key) => key !== 'description')
            .sort(),
        ).toEqual(['allowedVersions', 'matchFileNames', 'matchPackageNames']);
      }
    });

    it('sets allowedVersions on no other rule but eslint', async () => {
      const others = (await readRules()).filter(
        (rule) =>
          rule.allowedVersions !== undefined &&
          !(
            rule.matchPackageNames?.length === 1 && Object.hasOwn(CAPS, rule.matchPackageNames[0]!)
          ),
      );
      expect(others.map((rule) => rule.matchPackageNames ?? rule.matchDepNames)).toEqual([
        ['eslint', '@eslint/js'],
      ]);
    });

    // At any depth: a manager block such as `npm` holds packageRules of its own, which Renovate
    // applies after the top-level rules.
    it('sets allowedVersions nowhere else in the preset, gco-devkit or the scaffold template', async () => {
      const count = async (rel: string): Promise<number> => {
        let found = 0;
        JSON.parse(
          await readFile(path.join(DEVKIT_ROOT, rel), 'utf-8'),
          (key: string, value: unknown) => {
            if (key === 'allowedVersions') found += 1;
            return value;
          },
        );
        return found;
      };
      const topLevel = (await readRules()).filter((rule) => rule.allowedVersions !== undefined);
      expect(await count('configs/renovate/default.json')).toBe(topLevel.length);
      expect(await count('renovate.json')).toBe(0);
      expect(await count('tools/create-gco-app/templates/root/renovate.json')).toBe(0);
    });

    // The table below samples shapes, so a narrower matcher can pass it.
    it('holds the TypeScript matcher exactly', async () => {
      const [rule] = await readCapRules('typescript');
      expect(rule?.matchCurrentValue).toBe('!/^[\\^~=v>\\s]*([7-9]|[1-9][0-9])/');
    });

    it.each([
      ['6.0.3', true],
      ['^6.0.0', true],
      ['^6.0.3', true],
      ['~6.0.2', true],
      ['^5.0.0 || ^6.0.0', true],
      ['6', true],
      ['^6', true],
      ['~6', true],
      ['6.x', true],
      ['=6.0.2', true],
      ['v6.0.2', true],
      ['>=5 <7', true],
      ['>=6.0.0 <7.0.0', true],
      ['>= 6.0.0 < 7', true],
      // An open range starting below 7: held even on a 7.x lockfile.
      ['>=6.0.0', true],
      // Opens with `<`: held, whatever number follows.
      ['<7', true],
      ['<8', true],
      ['<=7.0.1', true],
      // Only the first number written counts.
      ['>6', true],
      ['^10 || ^6', false],
      ['3.9.10', true],
      ['6.0.10', true],
      ['^9.0.0', false],
      ['^20.0.0', false],
      ['^7.0.2', false],
      ['~7.0.1', false],
      ['7.0.1', false],
      ['7.0.1-rc', false],
      ['=7.0.1', false],
      ['v7.0.1', false],
      ['>=7', false],
      ['>=7.0.0 <8', false],
      ['>= 7.0.1', false],
      ['> 7.0.0', false],
      ['^10.0.0', false],
    ])('typescript specifier %s: held by the cap = %s', async (specifier, held) => {
      const [rule] = await readCapRules('typescript');
      // Renovate reads a `!/.../` value as "does not match this pattern".
      const matcher = /^!\/(.+)\/$/.exec(rule?.matchCurrentValue ?? '')?.[1];
      expect(matcher, 'typescript cap has no negated matchCurrentValue').toBeDefined();
      expect(!new RegExp(matcher!).test(specifier)).toBe(held);
    });
  });
});

/**
 * gco-infra's three linter images, keyed by the `depNameTemplate` that makes each
 * findable in the shared preset, with a reference tag in the exact shape the pin takes.
 *
 * These are NOT scanners and they are not in this repository. gco-infra has no
 * `package.json` template to render from — it is not scaffolded — so the pins exist in
 * exactly one file in the portfolio, `gco-infra/package.json`, which this test cannot
 * read: a different repository, with no checkout guaranteed beside this one.
 *
 * That is the honest limit of this guard, and it is why it is a SEPARATE block rather
 * than another entry in `SCANNER_IMAGES`. The scanner guard above reads real bytes and
 * would catch a silent reformat of the file it reads; this one cannot, and does not
 * claim to. What it does catch is every failure that lives in the PRESET itself, which
 * is where all three pins are reached from:
 *
 * - the manager being deleted, renamed, or duplicated (`depNameTemplate` lookup);
 * - `fileMatch` no longer reaching a repo-root `package.json`;
 * - `matchStrings` losing the `currentValue` group, which blinds Renovate while the
 *   pattern still matches — the vacuity the Phase 1 review found in the scanner guard;
 * - a pattern widening until it captures a SIBLING image's tag. That last one is a real
 *   risk here and not merely theoretical: two of these three share both a registry and a
 *   version shape (`pipelinecomponents/*`, no leading `v`), which is the whole reason
 *   they get one manager each instead of one loose manager for all three.
 */
const INFRA_LINTER_IMAGES = [
  { depName: 'pipelinecomponents/ansible-lint', ref: 'pipelinecomponents/ansible-lint:0.79.35' },
  { depName: 'pipelinecomponents/yamllint', ref: 'pipelinecomponents/yamllint:0.35.13' },
  { depName: 'koalaman/shellcheck', ref: 'koalaman/shellcheck:v0.11.0' },
] as const;

/**
 * The paths an infra-linter manager must reach.
 *
 * One `fileMatch` entry suffices here, unlike the scanner managers' two: there is no
 * `.eta` template carrying these pins, so a template pattern would reach nothing. The
 * nested path is included because `(^|/)package\.json$` must keep matching at any depth
 * — a hand-migration to a `$`-anchored `^package\.json$` would still pass a root-only
 * assertion.
 */
const INFRA_LINTER_REACHABLE_PATHS = ['package.json', 'some/nested/package.json'] as const;

describe('gco-infra linter image pins — Renovate reachability', () => {
  it.each(INFRA_LINTER_IMAGES)(
    'the preset captures the $depName pin, and only that pin',
    async ({ depName, ref }) => {
      const managers = await readCustomManagers();
      const matching = managers.filter((m) => m.depNameTemplate === depName);
      expect(
        matching.length,
        `expected exactly one customManager with depNameTemplate "${depName}" — ` +
          `the guard finds each manager by name, as the scanner managers are found`,
      ).toBe(1);

      const manager = matching[0]!;
      const patterns = filePatternsOf(manager, depName);
      const matchStrings = manager.matchStrings ?? [];
      expect(patterns.length, `the ${depName} manager declares no file patterns`).toBeGreaterThan(0);
      expect(matchStrings.length, `the ${depName} manager declares no matchStrings`).toBeGreaterThan(0);

      for (const subject of INFRA_LINTER_REACHABLE_PATHS) {
        expect(
          patterns.some((pattern) => pattern.test(subject)),
          `no file pattern of the ${depName} manager matches ${subject} — Renovate would ` +
            `never open gco-infra's package.json, so the pin would silently stop being bumped`,
        ).toBe(true);
      }

      // Counting matches is NOT enough: Renovate reads the version from the
      // `currentValue` named group and nowhere else, so a renamed or deleted group
      // blinds it while the pattern still matches. Assert the captured value exists and
      // is version-shaped. (Same hole the Phase 1 review closed in the scanner guard.)
      const captured = matchStrings.flatMap((matchString) =>
        [...ref.matchAll(new RegExp(matchString, 'g'))].map((m) => m.groups?.['currentValue']),
      );
      expect(
        captured,
        `expected exactly one ${depName} version captured from ${ref}, got ` +
          `${captured.length} [${captured.join(', ')}]`,
      ).toHaveLength(1);
      expect(
        captured[0],
        `the ${depName} manager matches ${ref} but captured no \`currentValue\` — Renovate ` +
          `reads the version from that named group and nowhere else, so it can no longer ` +
          `see the pin`,
      ).toBeDefined();
      // Equality against the reference tag, NOT merely `SCANNER_VERSION_SHAPE`. The
      // shape check is what the scanner guard has to settle for, because those three
      // images disagree about the leading `v` and it has no second source of truth. Here
      // there is one — `ref` — and the stronger assertion closes a hole the shape check
      // leaves open: measured, widening `…shellcheck:(?<currentValue>v[0-9]…` to
      // `…shellcheck:v?(?<currentValue>[0-9]…` captures `0.11.0` from a `v0.11.0` tag,
      // passes the shape check, and makes Renovate propose `koalaman/shellcheck:0.11.1`
      // — a tag that does not exist. Equality catches it; shape does not.
      expect(
        captured[0],
        `${depName}: captured ${JSON.stringify(captured[0])} from ${ref} — the capture must ` +
          `be the WHOLE tag, including or omitting a leading "v" exactly as the tag does, ` +
          `or Renovate will write back a reference that does not resolve`,
      ).toBe(ref.slice(ref.lastIndexOf(':') + 1));

      // Over-match: the manager must see its own image and NO sibling's. Without this,
      // widening `pipelinecomponents/ansible-lint` to `pipelinecomponents/[a-z-]+` keeps
      // every assertion above green while Renovate starts attributing yamllint's tag to
      // ansible-lint.
      for (const other of INFRA_LINTER_IMAGES) {
        if (other.depName === depName) continue;
        for (const matchString of matchStrings) {
          expect(
            new RegExp(matchString).test(other.ref),
            `the ${depName} manager also matches ${other.ref} — Renovate would attribute ` +
              `one image's tag to the other`,
          ).toBe(false);
        }
      }
    },
  );

  it('each infra linter manager is distinct from every scanner manager', async () => {
    // The failure this catches is a FOURTH image being added by copying a scanner
    // manager and forgetting to change `depNameTemplate` — which leaves two managers
    // claiming one name, so the `.toBe(1)` lookups above go red on the wrong image and
    // the real one silently loses its manager. (Reproduced once while authoring this
    // change: the shellcheck entry shipped with osv-scanner's depNameTemplate.)
    const managers = await readCustomManagers();
    const names = managers.map((m) => m.depNameTemplate).filter((n): n is string => Boolean(n));
    expect(
      names.length,
      'every customManager must declare a depNameTemplate — the guard finds them by name',
    ).toBe(managers.length);
    expect(
      [...new Set(names)].sort(),
      'two customManagers declare the same depNameTemplate',
    ).toEqual([...names].sort());
    for (const { depName } of INFRA_LINTER_IMAGES) {
      expect(names, `${depName} has no customManager in the shared preset`).toContain(depName);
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

    // No-op guard, by NAME. `≥1` is satisfied by whichever template still matches,
    // so it cannot see one template dropping out of the scan — the failure mode that
    // hid an unchecked golang pin in the Dockerfile block above. A template that
    // legitimately stops using `actions/checkout` is removed from this list, which is
    // a deliberate edit rather than a silent loss of coverage.
    expect(
      [...new Set(pins.map((p) => p.relPath))].sort(),
      'every workflow template that pins actions/checkout must be scanned — ' +
        'a NEW template pinning it must be added to CHECKOUT_TEMPLATES ' +
        '(toolchain-alignment.test.ts), and one that legitimately stops using ' +
        'actions/checkout must be removed from it',
    ).toEqual([...CHECKOUT_TEMPLATES].sort());

    const distinct = [...new Set(pins.map((p) => p.ref))];
    expect(
      distinct,
      `actions/checkout pinned to multiple versions across templates: ` +
        pins.map((p) => `${p.relPath}→${p.ref}`).join(', '),
    ).toHaveLength(1);
  });
});

/**
 * The two files that carry the `expo-doctor` pin, by repo-relative path.
 *
 * `pnpm dlx expo-doctor` floats to whatever npm calls newest, so an unpinned
 * invocation changes which checks CI runs — and what each one means — on an
 * unchanged commit. Two independent literals hold the pin, and they must move
 * together:
 *
 * - the CI invocation in `gco-mobile-ci.yml`, which every mobile repo reaches
 *   through `@v1`. A reusable workflow cannot import a constant from
 *   `create-gco-app`, so this is a literal by construction, not by choice;
 * - the semantics canary, whose whole job is to detect release-to-release drift
 *   in expo-doctor and which therefore must not drift itself.
 *
 * A canary pinned to one version while CI runs another measures nothing about
 * the version CI runs. Renovate is what keeps them equal: one manager matching
 * both paths raises one PR moving both. This guard asserts that manager still
 * reaches both files and that the two literals agree today.
 */
const EXPO_DOCTOR_PIN_PATHS = [
  'tools/create-gco-app/scripts/expo-doctor-canary.mjs',
  '.github/workflows/gco-mobile-ci.yml',
] as const;

describe('expo-doctor pin — Renovate reachability and lockstep', () => {
  it('the preset reaches both pin sites and both name the same version', async () => {
    const managers = await readCustomManagers();
    const matching = managers.filter((m) => m.depNameTemplate === 'expo-doctor');
    expect(
      matching.length,
      'expected exactly one customManager with depNameTemplate "expo-doctor" — ' +
        'a second one would raise two competing PRs, and none at all means the pin ' +
        'is invisible to Renovate (portfolio/rules/devops/security-scanning.md §2)',
    ).toBe(1);

    const manager = matching[0]!;
    const patterns = filePatternsOf(manager, 'expo-doctor');
    const matchStrings = manager.matchStrings ?? [];
    expect(patterns.length, 'the expo-doctor manager declares no file patterns').toBeGreaterThan(
      0,
    );
    expect(matchStrings.length, 'the expo-doctor manager declares no matchStrings').toBeGreaterThan(
      0,
    );

    // Real bytes from both files. A synthetic subject would sail straight through
    // a reformat of either one — `matchStrings` hardcodes the single quotes and
    // the spacing around `=` in the canary, and the `@` form in the workflow, and
    // nothing else in this package's gates enforces either.
    const captured: { relPath: string; version: string }[] = [];
    for (const relPath of EXPO_DOCTOR_PIN_PATHS) {
      const contents = await readFile(path.join(DEVKIT_ROOT, relPath), 'utf-8');

      expect(
        patterns.some((pattern) => pattern.test(relPath)),
        `no file pattern of the expo-doctor manager matches ${relPath} — Renovate ` +
          'would never open the file, so the pin would silently stop being bumped',
      ).toBe(true);

      // `matchStringsStrategy` defaults to "any", so the patterns are
      // ALTERNATIVES: the canary matches the `const` form and the workflow the
      // `expo-doctor@` form. Exactly one capture per file though — a pattern that
      // starts over-matching must not slip through.
      const versions = matchStrings.flatMap((matchString) =>
        [...contents.matchAll(new RegExp(matchString, 'g'))].map(
          (match) => match.groups?.['currentValue'],
        ),
      );
      expect(
        versions,
        `expected exactly one expo-doctor version captured from ${relPath}, got ` +
          `${versions.length} [${versions.join(', ')}]`,
      ).toHaveLength(1);
      // Two assertions, not one. A `matchString` that still MATCHES but no
      // longer names its group captures `undefined` — Renovate is blind to the
      // pin while the pattern looks like it works — and `toMatch` throws a bare
      // TypeError on `undefined`, hiding exactly the diagnosis a reader needs.
      expect(
        typeof versions[0],
        `${relPath}: the expo-doctor manager matched but captured no currentValue — ` +
          'the pattern lost its named group, so Renovate is blind to the pin ' +
          'while still appearing to work',
      ).toBe('string');
      expect(
        versions[0],
        `${relPath}: the captured expo-doctor pin is not an exact version`,
      ).toMatch(/^\d+\.\d+\.\d+$/);

      captured.push({ relPath, version: versions[0]! });
    }

    const distinct = [...new Set(captured.map((c) => c.version))];
    expect(
      distinct,
      'the expo-doctor pin disagrees between its two sites: ' +
        captured.map((c) => `${c.relPath}→${c.version}`).join(', ') +
        ' — the canary must measure the same expo-doctor CI runs',
    ).toHaveLength(1);
  });
});

/**
 * eas-cli pin. `gco-mobile-deploy.yml` installs eas-cli in two lanes, the store
 * release and the OTA update, through `expo/expo-github-action`'s `eas-version`
 * input. No lockfile covers that install, so the version is a literal
 * (`portfolio/rules/devops/cicd.md` §5), and the shared preset's eas-cli manager
 * is what keeps it current. This guard asserts that manager still captures both
 * lanes' pins, as exact versions, and that they agree.
 */
const EAS_CLI_PIN_PATH = '.github/workflows/gco-mobile-deploy.yml';

describe('eas-cli pin — Renovate reachability and lockstep', () => {
  it('the preset captures both lanes of gco-mobile-deploy.yml, one exact version', async () => {
    const managers = await readCustomManagers();
    const matching = managers.filter((m) => m.depNameTemplate === 'eas-cli');
    expect(
      matching.length,
      'expected exactly one customManager with depNameTemplate "eas-cli": none leaves the pin ' +
        'invisible to Renovate, a second raises competing PRs',
    ).toBe(1);

    const manager = matching[0]!;
    expect(
      filePatternsOf(manager, 'eas-cli').some((pattern) => pattern.test(EAS_CLI_PIN_PATH)),
      `no file pattern of the eas-cli manager matches ${EAS_CLI_PIN_PATH}`,
    ).toBe(true);

    // Real bytes: a reformat of the `with:` line would leave Renovate blind.
    const contents = await readFile(path.join(DEVKIT_ROOT, EAS_CLI_PIN_PATH), 'utf-8');
    const versions = (manager.matchStrings ?? []).flatMap((matchString) =>
      [...contents.matchAll(new RegExp(matchString, 'g'))].map(
        (match) => match.groups?.['currentValue'],
      ),
    );
    expect(
      versions,
      `expected the eas-cli pin of both lanes, the store release and the OTA update, captured ` +
        `from ${EAS_CLI_PIN_PATH}; got [${versions.join(', ')}]`,
    ).toHaveLength(2);
    for (const version of versions) {
      expect(version, 'the eas-cli manager captured no currentValue').toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(new Set(versions).size, `the two lanes pin different eas-cli versions: ${versions.join(', ')}`).toBe(1);
    // Every `eas-version:` line is one the manager captures: a lane left at `latest` is not.
    expect([...contents.matchAll(/^\s*eas-version:/gm)]).toHaveLength(versions.length);
  });
});

/** devkit's go.mod goose: the library a scaffold's go.mod requires, for `pkg/testutil`. */
async function goModGooseVersion(): Promise<string> {
  const goModPath = path.join(PKG_ROOT, 'dependencies/go/go.mod');
  const version = /^\s*github\.com\/pressly\/goose\/v3\s+(\S+)$/m.exec(await readFile(goModPath, 'utf-8'))?.[1];
  expect(version, `${goModPath}: expected a github.com/pressly/goose/v3 requirement`).toMatch(/^v\d+\.\d+\.\d+$/);
  return version!;
}

/** Where a scaffold reads the goose pin: the goose-version file its installed postgres-migrate publishes. */
const INSTALLED_PIN = `node_modules/@galanov-and-co/postgres-migrate/${path.basename(GOOSE_VERSION_FILE)}`;
/** A goose CLI reference (`…/cmd/goose@<pin>`) and what follows its `@`: a `$(…)` whole, else to a quote or space. */
const GOOSE_CLI_PIN = /pressly\/goose\/v3\/cmd\/goose@(\$\([^)]*\)|[^\s"]+)/g;
/** What each goose CLI site's pin reads: the Makefile's variable, from the install. */
const DERIVED_PINS: Record<string, string> = {
  'components/go/Makefile.eta': '$(GOOSE_VERSION)',
};
/** The Go migration program the installed postgres-migrate publishes, which the migration image builds. */
const INSTALLED_PROGRAM = 'node_modules/@galanov-and-co/postgres-migrate/go';
/** postgres-migrate's Go migration program's go.mod: the third goose pin, held equal to `goose-version`. */
const PROGRAM_GO_MOD = path.join(DEVKIT_ROOT, 'tools/postgres-migrate/go/go.mod');

/** The fields of a renovate.json packageRule that decide whether a gomod toolchain-line update is proposed. */
interface ToolchainRule {
  matchManagers?: string[];
  matchFileNames?: string[];
  matchDepTypes?: string[];
  enabled?: boolean;
  groupName?: string;
}

/**
 * What is wrong with the migration program's go.mod against the scaffold's Go, or undefined when nothing is. Its go
 * line is a floor, the lowest Go its dependencies allow; the image's builder stage runs the scaffold's Go with
 * GOTOOLCHAIN=local, so the floor may not sit above the scaffold's version. Its toolchain line names the Go the
 * image builds it with, the scaffold's: osv-scanner reads the standard library's version from it, and from the
 * go line when it is missing, which would report every advisory fixed since the floor.
 */
function programGoLineProblem(goMod: string, scaffoldGo: string): string | undefined {
  const declared = /^go (\S+)$/m.exec(goMod)?.[1];
  if (declared === undefined) return 'the program\'s go.mod has no go line';
  const parts = (v: string) => v.split('.').map(Number);
  const [a, b] = [parts(declared), parts(scaffoldGo)];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0];
    if (x !== y) {
      if (x > y) return `go ${declared} is above the scaffold's Go ${scaffoldGo}`;
      break;
    }
  }
  const toolchain = /^toolchain (\S+)$/m.exec(goMod)?.[1];
  if (toolchain !== `go${scaffoldGo}`) {
    return `its toolchain line is ${toolchain ?? 'missing'}, not the scaffold's go${scaffoldGo}`;
  }
  return undefined;
}
/** A goose version written as a go.mod requirement (`github.com/pressly/goose/v3 v3.x.y`). */
const GOOSE_REQUIRE_LITERAL = /pressly\/goose\/v3\s+v\d/;

describe('goose — the installed postgres-migrate pins every goose a scaffold runs', () => {
  it('no template carries a goose CLI version: each CLI site reads the installed pin', async () => {
    // A sweep of every template, not a list: a new site is held to the rule the day it is written.
    const templates = await collectTemplates(() => true);
    const mentioning = templates.filter((t) => t.contents.includes('pressly/goose'));
    const cliSites: string[] = [];
    for (const { relPath, contents } of mentioning) {
      for (const match of contents.matchAll(GOOSE_CLI_PIN)) {
        expect(match[1], `${relPath}: a goose CLI pin reads the installed postgres-migrate's`).toBe(DERIVED_PINS[relPath]);
        cliSites.push(relPath);
      }
      expect(contents, `${relPath}: renders goose's version from create-gco-app`).not.toContain('gooseVersion');
      expect(contents, `${relPath}: names a goose version as a go.mod requirement`).not.toMatch(GOOSE_REQUIRE_LITERAL);
    }
    // §6.4 no-op guard, by name: the sweep reached both CLI sites.
    expect([...new Set(cliSites)].sort()).toEqual(Object.keys(DERIVED_PINS).sort());
    // Every other template naming goose imports the library, whose version go.mod gives and gco-doctor's goose-version rule (gco-devkit#1002) checks.
    for (const { relPath, contents } of mentioning.filter((t) => !cliSites.includes(t.relPath))) {
      expect(contents, `${relPath}: names pressly/goose other than as the Go module import`).not.toMatch(
        /pressly\/goose(?!\/v3")/,
      );
    }
  });

  it("each CLI site reads its pin from the database package's installed postgres-migrate", async () => {
    const bound: TemplateContext = {
      ...fixtureContext,
      componentName: 'api',
      componentPath: 'server/api',
      componentDatabases: [{ type: 'postgres', name: 'core', path: 'server/postgres/core', schemas: ['core'] }],
    };
    const makefile = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/Makefile.eta'), bound);
    expect(makefile).toContain('DB_DIR := ../../server/postgres/core\n');
    expect(makefile).toContain(`GOOSE_VERSION_FILE := $(DB_DIR)/${INSTALLED_PIN}\n`);
    const dockerfile = await renderTemplate(
      path.join(TEMPLATES_DIR, 'databases/postgres/Dockerfile.eta'),
      renderContextFor('databases/postgres/Dockerfile.eta'),
    );
    // The image builds the Go migration program the installed postgres-migrate publishes, in its builder stage,
    // and runs it: its goose is the one that release's go.mod requires.
    expect(dockerfile).toContain(`RUN src=server/postgres/core/${INSTALLED_PROGRAM};`);
    expect(dockerfile).toMatch(/^FROM --platform=\$BUILDPLATFORM golang:\S+ AS migrate-builder$/m);
    expect(dockerfile).toContain('go build -trimpath -ldflags="-s -w" -o /migrate .');
    expect(dockerfile).toContain('ENTRYPOINT ["migrate", "up"]');
    expect(dockerfile).not.toContain('goose-version');
    expect(dockerfile).not.toContain('pressly/goose');
    for (const [site, output] of [['Makefile', makefile], ['Dockerfile', dockerfile]] as const) {
      expect(output.match(/goose@v\d/g), `${site} renders no goose version`).toBeNull();
    }
    // The files the sites read are the ones postgres-migrate publishes.
    const pkg = JSON.parse(await readFile(path.join(DEVKIT_ROOT, 'tools/postgres-migrate/package.json'), 'utf-8')) as {
      files: string[];
    };
    expect(pkg.files).toContain(path.basename(GOOSE_VERSION_FILE));
    expect(pkg.files).toContain(path.basename(INSTALLED_PROGRAM));
    expect(path.dirname(GOOSE_VERSION_FILE)).toBe(path.join(DEVKIT_ROOT, 'tools/postgres-migrate'));
    expect(path.dirname(path.dirname(PROGRAM_GO_MOD))).toBe(path.dirname(GOOSE_VERSION_FILE));
  });

  it("postgres-migrate's Go migration program requires the goose its goose-version pins", async () => {
    const goMod = await readFile(PROGRAM_GO_MOD, 'utf-8');
    const version = /^\s*github\.com\/pressly\/goose\/v3\s+(\S+)$/m.exec(goMod)?.[1];
    expect(version, `${PROGRAM_GO_MOD}: expected a github.com/pressly/goose/v3 requirement`).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(version, `${PROGRAM_GO_MOD}'s goose is postgres-migrate's goose-version`).toBe(GOOSE_VERSION);
    expect(programGoLineProblem(goMod, await goModVersion()), PROGRAM_GO_MOD).toBeUndefined();
  });

  it("the program's go.mod check refuses a go line above the scaffold's and a toolchain line other than it", () => {
    const tc = '\ntoolchain go1.26.10\n';
    expect(programGoLineProblem(`module m\n\ngo 1.26.0\n${tc}`, '1.26.10')).toBeUndefined();
    expect(programGoLineProblem(`module m\n\ngo 1.26.10\n${tc}`, '1.26.10')).toBeUndefined();
    expect(programGoLineProblem(`module m\n\ngo 1.26.11\n${tc}`, '1.26.10')).toMatch(/above the scaffold's Go 1\.26\.10/);
    expect(programGoLineProblem(`module m\n\ngo 1.27\n${tc}`, '1.26.10')).toMatch(/above the scaffold's Go 1\.26\.10/);
    expect(programGoLineProblem('module m\n', '1.26.10')).toMatch(/no go line/);
    expect(programGoLineProblem('module m\n\ngo 1.26.0\n', '1.26.10')).toMatch(/toolchain line is missing/);
    expect(programGoLineProblem('module m\n\ngo 1.26.0\n\ntoolchain go1.26.9\n', '1.26.10')).toMatch(
      /toolchain line is go1\.26\.9, not the scaffold's go1\.26\.10/,
    );
  });

  it("the migration image's builder never downloads a Go toolchain", async () => {
    const dockerfile = await readFile(path.join(PKG_ROOT, 'templates/databases/postgres/Dockerfile.eta'), 'utf-8');
    const builder = dockerfile.slice(dockerfile.indexOf(' AS migrate-builder'));
    expect(builder.slice(0, builder.indexOf('\nFROM '))).toMatch(/^ENV GOTOOLCHAIN=local$/m);
  });

  it("a new scaffold's go.mod requires the goose postgres-migrate pins, so gco-doctor's goose-version rule (gco-devkit#1002) passes it", async () => {
    expect(await goModGooseVersion(), "create-gco-app's go.mod goose is postgres-migrate's goose-version").toBe(GOOSE_VERSION);
    const postgresMigrateSrc = await readFile(path.join(DEVKIT_ROOT, 'tools/postgres-migrate/src/goose.ts'), 'utf-8');
    expect(postgresMigrateSrc.match(/v\d+\.\d+\.\d+/g), 'postgres-migrate writes no goose version in its source').toBeNull();
  });

  it("Renovate sees postgres-migrate's goose-version and moves it in one PR with go.mod's goose", async () => {
    const depName = 'github.com/pressly/goose/v3';
    const managers = (await readCustomManagers()).filter((m) => m.depNameTemplate === depName);
    expect(managers.length, `expected exactly one customManager with depNameTemplate "${depName}"`).toBe(1);
    const manager = managers[0]!;
    const patterns = filePatternsOf(manager, 'goose');
    const repoPath = path.relative(DEVKIT_ROOT, GOOSE_VERSION_FILE);
    expect(
      patterns.some((pattern) => pattern.test(repoPath)),
      `no file pattern of the goose manager matches ${repoPath}: the pin would never be bumped`,
    ).toBe(true);
    // go.mod is the gomod manager's: a custom manager opening it too would propose the bump twice.
    const goModPath = 'tools/create-gco-app/dependencies/go/go.mod';
    expect(patterns.some((pattern) => pattern.test(goModPath)), `the goose manager must not open ${goModPath}`).toBe(false);
    // Real bytes, not a synthetic line: a reformat of the file must turn this red.
    const contents = await readFile(GOOSE_VERSION_FILE, 'utf-8');
    const captured = (manager.matchStrings ?? []).flatMap((matchString) =>
      [...contents.matchAll(new RegExp(matchString, 'g'))].map((match) => match.groups?.['currentValue']),
    );
    expect(captured, `${repoPath}: exactly one capture, GOOSE_VERSION`).toEqual([GOOSE_VERSION]);

    const devkitRenovate = JSON.parse(await readFile(path.join(DEVKIT_ROOT, 'renovate.json'), 'utf-8')) as {
      packageRules?: { matchPackageNames?: string[]; matchFileNames?: string[]; groupName?: string }[];
    };
    const groups = (devkitRenovate.packageRules ?? []).filter((rule) => rule.matchPackageNames?.includes(depName));
    expect(groups.map((rule) => rule.groupName), `renovate.json: one packageRule groups ${depName}`).toEqual(['goose']);
    expect([...(groups[0]!.matchFileNames ?? [])].sort()).toEqual(
      [goModPath, repoPath, path.relative(DEVKIT_ROOT, PROGRAM_GO_MOD)].sort(),
    );
  });

  it("Renovate moves the program's toolchain line only in the go toolchain group, with the scaffold's Go", async () => {
    // Renovate's gomod manager proposes toolchain-line updates by default, so a rule of its own would move the
    // program's toolchain past the scaffold's Go and turn its PR red. The "go toolchain" group moves it on the same
    // branch as the scaffold's go line and every golang tag (devkit-renovate-release-age.unit.test.ts).
    const rules =
      (JSON.parse(await readFile(path.join(DEVKIT_ROOT, 'renovate.json'), 'utf-8')) as { packageRules?: ToolchainRule[] })
        .packageRules ?? [];
    const programGoMod = path.relative(DEVKIT_ROOT, PROGRAM_GO_MOD);
    const touchesToolchain = (r: ToolchainRule) =>
      (r.matchManagers === undefined || r.matchManagers.includes('gomod')) &&
      (r.matchFileNames === undefined || r.matchFileNames.includes(programGoMod)) &&
      (r.matchDepTypes === undefined || r.matchDepTypes.includes('toolchain'));
    // The last rule that decides it wins.
    const deciding = rules.filter((r) => touchesToolchain(r) && (r.enabled !== undefined || r.groupName !== undefined)).at(-1);
    expect(deciding, `renovate.json: no rule decides the gomod toolchain update of ${programGoMod}`).toBeDefined();
    expect(deciding).toMatchObject({
      matchManagers: ['gomod'],
      matchFileNames: [programGoMod],
      matchDepTypes: ['toolchain'],
      groupName: 'go toolchain',
    });
    expect(deciding?.enabled).not.toBe(false);
  });
});
