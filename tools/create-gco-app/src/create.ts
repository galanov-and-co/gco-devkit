/**
 * createProject() — the main orchestrator for the `create` command.
 *
 * Step-by-step flow (the numbers match the comments in the body):
 * 1. Pre-flight: target dir must not exist or be empty
 * 2. Create target dir
 * 3. Build the root template context
 * 4. Write root manifest (package.json + .gco.spec.json)
 * 5. Scaffold root files from templates/root/ (including e2e/)
 * 6. Write initial assembled config files
 * 7. Add DB resources (before components, so compose wiring sees them)
 * 8. Add components via addComponent() — each go component runs
 *    `go mod tidy` internally so `go.sum` is in place by the end.
 * 9. Render GitHub workflows from templates/.github/workflows/, then seed the
 *    project's wiki section when a gco-wiki checkout is reachable
 * 10. pnpm install (if options.install), then `pnpm openapi:codegen` when a worker or go is present, then each released
 *     node package's `release-deps.txt` (`scripts/release-deps.mjs`). From here on
 *     every command runs where no repository but the tree itself is discoverable, so none reaches an enclosing one
 * 11. git init + initial commit (if options.git), then the git hooks (if options.install too)
 * 12. Preview the work-tracking schema for the new repository (if options.git) —
 *     ALWAYS a dry run, never `--apply`; the outcome is reported, never thrown
 */

import { readdir, mkdir, readFile, writeFile, copyFile, symlink, lstat, readlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { areaProblem, assertNotReservedRouteName, isWithoutArea } from './engine/api-prefix.js';
import { websiteDomainProblem } from './engine/website-host.js';
import { assertWorkerNamesFit } from './engine/worker-names.js';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { componentTypesPresent, renderTemplate } from './engine/template.js';
import { nodeReleaseAgeDeps } from './release-age/node-deps.js';
import {
  installWithReleaseAgeRetry,
  type InstallResult,
  type ReleaseAgeDeps,
} from './release-age/retry.js';
import type { Component, TemplateContext } from './engine/template.js';
import {
  addComponent,
  addDatabase,
  findAmbiguouslyUnbound,
  inferImplicitBinding,
  resolveComponentPath,
  resolveDatabasePath,
} from './add.js';
import type { AmbiguouslyUnboundComponent, ComponentType } from './add.js';
import { assertOnePostgresDatabase, withBoundDatabases } from './manifest/bindings.js';
import { withAddress, withHostClasses, withI18n, withWebsiteDomain } from './manifest/write.js';
import type { BackendAddress } from './manifest/write.js';
import { classNameProblem, hostClassName } from './manifest/classes.js';
import { DEFAULT_I18N, readCheckedManifest } from './manifest/read.js';
import type { DatabaseResource, DatabaseType, I18nBlock } from './manifest/read.js';
import type { TokenSecretSpec } from './manifest/token-secret.js';
import { dropUnshippedLanguages, requireMaxTierShape, syncProduct } from './i18n/product.js';
import { SPEC_FILENAME } from './manifest/find.js';
import { RELEASE_DEPS_SCRIPT, renderWorkflows } from './scaffold/project-files/workflows.js';
import { seedProjectWiki } from './scaffold/wiki-seed.js';
import { templateDestPath } from './scaffold/template-path.js';
import { assertDatabaseName, firstSchemaFor } from './scaffold/postgres-schemas.js';
import { applyIssueSchema, type CommandRunner } from './scaffold/apply-issue-schema.js';
import {
  applyRunEnvironment,
  outsideAnyRepository,
  type RunEnvironment,
} from './scaffold/outside-any-repository.js';
import type { ApplyIssueSchemaResult } from './scaffold/apply-issue-schema.js';
import { namedCatalogsFor } from './dependencies/named-catalogs.js';
import { getDependencySources, overridesFor } from './dependencies/sources.js';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, '../templates');

