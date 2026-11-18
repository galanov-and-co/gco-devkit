/**
 * structure — an emitted Go service's Dockerfile CROSS-COMPILES; it never
 * runs the toolchain under emulation.
 *
 * A multi-arch release (`docker buildx build --platform linux/amd64,linux/arm64`)
 * has two ways to produce a correct arm64 image from an amd64 builder. One runs
 * the whole `golang` toolchain inside a QEMU-emulated arm64 rootfs — correct, and
 * measured at 4.8× the native cost. The other pins the toolchain stage to the
 * BUILD platform and lets the Go compiler do what it is good at, emitting an
 * arm64 binary from an amd64 process. The emitted Dockerfile must be the second.
 *
 * The difference is invisible to every other tier: both shapes build, both push,
 * and both produce a working image; the only symptom of the wrong one is minutes
 * of CI time. No run file builds an image or reads a Dockerfile at all.
 *
 * THIS TEST IS A STRUCTURAL PROXY, NOT THE PROOF. What actually establishes the
 * property is a real two-platform `docker buildx build` whose log shows the
 * toolchain resolving for the BUILD platform only and buildkit labelling the
 * foreign leg `linux/<build>-><target> build` — read from the build log, never
 * from the Dockerfile. That run is a manual verification step; this test is the
 * standing guard that the emitted graph still has the shape that run proved, so
 * a later template edit cannot quietly reintroduce the emulated toolchain.
 *
 * WHAT THIS ASSERTS, and why it is a graph walk rather than a substring search:
 * the property is a relation between stages, not the presence of a token. The
 * test resolves the stage that compiles the published binary (the one the final
 * stage copies it from), follows its `FROM` to the stage that
 * supplies the toolchain, and checks the platform pin THERE — so moving the
 * `go build` to an unpinned stage, or re-pointing `base`, reddens it. A grep for
 * `$BUILDPLATFORM` anywhere in the file would not.
 *
 *  1. The compiling stage takes `TARGETOS`/`TARGETARCH` as build args (buildx
 *     supplies them per requested platform) and passes BOTH to `go build` as
 *     `GOOS`/`GOARCH`. A literal (`GOOS=linux`, `GOARCH=amd64`) is a failure:
 *     that is the shape that forces emulation to be correct.
 *  2. The stage it derives from pins `--platform=$BUILDPLATFORM`, so the
 *     toolchain runs natively on the builder.
 *  3. The FINAL stage — the runtime image, the one a release actually publishes —
 *     is NOT platform-pinned. Pinning it would ship the builder's architecture to
 *     every target and is the exact defect the whole change exists to remove.
 *
 * SCENARIO COVERAGE: iterates all §9 scenarios. Go-only (`go-only`, `multi-go`)
 * and mixed (`full-stack`, `full-multi-stack`, `single-postgres`, …) renders each
 * assert the contract on every emitted Go Dockerfile; Node-only and empty
 * renders (`root-only`, `single-worker`, `frontend-only`, `mobile-only`, …)
 * assert the absence sentinel — no Go Dockerfile is emitted at all. The no-op
 * guard names the scenarios that MUST contribute a Dockerfile, so a rename that
 * makes the walk find nothing cannot read as a pass.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveDatabasePath } from '../../src/add.js';
import {
  cleanupDir,
  d1Dir,
  frontendDir,
  generateViaCreate,
  goDir,
  mobileDir,
  SCENARIOS,
  workerDir,
  type GeneratedScaffold,
} from '../harness/index.js';

/** Scenarios that must contribute ≥1 Go Dockerfile — the no-op guard's anchor. */
const GO_SCENARIOS = ['go-only', 'multi-go', 'full-stack', 'full-multi-stack'] as const;

interface Stage {
  /** Stage name from `AS <name>`, or undefined for an unnamed stage. */
  readonly name?: string;
  /** Everything after `FROM ` on the FROM line, e.g. `--platform=$BUILDPLATFORM golang:1.26-alpine AS base`. */
  readonly fromLine: string;
  /** The image/stage reference this stage derives from, flags stripped. */
  readonly base: string;
  /** Whether the FROM line carries a `--platform=` flag, and its value. */
  readonly platform?: string;
  /** Instruction lines belonging to this stage (excluding its own FROM). */
  readonly body: readonly string[];
}

/**
 * Split a Dockerfile into its stage graph. Continuation lines (`\` at EOL) are
 * folded into one logical instruction first, so a `RUN` broken across lines is
 * matched as written rather than by its first fragment.
 */
