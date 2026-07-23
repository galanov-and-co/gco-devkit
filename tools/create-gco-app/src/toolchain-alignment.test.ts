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
  'components/frontend/Dockerfile.eta',
  'components/worker/Dockerfile.eta',
  'databases/d1/Dockerfile.eta',
  'databases/postgres/Dockerfile.eta',
] as const;

const NODE_FROM = /^FROM\s+node:(\S+)/gm;
const GOLANG_FROM = /^FROM\s+golang:(\S+)/gm;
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
function filePatternsOf(manager: CustomManager): RegExp[] {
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
    'the corepack manager declares neither fileMatch nor managerFilePatterns',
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
          path.join(TEMPLATES_DIR, 'components/worker/Dockerfile.eta'),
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