export interface CreateOptions {
  projectName: string;
  org: string;
  domain: string;
  /** Absolute path where the project is created */
  targetDir: string;
  /**
   * The spec's `i18n` block, written as given; omitted, `DEFAULT_I18N` (`maxTier: 1`). It must be of the `maxTier`
   * shape: the templates read their languages from what `gco-i18n sync` writes.
   */
  i18n?: I18nBlock;
  /** The spec's `cloudflareTokenSecret` (`--cloudflare-token-secret`); omitted, the spec holds none. */
  cloudflareTokenSecret?: TokenSecretSpec | undefined;
  /**
   * The workers, of `components.worker` or `durableObjects`, that take the i18n part (`--i18n`); every other worker
   * carries no i18n.
   */
  localizedWorkers?: string[];
  /**
   * The hosts of Durable Object classes to create (`--durable-object`), each a worker of role `durable-object` with
   * the class of its own name (`tenant` → `Tenant`). Their names are unique with every other component's.
   */
  durableObjects?: string[];
  /**
   * The websites, of `components.website`, that serve at the root of a host of their own (`--website-domain`): each
   * one's manifest entry records that `domain`. Every other website serves on `domain`.
   */
  websiteDomains?: Readonly<Record<string, string>>;
  /**
   * The API area of a backend, of `components.worker` or `components.go` (`--area`): it serves at `/api/<area>`. A
   * backend with no entry here or in `internal` keeps the address of a project from before areas (`apiPrefix`); the
   * command refuses it.
   */
  areas?: Readonly<Record<string, string>>;
  /** The backends with no public address (`--internal`). */
  internal?: readonly string[];
  components: {
    website?: string[];
    worker?: string[];
    go?: string[];
    mobile?: string[];
  };
  databases: {
    d1?: string[];
    postgres?: string[];
  };
  /** Run pnpm install after scaffolding */
  install: boolean;
  /** Run git init + initial commit */
  git: boolean;
  /**
   * Seed the project's section into a reachable `gco-wiki` checkout (default:
   * true). Set false for throwaway scaffolds (e.g. the dev-scaffold script) so a
   * disposable `dev-app` is never written into the real corpus under a
   * `GCO_WIKI_PATH` / workspace walk-up.
   */
  seedWiki?: boolean;
  /**
   * Run `go mod tidy` in each go component (default: true). Set false where the
   * tree must be the generator's output alone: tidy's `go.sum` and `go.mod`
   * rewrite depend on the host's Go toolchain and the module proxy.
   */
  goModTidy?: boolean;
  /**
   * The command runner step 12 hands to `applyIssueSchema`. Injected by tests;
   * production passes nothing and the module shells out for real.
   *
   * It exists because step 12 is otherwise unreachable from any test: it is the
   * one branch gated on `git`, and every scaffold a test performs runs
   * `--no-git` (gco-devkit#454). A line no test can reach is a line that can be
   * deleted with every gate still green.
   */
  runIssueSchemaCommand?: CommandRunner;
  /**
   * Runs one `pnpm` command in the target directory: steps 10 and 11 call it. Injected by tests,
   * which stand in for the registry install; production passes nothing and spawns `pnpm`. `environment` is applied
   * over the inherited environment: every call passes `outsideAnyRepository`.
   */
  runPnpmCommand?: (
    targetDir: string,
    args: string[],
    environment: RunEnvironment,
  ) => Promise<void>;
}

// ─── File helpers ────────────────────────────────────────────────────────────

/**
 * Recursively collect all file paths inside a directory.
 * Returns paths relative to `dir`.
 */
async function collectFiles(dir: string): Promise<string[]> {
  const results: string[] = [];

  async function walk(current: string, rel: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
      const entryAbs = path.join(current, entry.name);

      if (entry.isDirectory()) {
        await walk(entryAbs, entryRel);
      } else {
        results.push(entryRel);
      }
    }
  }

  await walk(dir, '');
  return results;
}

// ─── Files to skip during root scaffold (assembled dynamically) ───────────────

/**
 * Root-template paths (relative to `templates/root/`) that are assembled
 * dynamically — never copied verbatim. Matched by full relative path, not
 * basename, so `package.json.eta` at the root is skipped while
 * `e2e/package.json.eta` is rendered normally.
 */
const ROOT_SKIP_ALWAYS = new Set([
  // manifest lives at project root (dot-prefixed) — written in writeInitialConfigs
  '.github/release-please-manifest.json.eta',
  'pnpm-workspace.yaml.eta',
  'lefthook.yml.eta',
  'compose.yaml.eta',
  // package.json written manually by writeRootManifest
  'package.json.eta',
  // written by renderWorkflows, beside the workflow that runs it
  RELEASE_DEPS_SCRIPT,
]);

// ─── Pre-flight ───────────────────────────────────────────────────────────────

async function preflight(targetDir: string): Promise<void> {
  if (existsSync(targetDir)) {
    let entries: string[];
    try {
      entries = await readdir(targetDir);
    } catch {
      entries = [];
    }
    if (entries.length > 0) {
      throw new Error(`Target directory "${targetDir}" already exists and is not empty.`);
    }
  }
}

// ─── Root manifest ────────────────────────────────────────────────────────────

async function writeRootManifest(
  targetDir: string,
  options: Pick<CreateOptions, 'projectName' | 'org' | 'domain' | 'cloudflareTokenSecret'> & { i18n: I18nBlock },
  context: TemplateContext,
): Promise<void> {
  const pkgTemplatePath = path.join(TEMPLATES_DIR, 'root', 'package.json.eta');
  const pkgContent = await renderTemplate(pkgTemplatePath, context);
  await writeFile(path.join(targetDir, 'package.json'), pkgContent, 'utf-8');

  // `name` is the project identity — the project (directory) name. The CLI
  // derives `targetDir` from `projectName` (`path.resolve(cwd, projectName)`),
  // so this equals the directory name in normal use while staying consistent
  // with `package.json`'s `name`. It is the authoritative identity field
  // (gco-doctor hard-errors when absent), so it must be emitted here and
  // survive every `writeManifest` round-trip.
  // Key order matches `writeManifest`'s fixed re-emit, so the first `gco add`
  // produces no spurious diff.
  const spec = {
    name: options.projectName,
    org: options.org,
    domain: options.domain,
    i18n: options.i18n,
    cloudflareTokenSecret: options.cloudflareTokenSecret,
    components: [],
    databases: [],
  };

  await writeFile(
    path.join(targetDir, SPEC_FILENAME),
    JSON.stringify(spec, null, 2) + '\n',
    'utf-8',
  );
}