function parseStages(contents: string): Stage[] {
  const logical: string[] = [];
  let pending = '';
  for (const raw of contents.split('\n')) {
    const line = raw.trimEnd();
    if (line.trimStart().startsWith('#')) continue;
    if (line.endsWith('\\')) {
      pending += `${line.slice(0, -1)} `;
      continue;
    }
    logical.push((pending + line).trim());
    pending = '';
  }
  if (pending.trim().length > 0) logical.push(pending.trim());

  const stages: Stage[] = [];
  for (const line of logical) {
    const from = /^FROM\s+(.+)$/i.exec(line);
    if (from) {
      const rest = from[1]!;
      // Quotes are stripped: `--platform="$BUILDPLATFORM"` is legal Dockerfile and
      // must not fail the pin assertion with a message about the wrong platform.
      const platform = /--platform=(\S+)/.exec(rest)?.[1]?.replace(/^["']|["']$/g, '');
      const withoutFlags = rest.replace(/--\S+\s+/g, '');
      const [base, , name] = withoutFlags.split(/\s+/);
      stages.push({
        name,
        fromLine: rest,
        base: base!,
        platform,
        body: [],
      });
    } else if (stages.length > 0 && line.length > 0) {
      (stages[stages.length - 1]!.body as string[]).push(line);
    }
  }
  return stages;
}

/** One emitted Go component Dockerfile: its project-relative path and contents. */
interface GoDockerfile {
  readonly repoPath: string;
  readonly contents: string;
}

/** Never descended, at any depth: never source, always expensive. */
const WALK_SKIP_ANYWHERE = new Set(['node_modules', '.git']);

/** Build-output directory names — skipped only where they cannot be a component. */
const WALK_SKIP_BELOW_COMPONENT = new Set(['dist', '.astro', 'vendor']);

/** Stand-in component name, used only to read the shape of a path convention. */
const PROBE = '__probe__';

/**
 * Every component-root convention, taken FROM the conventions rather than
 * restated beside them: the five `<type>Dir` helpers plus both database paths.
 * A literal depth threshold here was wrong in exactly the way this file has been
 * chasing all along — the families are not all the same depth. `frontend/<n>`,
 * `server/<n>` and `mobile/<n>` put a component root at depth 2, while
 * `edge/workers/<n>`, `edge/d1/<n>` and `server/postgres/<n>` put one at depth 3,
 * so a single number is necessarily wrong for one half. If a convention moves,
 * this set moves with it.
 */
const COMPONENT_ROOTS: readonly string[] = [
  frontendDir(PROBE),
  workerDir(PROBE),
  goDir(PROBE),
  d1Dir(PROBE),
  mobileDir(PROBE),
  resolveDatabasePath('d1', PROBE),
  resolveDatabasePath('postgres', PROBE),
];

/** The directories a component root can sit directly inside. */
const COMPONENT_ROOT_PARENTS: ReadonlySet<string> = new Set(
  COMPONENT_ROOTS.map((p) => path.posix.dirname(p)),
);

/** Depth of the shallowest component root — below this, nothing can be one. */
const SHALLOWEST_COMPONENT_ROOT_DEPTH = Math.min(
  ...COMPONENT_ROOTS.map((p) => p.split('/').length),
);

/**
 * Is this directory a place a COMPONENT can live, rather than build output?
 *
 * A build-output name is skipped only when it can be neither — which is what
 * keeps a component from being hidden by its own name. Component names get no
 * character or reserved-word validation on either the `create` or the `add` path,
 * and `VALID_DB_NAME` accepts `dist` and `vendor`, so `edge/workers/dist`,
 * `edge/d1/vendor` and `server/vendor` are all reachable states — and every one
 * of them satisfies a component-root shape.
 */
function couldBeComponentRoot(rel: string): boolean {
  return (
    rel.split('/').length <= SHALLOWEST_COMPONENT_ROOT_DEPTH ||
    COMPONENT_ROOT_PARENTS.has(path.posix.dirname(rel))
  );
}

/**
 * Every file named `Dockerfile` in a scaffold, as project-relative POSIX paths.
 *
 * The walk is what makes the absence assertions real. Deriving "no Go Dockerfile
 * was emitted" from the scenario's own component list is a tautology — it restates
 * the input and touches no filesystem, so it holds just as happily when the
 * scaffolder emits a Go Dockerfile it should not have.
 *
 * WHAT IS SKIPPED: `node_modules` and `.git` at any depth. A build-output name
 * (`dist`, `.astro`, `vendor`) is skipped only where `couldBeComponentRoot` says
 * no component could live — so `frontend/main/dist` and `server/api/vendor` are
 * skipped, while `server/vendor`, `edge/workers/dist`, `edge/d1/vendor` and
 * `server/postgres/dist` are all descended, because each of those IS a legal
 * component root. The rule descends more than strictly necessary and that is the
 * intended direction: a wasted readdir costs milliseconds, a hidden component
 * root costs the guard.
 *
 * `entry.isDirectory()` is FALSE for a symlink to a directory, so symlinked trees
 * are not descended. That is inert for the pre-install structure scaffolds this file
 * walks — nothing in a freshly rendered project is a directory symlink, and the
 * one thing that would be (`node_modules/.pnpm` links) is skipped anyway — but it
 * is a real limit, not an oversight: do not assume this walk follows links.
 */
async function findDockerfiles(dir: string, rel = ''): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const childRel = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) {
      if (WALK_SKIP_ANYWHERE.has(entry.name)) continue;
      if (WALK_SKIP_BELOW_COMPONENT.has(entry.name) && !couldBeComponentRoot(childRel)) continue;
      found.push(...(await findDockerfiles(path.join(dir, entry.name), childRel)));
    } else if (entry.name === 'Dockerfile') {
      found.push(childRel);
    }
  }
  return found;
}