// ─── Root scaffold ────────────────────────────────────────────────────────────

async function scaffoldRoot(targetDir: string, context: TemplateContext): Promise<void> {
  const rootTemplateDir = path.join(TEMPLATES_DIR, 'root');
  const allFiles = await collectFiles(rootTemplateDir);

  // Gate: per-project OpenAPI specs only emit when at least one consumer
  // (worker → orval, go → oapi-codegen) is requested.
  const hasOpenapiConsumer =
    Boolean(context.hasComponentType?.worker) || Boolean(context.hasComponentType?.go);

  for (const relPath of allFiles) {
    // `.gitkeep` files are git placeholders for empty template dirs — never copy
    if (path.basename(relPath) === '.gitkeep') continue;
    if (ROOT_SKIP_ALWAYS.has(relPath)) continue;
    if (relPath.startsWith('packages/openapi/') && !hasOpenapiConsumer) continue;

    const destRelPath = templateDestPath(relPath);
    const srcPath = path.join(rootTemplateDir, relPath);
    const destPath = path.join(targetDir, destRelPath);

    await mkdir(path.dirname(destPath), { recursive: true });

    const srcStat = await lstat(srcPath);
    if (srcStat.isSymbolicLink()) {
      await symlink(await readlink(srcPath), destPath);
    } else if (relPath.endsWith('.eta')) {
      const rendered = await renderTemplate(srcPath, context);
      await writeFile(destPath, rendered, 'utf-8');
    } else {
      await copyFile(srcPath, destPath);
    }
  }

  // CLAUDE.md → AGENTS.md is created here, not shipped as a template symlink. AGENTS.md is
  // rendered from `AGENTS.md.eta`, so a symlink in the template tree has no target there, and
  // GitHub's action downloader refuses a repository carrying a dangling symlink — which broke
  // every `gco-devkit@v1` action consumer (gco-devkit#476).
  await symlink('AGENTS.md', path.join(targetDir, 'CLAUDE.md'));
}

// ─── Initial config files (assembled, not from templates) ────────────────────

async function writeInitialConfigs(targetDir: string, context: TemplateContext): Promise<void> {
  // pnpm-workspace.yaml — start with empty packages + full catalog from template
  const workspaceTemplatePath = path.join(TEMPLATES_DIR, 'root', 'pnpm-workspace.yaml.eta');
  // Render with an empty components list so we get just the catalog + e2e.
  // `packages/openapi` is a static root package (like e2e), emitted whenever
  // an OpenAPI consumer (worker → orval, go → oapi-codegen) is present.
  const hasOpenapiConsumer =
    Boolean(context.hasComponentType?.worker) || Boolean(context.hasComponentType?.go);
  // `components` is blanked for the PACKAGES list (the `add` path appends those
  // one at a time), but the named catalogs are decided here and never revisited
  // by a re-render, so they are derived from the REAL component list before it
  // is blanked. Dropping the mobile-only catalogs out of a non-mobile project is
  // what keeps `catalogs.expo` equivalent to a mobile component, which is the
  // pair `gco-doctor`'s `expo-notifier` rule reads together — see
  // `dependencies/named-catalogs.ts`.
  // Resolved here rather than left to `renderTemplate`'s own fallback, and this
  // is not stylistic: that fallback fires on `context.dependencies === undefined`
  // and injects the FULL source catalogs, so a narrowing expressed as anything
  // less than a complete replacement object is silently discarded and the render
  // still succeeds. The first attempt at this gate was exactly that no-op. See
  // the note on `renderTemplate`.
  const sources = context.dependencies ?? (await getDependencySources());
  // The overrides are narrowed the same way and for the same reason: decided
  // here, from the real component and database lists, and never revisited by a
  // re-render — `add` inserts them itself when a project gains the first
  // component or database that calls for one.
  const dependencies = {
    ...sources,
    catalogs: namedCatalogsFor(sources.catalogs, context.components ?? []),
    overrides: overridesFor(context.components ?? [], context.databases ?? []),
  };
  const workspaceContent = await renderTemplate(workspaceTemplatePath, {
    ...context,
    dependencies,
    components: [],
    hasComponentType: {
      website: false,
      worker: false,
      go: false,
    },
    hasOpenapiPackage: hasOpenapiConsumer,
  });
  await writeFile(path.join(targetDir, 'pnpm-workspace.yaml'), workspaceContent, 'utf-8');

  // compose.yaml — base structure (traefik only, no includes, no website services)
  const composeTemplatePath = path.join(TEMPLATES_DIR, 'root', 'compose.yaml.eta');
  const composeContent = await renderTemplate(composeTemplatePath, {
    ...context,
    components: [],
    hasComponentType: {
      website: false,
      worker: false,
      go: false,
    },
  });
  await writeFile(path.join(targetDir, 'compose.yaml'), composeContent, 'utf-8');

  // lefthook.yml — render from template so the per-template defaults
  // (notably the gco-doctor pre-push hook) survive. `updateLefthook` then
  // amends per-component hooks during addComponent.
  const lefthookTemplatePath = path.join(TEMPLATES_DIR, 'root', 'lefthook.yml.eta');
  const lefthookContent = await renderTemplate(lefthookTemplatePath, {
    ...context,
    components: [],
    hasComponentType: {
      website: false,
      worker: false,
      go: false,
    },
  });
  await writeFile(path.join(targetDir, 'lefthook.yml'), lefthookContent, 'utf-8');

  const githubDir = path.join(targetDir, '.github');
  await mkdir(githubDir, { recursive: true });

  // .github/release-please-config.json — initial structure with separator/tag settings
  const releasePleaseConfig = {
    $schema: 'https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json',
    packages: {},
    // Release-please applies this label as it opens each release pull request, which is
    // how that pull request passes the scaffolded `Issue Reference` check
    // (`portfolio/rules/work-tracking.md` §6). Without it, every release fails the check.
    'extra-label': 'bot',
    'changelog-sections': [
      { type: 'feat', section: 'Features' },
      { type: 'fix', section: 'Bug Fixes' },
      { type: 'perf', section: 'Performance Improvements' },
      { type: 'deps', section: 'Dependencies' },
      { type: 'revert', section: 'Reverts' },
      { type: 'docs', section: 'Documentation', hidden: false },
      { type: 'style', section: 'Styles', hidden: false },
      { type: 'chore', section: 'Miscellaneous Chores', hidden: false },
      { type: 'refactor', section: 'Code Refactoring', hidden: false },
      { type: 'test', section: 'Tests', hidden: false },
      { type: 'build', section: 'Build System', hidden: false },
      { type: 'ci', section: 'Continuous Integration', hidden: false },
    ],
    'separate-pull-requests': true,
    'tag-separator': '-',
    'include-component-in-tag': true,
    'bump-minor-pre-major': false,
    'bump-patch-for-minor-pre-major': false,
    draft: false,
    prerelease: false,
  };
  await writeFile(
    path.join(githubDir, 'release-please-config.json'),
    JSON.stringify(releasePleaseConfig, null, 2) + '\n',
    'utf-8',
  );

  // .release-please-manifest.json — empty manifest at project root (dot-prefixed)
  await writeFile(path.join(targetDir, '.release-please-manifest.json'), '{}\n', 'utf-8');
}

// ─── pnpm install ─────────────────────────────────────────────────────────────

/**
 * A runner for one `pnpm` command in the target directory. An `install` has its output piped through to this
 * process's and kept, so a failure on a version still inside the release-age gate can be read, waited out and retried
 * (`release-age/retry.ts`, gco-devkit#1372); every other command inherits the terminal. Tests pass `releaseAge`.
 */
export function pnpmRunner(
  releaseAge?: ReleaseAgeDeps,
): (targetDir: string, args: string[], environment: RunEnvironment) => Promise<void> {
  return async (targetDir, args, environment) => {
    const env = applyRunEnvironment(environment);
    const command = { cwd: targetDir, args, env };
    const result =
      args[0] === 'install'
        ? await installWithReleaseAgeRetry(
            () => spawnPnpm({ ...command, capture: true }),
            releaseAge ??
              nodeReleaseAgeDeps({
                cwd: targetDir,
                env,
                log: (line) => {
                  console.error(line);
                },
              }),
          )
        : await spawnPnpm({ ...command, capture: false });
    if (result.exitCode !== 0) {
      throw new Error(`pnpm ${args.join(' ')} exited with code ${String(result.exitCode)}`);
    }
  };
}

const runPnpm = pnpmRunner();

async function spawnPnpm(command: {
  cwd: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  capture: boolean;
}): Promise<InstallResult> {
  const { spawn } = await import('node:child_process');

  return new Promise<InstallResult>((resolve, reject) => {
    const child = spawn('pnpm', command.args, {
      cwd: command.cwd,
      env: command.env,
      // No stdin for a captured install: on a terminal's, pnpm 12 asks whether to exempt a version inside the
      // release-age gate, cannot read the answer over a piped stdout, and fails with another error than the one the
      // retry reads.
      stdio: command.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      shell: false,
    });
    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      process.stdout.write(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ exitCode: code, output });
    });
  });
}