/**
 * The Dockerfiles that sit where a Go component's Dockerfile sits, discovered on
 * DISK. Shape-matched (`<goDir root>/<anything>/Dockerfile`) rather than looked up
 * by the scenario's component names, so a Go image emitted under a name the
 * scenario never asked for is still caught by the absence assertions.
 */
const GO_DOCKERFILE_SHAPE = new RegExp(`^${goDir('([^/]+)')}/Dockerfile$`);

/** One scaffold's walk: everything it found, and the Go-shaped subset it read. */
interface WalkResult {
  /** EVERY Dockerfile the walk found, unfiltered — the no-op proof's subject. */
  readonly all: readonly string[];
  readonly go: readonly GoDockerfile[];
}

async function walkScaffold(scaffold: GeneratedScaffold): Promise<WalkResult> {
  const all = (await findDockerfiles(scaffold.projectDir)).sort();
  const go: GoDockerfile[] = [];
  for (const repoPath of all.filter((p) => GO_DOCKERFILE_SHAPE.test(p))) {
    go.push({
      repoPath,
      contents: await readFile(path.join(scaffold.projectDir, repoPath), 'utf-8'),
    });
  }
  return { all, go };
}

/**
 * Scenarios whose scaffold emits NO Dockerfile at all, so the sentinel's no-op
 * proof asserts an explicit zero rather than "≥1".
 *
 * Same membership, and the same reason, as `NO_BUILD_SCENARIOS` in
 * `structure-dangling-refs`: `root-only`'s compose carries traefik and nothing buildable,
 * and mobile is a compose opt-out (design §5.17), so neither scaffold contains a
 * Dockerfile for the walk to find.
 */
const NO_DOCKERFILE_SCENARIOS = new Set(['root-only', 'mobile-only']);