// ─── git init ────────────────────────────────────────────────────────────────

/** `environment` keeps an inherited `GIT_DIR`, `GIT_INDEX_FILE` or `git -c` config from reaching another repository. */
async function runGitInit(targetDir: string, environment: RunEnvironment): Promise<void> {
  const env = applyRunEnvironment(environment);
  await execFileAsync('git', ['init'], { cwd: targetDir, env });
  await execFileAsync('git', ['add', '-A'], { cwd: targetDir, env });
  await execFileAsync('git', ['commit', '-m', 'chore: initial scaffold'], { cwd: targetDir, env });
}

// ─── Main orchestrator ────────────────────────────────────────────────────────

/** A worker (orval) or a go service (oapi-codegen) consumes `packages/openapi`. */
function hasOpenapiConsumer(context: TemplateContext): boolean {
  return context.hasComponentType?.worker === true || context.hasComponentType?.go === true;
}

/**
 * Whether release-please releases a node package of the project: one that commits a `release-deps.txt`. The filter
 * `scripts/release-deps.mjs` applies to `.github/release-please-config.json`.
 */
async function releasesNodePackage(targetDir: string): Promise<boolean> {
  const config = JSON.parse(await readFile(path.join(targetDir, '.github', 'release-please-config.json'), 'utf-8')) as {
    'release-type'?: string;
    packages?: Record<string, { 'release-type'?: string }>;
  };
  return Object.values(config.packages ?? {}).some(
    (pkg) => (pkg['release-type'] ?? config['release-type'] ?? 'node') === 'node',
  );
}

/** Printed when `createProject` returns `openapiCodegenPending` (gco-devkit#659). */
export const OPENAPI_CODEGEN_PENDING_NOTICE =
  'The OpenAPI artifacts are not generated yet: once `pnpm install` has run, run ' +
  '`pnpm openapi:codegen` before the first commit, or the `openapi-codegen-check` hook refuses it.';

export interface CreateProjectResult {
  /**
   * Worker/go components left unbound by an ambiguous DB spec — the
   * `create` CLI prints a discoverability notice for these.
   */
  unboundComponents: AmbiguouslyUnboundComponent[];
  /**
   * What `issues schema apply` did for the new repository, or `undefined` when
   * the scaffold did not become a repository (`--no-git`).
   *
   * RETURNED rather than printed here, for the same reason `unboundComponents`
   * is: the whole of `createProject` runs inside the CLI's spinner, which
   * redraws over anything written to stdout while it spins. A line the operator
   * cannot read is a line that was swallowed, which is precisely what this step
   * must not do.
   */
  issueSchema?: ApplyIssueSchemaResult;
  /**
   * True when the project has an OpenAPI consumer (worker or go) and the codegen step did not generate
   * the committed OpenAPI artifacts, because `install` was off or the codegen failed: the caller
   * tells the operator to run `pnpm openapi:codegen` before the first commit (gco-devkit#659).
   */
  openapiCodegenPending: boolean;
  /**
   * True when step 11 made the repository but `lefthook install` failed: the caller tells the
   * operator to run it, because until then no hook refuses a commit.
   */
  gitHooksPending: boolean;
  /**
   * True when the project has a released node package and its `release-deps.txt` were not written: no lockfile
   * exists (`install` was off, or the install wrote none), or `scripts/release-deps.mjs` could not pin from it (a
   * `file:` dependency, a lockfile shape it does not read). The caller tells the operator to run it, because `release-deps.yml` fails the
   * first pull request that changes the lockfile until they are committed.
   */
  releaseDepsPending: boolean;
}

/** Printed when `createProject` returns `releaseDepsPending`. */
export const RELEASE_DEPS_PENDING_NOTICE =
  'The released packages\' release-deps.txt are not written: once `pnpm install` has written the lockfile, run ' +
  '`node scripts/release-deps.mjs` in the project, which names what it could not pin, and commit what it writes, ' +
  'or the `Release deps current` check fails the first pull request that changes the lockfile.';

/** Printed when `createProject` returns `gitHooksPending`. */
export const GIT_HOOKS_PENDING_NOTICE =
  'The git hooks are not installed: run `pnpm exec lefthook install` in the project. Until then no ' +
  'hook checks a commit, the catalog check and the branch guards included.';