describe('structure — an emitted Go Dockerfile cross-compiles, never emulates (all scenarios) [structure]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();
  const walks = new Map<string, WalkResult>();

  beforeAll(async () => {
    for (const scenario of SCENARIOS) {
      const scaffold = await generateViaCreate(scenario, { generateLockfile: false });
      scaffolds.set(scenario.slug, scaffold);
      walks.set(scenario.slug, await walkScaffold(scaffold));
    }
  }, 600_000);

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  for (const scenario of SCENARIOS) {
    const expectedPaths = scenario.components
      .filter((c) => c.type === 'go')
      .map((c) => path.posix.join(goDir(c.name), 'Dockerfile'))
      .sort();

    if (expectedPaths.length === 0) {
      // Absence sentinel. Its no-op proof is the walk's OWN unfiltered result — a
      // count taken from anywhere else (a second readdir, the scenario definition)
      // stays green when the walk returns nothing at all, which is the one failure
      // the sentinel is the sole guard against.
      it(`${scenario.slug} — emits no Go Dockerfile`, () => {
        const walk = walks.get(scenario.slug)!;
        if (NO_DOCKERFILE_SCENARIOS.has(scenario.slug)) {
          expect(
            walk.all,
            `${scenario.slug} is documented as emitting no Dockerfile at all`,
          ).toEqual([]);
        } else {
          expect(
            walk.all.length,
            `${scenario.slug}: the walk found no Dockerfile anywhere — it is not searching, ` +
              `so "no Go Dockerfile" proves nothing`,
          ).toBeGreaterThan(0);
        }
        expect(
          walk.go.map((d) => d.repoPath),
          `${scenario.slug}: a Go-shaped Dockerfile was emitted for a project with no Go component`,
        ).toEqual([]);
      });
      continue;
    }

    it(`${scenario.slug} — every Go Dockerfile compiles natively and targets the requested platform`, () => {
      const emitted = walks.get(scenario.slug)!.go;
      // Disk vs. the scenario's spec — not a count against itself.
      expect(
        emitted.map((d) => d.repoPath),
        `${scenario.slug}: the Go Dockerfiles on disk do not match the components asked for`,
      ).toEqual(expectedPaths);

      for (const { repoPath, contents } of emitted) {
        const stages = parseStages(contents);
        const byName = new Map(
          stages.filter((s) => s.name).map((s) => [s.name!.toLowerCase(), s]),
        );

        // ── The stage that compiles the published binary ────────────────────
        // Followed from the runtime image's `COPY --from=`, not found by
        // searching every stage for `go build`: the `dev` stage also runs one
        // to warm its build cache, and that build never reaches the release.
        const runtime = stages[stages.length - 1]!;
        const copiedFrom = runtime.body.flatMap((l) => {
          const m = /^COPY\b.*--from=(\S+)/.exec(l);
          const stage = m ? byName.get(m[1]!.toLowerCase()) : undefined;
          return stage ? [stage] : [];
        });
        const compiling = copiedFrom.filter((s) =>
          s.body.some((l) => /^RUN\b.*\bgo build\b/.test(l)),
        );
        expect(
          compiling.length,
          `${repoPath}: expected the final stage to copy from exactly one stage running 'go build'`,
        ).toBe(1);
        const build = compiling[0]!;
        const goBuild = build.body.find((l) => /^RUN\b.*\bgo build\b/.test(l))!;

        // 1a. buildx's per-platform args are declared, so they are substituted.
        for (const arg of ['TARGETOS', 'TARGETARCH']) {
          expect(
            build.body.some((l) => new RegExp(`^ARG\\s+.*\\b${arg}\\b`).test(l)),
            `${repoPath}: stage '${build.name ?? '<unnamed>'}' must declare ARG ${arg} — ` +
              `without it buildx's value is not in scope and the substitution is empty`,
          ).toBe(true);
        }

        // 1b. …and the compiler is driven BY them, not by a literal.
        expect(
          goBuild,
          `${repoPath}: 'go build' must take GOOS from buildx's TARGETOS`,
        ).toMatch(/\bGOOS=\$\{?TARGETOS\}?/);
        expect(
          goBuild,
          `${repoPath}: 'go build' must take GOARCH from buildx's TARGETARCH — ` +
            `a fixed or omitted GOARCH compiles for the BUILDER's architecture`,
        ).toMatch(/\bGOARCH=\$\{?TARGETARCH\}?/);

        // ── 2. The toolchain it derives from runs on the BUILD platform ─────
        const toolchain = byName.get(build.base.toLowerCase()) ?? build;
        expect(
          toolchain.platform,
          `${repoPath}: the toolchain stage '${toolchain.name ?? '<unnamed>'}' ` +
            `(${toolchain.fromLine}) must pin --platform=$BUILDPLATFORM, or the arm64 ` +
            `leg runs an emulated toolchain`,
        ).toMatch(/^\$\{?BUILDPLATFORM\}?$/);

        // ── 3. The published runtime image is NOT pinned ────────────────────
        expect(
          runtime.platform,
          `${repoPath}: the final stage '${runtime.name ?? '<unnamed>'}' must NOT be ` +
            `platform-pinned — pinning it publishes the builder's architecture to every target`,
        ).toBeUndefined();
        expect(
          runtime.base,
          `${repoPath}: the final stage must be the runtime image, not a toolchain stage`,
        ).not.toMatch(/^golang:/);
      }
    });
  }

  it('no-op guard — the walk found a real Go Dockerfile on disk in every Go scenario', () => {
    for (const slug of GO_SCENARIOS) {
      const emitted = walks.get(slug)!.go;
      // Named scenarios, not a count: `GO_SCENARIOS` is a fixed list, so a walk that
      // stopped finding anything cannot hide behind the other scenarios' results.
      expect(emitted.length, `${slug}: the walk found no Go Dockerfile`).toBeGreaterThan(0);
      for (const { repoPath, contents } of emitted) {
        expect(contents.length, `${repoPath} is empty`).toBeGreaterThan(0);
        expect(parseStages(contents).length, `${repoPath}: no stages parsed`).toBeGreaterThan(1);
      }
    }
  });
});