export async function createProject(options: CreateOptions): Promise<CreateProjectResult> {
  const { projectName, org, domain, targetDir, components, databases, install, git } = options;
  const pnpm = options.runPnpmCommand ?? runPnpm;
  const seedWiki = options.seedWiki ?? true;
  const i18n: I18nBlock = options.i18n ?? DEFAULT_I18N;
  requireMaxTierShape(i18n, 'the i18n option');

  // Validate: a component name is unique across types. The language spec keys components by name (`gco-i18n sync`
  // refuses a duplicate), and `add --binding` looks a component up by name alone.
  const seenAt = new Map<string, ComponentType>();
  const hosts = options.durableObjects ?? [];
  const named = [
    ...(Object.entries(components) as [ComponentType, string[]][]),
    ['worker', hosts],
  ] as [ComponentType, string[] | undefined][];
  for (const [type, names] of named) {
    if (!names) continue;
    for (const name of names) {
      const first = seenAt.get(name);
      if (first !== undefined) {
        throw new Error(
          first === type
            ? `Duplicate component name "${name}" for type "${type}". Each component name must be unique.`
            : `Duplicate component name "${name}" for types "${first}" and "${type}". Each component name must be ` +
                'unique across types.',
        );
      }
      seenAt.set(name, type);
      assertNotReservedRouteName(type, name);
    }
  }
  // A host's class takes its name: refuse one that cannot be a class before anything is written.
  for (const host of hosts) {
    const problem = classNameProblem(hostClassName(host));
    if (problem !== undefined)
      throw new Error(`--durable-object ${host}: its class would be ${problem}.`);
  }

  // Validate: check for duplicate names within each database type
  for (const [type, names] of Object.entries(databases) as [DatabaseType, string[]][]) {
    if (!names) continue;
    const seen = new Set<string>();
    for (const name of names) {
      assertDatabaseName(type, name);
      if (seen.has(name)) {
        throw new Error(
          `Duplicate database name "${name}" for type "${type}". Each database name must be unique within its type.`,
        );
      }
      seen.add(name);
    }
  }
  // A D1 sharing the Postgres database's name decides whether the refusal's `add schema` needs `--type`.
  assertOnePostgresDatabase(
    [
      ...(databases.d1 ?? []).map((name) => ({ type: 'd1' as const, name })),
      ...(databases.postgres ?? []).map((name) => ({ type: 'postgres' as const, name })),
    ],
    'create',
  );

  const componentEntries: [ComponentType, string][] = [
    ...(components.website ?? []).map((name) => ['website', name] as [ComponentType, string]),
    ...(components.worker ?? []).map((name) => ['worker', name] as [ComponentType, string]),
    ...hosts.map((name) => ['worker', name] as [ComponentType, string]),
    ...(components.go ?? []).map((name) => ['go', name] as [ComponentType, string]),
    ...(components.mobile ?? []).map((name) => ['mobile', name] as [ComponentType, string]),
  ];

  // The workers that take the i18n part: each must be one this project creates.
  const localized = new Set(options.localizedWorkers ?? []);
  for (const name of localized) {
    if (!(components.worker ?? []).includes(name) && !hosts.includes(name)) {
      throw new Error(
        `localizedWorkers names "${name}", which is not among the workers this project creates.`,
      );
    }
  }

  // The websites with a domain of their own: each must be one this project creates, on a host of its own.
  const websiteDomains = new Map(Object.entries(options.websiteDomains ?? {}));
  const withDomains: Component[] = (components.website ?? []).map((name) => {
    const bare: Component = { type: 'website', name, path: resolveComponentPath('website', name) };
    const own = websiteDomains.get(name);
    return own === undefined ? bare : withWebsiteDomain(bare, own);
  });
  for (const [name, own] of websiteDomains) {
    if (!(components.website ?? []).includes(name)) {
      throw new Error(`websiteDomains names "${name}", which is not among the websites this project creates.`);
    }
    const problem = websiteDomainProblem(name, own, domain, withDomains);
    if (problem !== undefined) throw new Error(`Cannot give website "${name}" the domain ${problem}.`);
  }

  // Where each backend serves: each name must be a backend this project creates.
  const areas = new Map(Object.entries(options.areas ?? {}));
  const internal = new Set(options.internal ?? []);
  const backends = [...(components.worker ?? []), ...(components.go ?? [])];
  for (const [option, names] of [['areas', areas.keys()], ['internal', internal]] as const) {
    for (const name of names) {
      if (!backends.includes(name)) {
        throw new Error(`${option} names "${name}", which is not among the HTTP Workers and Go services this project creates.`);
      }
    }
  }
  const addressOf = (name: string): BackendAddress => ({
    ...(areas.has(name) ? { area: areas.get(name)! } : {}),
    ...(internal.has(name) ? { internal: true } : {}),
  });

  // Fail before creating the target directory: Cloudflare rejects a Worker name over 63
  // characters, and every website and Worker deploys as `<project>-<component>-production`.
  assertWorkerNamesFit(
    projectName,
    componentEntries.map(([type, name]) => ({ type, name })),
  );

  const databaseEntries: [DatabaseType, string][] = [
    ...(databases.d1 ?? []).map((name) => ['d1', name] as [DatabaseType, string]),
    ...(databases.postgres ?? []).map((name) => ['postgres', name] as [DatabaseType, string]),
  ];

  const requestedDatabases: DatabaseResource[] = databaseEntries.map(([type, name]) => ({
    type,
    name,
    path: resolveDatabasePath(type, name),
    schemas: [firstSchemaFor(type, name)],
  }));

  // Resolve each component's binding the same way `addComponent` will: the
  // `create` flow never passes explicit per-component databases, so every
  // worker/go but a host inherits an implicit single-DB binding when exactly
  // one DB of the matching type exists (and stays unbound otherwise). A host
  // binds a D1 only when asked. Computing it here lets the README render
  // (step 5) and the unbound notice see the final bindings.
  const requestedComponents: Component[] = componentEntries.map(([type, name]) => {
    const bindings = hosts.includes(name) ? [] : inferImplicitBinding(type, requestedDatabases);
    const bare: Component = { type, name, path: resolveComponentPath(type, name) };
    const plain = hosts.includes(name) ? withHostClasses(bare, [hostClassName(name)]) : bare;
    const own = type === 'website' ? websiteDomains.get(name) : undefined;
    const placed = own === undefined ? withAddress(plain, addressOf(name)) : withWebsiteDomain(plain, own);
    const unbound = type === 'worker' && localized.has(name) ? withI18n(placed) : placed;
    return bindings.length > 0 ? withBoundDatabases(unbound, bindings) : unbound;
  });

  // A new project's specs are the templates', whose paths no nested area can take.
  for (const component of requestedComponents) {
    const problem = isWithoutArea(component) ? undefined : areaProblem(component, requestedComponents, () => []);
    if (problem !== undefined) throw new Error(`Nothing created: ${problem}.`);
  }

  // Worker/go components left unbound by an ambiguous DB spec (≥2 DBs of
  // the type they would bind, so no auto-pick). Drives the README section and
  // the post-scaffold CLI notice.
  const unboundComponents = findAmbiguouslyUnbound(requestedComponents, requestedDatabases);

  // 1. Pre-flight
  await preflight(targetDir);

  // 2. Create target dir
  await mkdir(targetDir, { recursive: true });

  // 3. Build root template context
  const rootContext: TemplateContext = {
    projectName,
    org,
    orgRepo: `${org}/${projectName}`,
    domain,
    cloudflareTokenSecret: options.cloudflareTokenSecret,
    componentName: '',
    componentPath: '',
    components: requestedComponents,
    databases: requestedDatabases,
    hasComponentType: componentTypesPresent(requestedComponents),
    unboundComponents: unboundComponents.map((u) => ({
      type: u.component.type,
      name: u.component.name,
      dbType: u.dbType,
      candidateDbNames: u.candidateDbNames,
    })),
  };

  // 4. Write root manifest
  const { cloudflareTokenSecret } = options;
  await writeRootManifest(targetDir, { projectName, org, domain, i18n, cloudflareTokenSecret }, rootContext);

  // 5. Scaffold root files (includes e2e/ subtree)
  await scaffoldRoot(targetDir, rootContext);

  // 6. Write initial assembled config files
  await writeInitialConfigs(targetDir, rootContext);

  // 7. Add DB resources (before components so compose wiring sees them)
  for (const [type, name] of databaseEntries) {
    await addDatabase(type, name, {
      projectRoot: targetDir,
      skipWorkflowRender: true,
      skipProjectCheck: true,
    });
  }

  // 8. Add components via addComponent()
  for (const [type, name] of componentEntries) {
    const ownDomain = type === 'website' ? websiteDomains.get(name) : undefined;
    await addComponent(type, name, {
      projectRoot: targetDir,
      skipInstall: true,
      skipWorkflowRender: true,
      skipProjectCheck: true,
      skipI18nSync: true,
      skipSmokeTest: true,
      skipGoModTidy: !(options.goModTidy ?? true),
      everyWebsiteCalls: true,
      ...(type === 'worker' && localized.has(name) ? { i18n: true } : {}),
      ...(hosts.includes(name) ? { classes: [hostClassName(name)] } : {}),
      ...(ownDomain === undefined ? {} : { domain: ownDomain }),
      ...addressOf(name),
    });
  }

  // 9. Render GitHub workflows once at the end (after all components are added)
  await renderWorkflows(targetDir, rootContext);

  // 9.2 Write every file `gco-i18n sync` owns, once, over the finished component list: the templates import the
  // committed ones, and the built ones let a `--no-install` scaffold build after its first install. First, the
  // template's catalogs for languages this product does not ship go: `gco-i18n check` refuses them as orphans.
  dropUnshippedLanguages(targetDir);
  syncProduct(targetDir);

  // The check every later command runs, on this command's own output.
  await readCheckedManifest(targetDir);

  // `go mod tidy` runs per-component inside addComponent() (step 8) so each
  // go scaffold has its `go.sum` before this point — no separate pass needed.

  // 9.5 Seed the project's wiki section when a `gco-wiki` checkout is reachable
  // (a sibling under a shared workspace root); otherwise print setup guidance.
  // Skipped for throwaway scaffolds (seedWiki: false) so a disposable dev-app is
  // never written into the real corpus.
  if (seedWiki) {
    const wiki = seedProjectWiki({ targetDir, name: projectName });
    if (wiki.seeded) {
      console.log(
        `Seeded wiki section: ${path.relative(process.cwd(), wiki.docPath ?? '')} ` +
          `(in ${wiki.checkout})`,
      );
    } else if (wiki.instructions) {
      console.log(wiki.instructions);
    }
  } else {
    // Say so. A silent skip is indistinguishable from a silent write, and the
    // whole of gco-devkit#227 was the tool being quiet about which it did.
    console.log('Wiki seeding skipped (--no-seed-wiki): no gco-wiki checkout was written to.');
  }

  // 10. pnpm install. The tree is not a repository yet, so lefthook's postinstall would walk up to the repository
  // enclosing it, if any, and overwrite that repository's hooks, and an inherited `GIT_DIR` names one with no walk
  // (git exports it to hooks, `!` aliases and `rebase --exec`). Every command from here to the end runs where no
  // repository but the tree itself is discoverable (`outsideAnyRepository`, gco-devkit#1037): the codegen too, since
  // pnpm installs again before a run whenever it finds the dependencies out of date, and steps 11 and 12.
  const noRepository = outsideAnyRepository(targetDir);
  let openapiCodegenPending = false;
  let releaseDepsPending = false;
  if (install) {
    await pnpm(targetDir, ['install'], noRepository);
    // 10.1 The generated OpenAPI artifacts (the Worker's `src/generated/orval`, each caller's
    // `src/generated/clients`) are committed, and `openapi-codegen-check` refuses any commit that
    // touches the API specs while they are missing, a first commit made through the hooks included
    // (gco-devkit#659). No template ships them, because they carry the project's name, so generate
    // them here, where the dependencies first exist, for the initial commit to take in. A failure
    // does not abort the scaffold: a go service's codegen needs `oapi-codegen` on PATH, which this
    // machine may lack, and the tree is already written. It is reported instead.
    if (hasOpenapiConsumer(rootContext)) {
      try {
        await pnpm(targetDir, ['openapi:codegen'], noRepository);
      } catch {
        openapiCodegenPending = true;
      }
    }
  } else {
    openapiCodegenPending = hasOpenapiConsumer(rootContext);
  }
  // 10.2 Each released node package's `release-deps.txt`, from the lockfile the install wrote, for the initial commit
  // to take in: `release-deps.yml` fails a pull request whose lockfile moves without it. With no lockfile (`install`
  // off, or an install that wrote none) there is nothing to pin yet, so a released node package's pins are reported
  // as still to write: the target started empty, and no template ships a lockfile. A failure (a `file:` dependency, a
  // lockfile shape the script does not read) does not abort the scaffold, for 10.1's reason: the tree is already
  // written. It is reported instead.
  if (existsSync(path.join(targetDir, 'pnpm-lock.yaml'))) {
    try {
      await execFileAsync(process.execPath, [RELEASE_DEPS_SCRIPT], {
        cwd: targetDir,
        env: applyRunEnvironment(noRepository),
      });
    } catch {
      releaseDepsPending = true;
    }
  } else {
    releaseDepsPending = await releasesNodePackage(targetDir);
  }

  // 11. git init, then the hooks. The install above ran lefthook's postinstall where no repository
  // was discoverable, so it installed no hooks anywhere, and the scaffold would refuse no commit:
  // not an incomplete catalog (`i18n-check`), not a commit to `main`. The hooks go in AFTER the
  // initial commit, which they would refuse: it is made on `main`. A `--no-install` scaffold has no
  // lefthook yet; its first install, step 12's included (gco-devkit#839), runs the postinstall
  // inside its own repository. `git init`, the commit and the hooks reach only the tree's own
  // repository, whatever `GIT_DIR` the caller exported.
  let gitHooksPending = false;
  if (git) {
    await runGitInit(targetDir, noRepository);
    if (install) {
      try {
        await pnpm(targetDir, ['exec', 'lefthook', 'install'], noRepository);
      } catch {
        gitHooksPending = true;
      }
    }
  }

  // 12. Preview the work-tracking schema for the new repository — ALWAYS a dry run, never
  // `--apply`, because this runs before the repository exists on GitHub and `schema apply`
  // would reach only the OTHER repositories in the organization (gco-devkit#444). Tied to
  // `git` because that is the step that makes the tree a repository at all; a `--no-git`
  // scaffold is a throwaway or a tree about to be moved into an existing checkout, and
  // neither is a new repository. Reported, never thrown: see `applyIssueSchema`.
  const issueSchema = git
    ? await applyIssueSchema({
        projectRoot: targetDir,
        environment: noRepository,
        ...(options.runIssueSchemaCommand === undefined
          ? {}
          : { run: options.runIssueSchemaCommand }),
      })
    : undefined;

  return {
    unboundComponents,
    openapiCodegenPending,
    gitHooksPending,
    releaseDepsPending,
    ...(issueSchema === undefined ? {} : { issueSchema }),
  };
}
