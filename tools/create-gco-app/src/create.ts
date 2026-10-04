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
 * 10. pnpm install (if options.install)
 * 11. git init + initial commit (if options.git)
 * 12. Preview the work-tracking schema for the new repository (if options.git) —
 *     ALWAYS a dry run, never `--apply`; the outcome is reported, never thrown
 */

import {
  readdir,
  mkdir,
  writeFile,
  copyFile,
  symlink,
  lstat,
  readlink,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { assertWorkerNamesFit } from './engine/worker-names.js';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { renderTemplate } from './engine/template.js';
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
import type { DatabaseResource, DatabaseType, I18nConfig } from './manifest/read.js';
import { resolveFormatJsLocaleData } from './i18n/formatjs-locale-data.js';
import { resolveLocaleFlags } from './i18n/locales.js';
import { SPEC_FILENAME } from './manifest/find.js';
import { renderWorkflows } from './scaffold/project-files/workflows.js';
import { seedProjectWiki } from './scaffold/wiki-seed.js';
import { templateDestPath } from './scaffold/template-path.js';
import { applyIssueSchema, type CommandRunner } from './scaffold/apply-issue-schema.js';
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
   * The project's locale declaration.
   *
   * OMITTED ⇒ the scaffolder authors one, through `resolveLocaleFlags({})` —
   * today `{ defaultLocale: 'en', locales: ['en', 'en-XA'] }`, one market locale
   * plus the pseudo-locale. There is no i18n-less scaffold, so every project
   * gets the block.
   *
   * SUPPLIED ⇒ passed through VERBATIM, and that is how a caller opts OUT of the
   * pseudo-locale: an explicit `{ defaultLocale: 'en', locales: ['en'] }` is the
   * shape every "no-ops when none is declared" proof in this repository rests on.
   */
  i18n?: I18nConfig;
  components: {
    frontend?: string[];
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
   * The command runner step 12 hands to `applyIssueSchema`. Injected by tests;
   * production passes nothing and the module shells out for real.
   *
   * It exists because step 12 is otherwise unreachable from any test: it is the
   * one branch gated on `git`, and every scaffold a test performs runs
   * `--no-git` (gco-devkit#454). A line no test can reach is a line that can be
   * deleted with every gate still green.
   */
  runIssueSchemaCommand?: CommandRunner;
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
  '.github/release-please-config.json.eta',
  // manifest lives at project root (dot-prefixed) — written in writeInitialConfigs
  '.github/release-please-manifest.json.eta',
  'pnpm-workspace.yaml.eta',
  'lefthook.yml.eta',
  'compose.yaml.eta',
  // package.json written manually by writeRootManifest
  'package.json.eta',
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
      throw new Error(
        `Target directory "${targetDir}" already exists and is not empty.`,
      );
    }
  }
}

// ─── Root manifest ────────────────────────────────────────────────────────────

async function writeRootManifest(
  targetDir: string,
  options: Pick<CreateOptions, 'projectName' | 'org' | 'domain'>,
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
  // `i18n` is read off the render context rather than re-derived, so the block
  // the manifest declares and the one the templates rendered against cannot
  // diverge. Key order matches `writeManifest`'s fixed re-emit, so the first
  // `gco add` produces no spurious diff.
  const spec = {
    name: options.projectName,
    org: options.org,
    domain: options.domain,
    i18n: context.i18n,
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

async function scaffoldRoot(
  targetDir: string,
  context: TemplateContext,
): Promise<void> {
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

async function writeInitialConfigs(
  targetDir: string,
  context: TemplateContext,
): Promise<void> {
  // pnpm-workspace.yaml — start with empty packages + full catalog from template
  const workspaceTemplatePath = path.join(
    TEMPLATES_DIR,
    'root',
    'pnpm-workspace.yaml.eta',
  );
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
  // here, from the real component list, and never revisited by a re-render —
  // `add` inserts them itself when a root-only project gains its first component.
  const dependencies = {
    ...sources,
    catalogs: namedCatalogsFor(sources.catalogs, context.components ?? []),
    overrides: overridesFor(context.components ?? []),
  };
  const workspaceContent = await renderTemplate(workspaceTemplatePath, {
    ...context,
    dependencies,
    components: [],
    hasComponentType: {
      frontend: false,
      worker: false,
      go: false,
    },
    hasOpenapiPackage: hasOpenapiConsumer,
  });
  await writeFile(
    path.join(targetDir, 'pnpm-workspace.yaml'),
    workspaceContent,
    'utf-8',
  );

  // compose.yaml — base structure (traefik only, no includes, no frontend services)
  const composeTemplatePath = path.join(
    TEMPLATES_DIR,
    'root',
    'compose.yaml.eta',
  );
  const composeContent = await renderTemplate(composeTemplatePath, {
    ...context,
    components: [],
    hasComponentType: {
      frontend: false,
      worker: false,
      go: false,
    },
  });
  await writeFile(path.join(targetDir, 'compose.yaml'), composeContent, 'utf-8');

  // lefthook.yml — render from template so the per-template defaults
  // (notably the gco-doctor pre-push hook) survive. `updateLefthook` then
  // amends per-component hooks during addComponent.
  const lefthookTemplatePath = path.join(
    TEMPLATES_DIR,
    'root',
    'lefthook.yml.eta',
  );
  const lefthookContent = await renderTemplate(lefthookTemplatePath, {
    ...context,
    components: [],
    hasComponentType: {
      frontend: false,
      worker: false,
      go: false,
    },
  });
  await writeFile(
    path.join(targetDir, 'lefthook.yml'),
    lefthookContent,
    'utf-8',
  );

  const githubDir = path.join(targetDir, '.github');
  await mkdir(githubDir, { recursive: true });

  // .github/release-please-config.json — initial structure with separator/tag settings
  const releasePleaseConfig = {
    $schema:
      'https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json',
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
  await writeFile(
    path.join(targetDir, '.release-please-manifest.json'),
    '{}\n',
    'utf-8',
  );
}

// ─── pnpm install ─────────────────────────────────────────────────────────────

async function runPnpmInstall(targetDir: string): Promise<void> {
  const { spawn } = await import('node:child_process');

  await new Promise<void>((resolve, reject) => {
    const child = spawn('pnpm', ['install'], {
      cwd: targetDir,
      stdio: 'inherit',
      shell: false,
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`pnpm install exited with code ${code}`));
      }
    });
  });
}

// ─── git init ────────────────────────────────────────────────────────────────

async function runGitInit(targetDir: string): Promise<void> {
  await execFileAsync('git', ['init'], { cwd: targetDir });
  await execFileAsync('git', ['add', '-A'], { cwd: targetDir });
  await execFileAsync(
    'git',
    ['commit', '-m', 'chore: initial scaffold'],
    { cwd: targetDir },
  );
}

// ─── Main orchestrator ────────────────────────────────────────────────────────

export interface CreateProjectResult {
  /**
   * Worker/go components left unbound by an ambiguous DB spec (F15) — the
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
}

export async function createProject(options: CreateOptions): Promise<CreateProjectResult> {
  const { projectName, org, domain, targetDir, components, databases, install, git } = options;
  const seedWiki = options.seedWiki ?? true;
  // A caller-supplied block passes through VERBATIM; only the absent case gets a
  // scaffolder-authored declaration, and it gets it from the same resolver the
  // `create` CLI uses, so there is one producer of a default declaration rather
  // than two that can drift. `resolveLocaleFlags({})` is what `gco create` with
  // no locale flags resolves to — today `{ defaultLocale: 'en', locales: ['en',
  // 'en-XA'] }`. Passing an explicit block is how a caller opts OUT of the
  // pseudo-locale, which is what every "no-ops when none is declared" proof in
  // this repo depends on.
  const i18n: I18nConfig = options.i18n ?? resolveLocaleFlags({});

  // Validate: check for duplicate names within each component type
  for (const [type, names] of Object.entries(components) as [ComponentType, string[]][]) {
    if (!names) continue;
    const seen = new Set<string>();
    for (const name of names) {
      if (seen.has(name)) {
        throw new Error(
          `Duplicate component name "${name}" for type "${type}". Each component name must be unique within its type.`,
        );
      }
      seen.add(name);
    }
  }

  // Validate: check for duplicate names within each database type
  for (const [type, names] of Object.entries(databases) as [DatabaseType, string[]][]) {
    if (!names) continue;
    const seen = new Set<string>();
    for (const name of names) {
      if (seen.has(name)) {
        throw new Error(
          `Duplicate database name "${name}" for type "${type}". Each database name must be unique within its type.`,
        );
      }
      seen.add(name);
    }
  }

  const componentEntries: [ComponentType, string][] = [
    ...((components.frontend ?? []).map((name) => ['frontend', name] as [ComponentType, string])),
    ...((components.worker ?? []).map((name) => ['worker', name] as [ComponentType, string])),
    ...((components.go ?? []).map((name) => ['go', name] as [ComponentType, string])),
    ...((components.mobile ?? []).map((name) => ['mobile', name] as [ComponentType, string])),
  ];

  // Fail before creating the target directory: Cloudflare rejects a Worker name over 63
  // characters, and every frontend and Worker deploys as `<project>-<component>-production`.
  assertWorkerNamesFit(
    projectName,
    componentEntries.map(([type, name]) => ({ type, name })),
  );

  // Fail before creating the target directory: mobile must be able to emit a
  // real static locale-data import for every declared locale and Intl package.
  if ((components.mobile?.length ?? 0) > 0) {
    resolveFormatJsLocaleData(i18n.locales);
  }

  const databaseEntries: [DatabaseType, string][] = [
    ...((databases.d1 ?? []).map((name) => ['d1', name] as [DatabaseType, string])),
    ...((databases.postgres ?? []).map((name) => ['postgres', name] as [DatabaseType, string])),
  ];

  const requestedDatabases: DatabaseResource[] = databaseEntries.map(([type, name]) => ({
    type,
    name,
    path: resolveDatabasePath(type, name),
    schemas: ['public'],
  }));

  // Resolve each component's binding the same way `addComponent` will: the
  // `create` flow never passes explicit per-component databases, so every
  // worker/go inherits an implicit single-DB binding when exactly one DB of
  // the matching type exists (and stays unbound otherwise). Computing it here
  // lets the README render (step 5) and the F15 notice see the final bindings.
  const requestedComponents: Component[] = componentEntries.map(([type, name]) => {
    const bindings = inferImplicitBinding(type, requestedDatabases);
    return {
      type,
      name,
      path: resolveComponentPath(type, name),
      ...(bindings.length > 0 ? { databases: bindings } : {}),
    };
  });

  // F15: worker/go components left unbound by an ambiguous DB spec (≥2 DBs of
  // the type they would bind, so no auto-pick). Drives the README section and
  // the post-scaffold CLI notice.
  const unboundComponents = findAmbiguouslyUnbound(
    requestedComponents,
    requestedDatabases,
  );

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
    i18n,
    componentName: '',
    componentPath: '',
    components: requestedComponents,
    databases: requestedDatabases,
    hasComponentType: {
      frontend: requestedComponents.some((c) => c.type === 'frontend'),
      worker: requestedComponents.some((c) => c.type === 'worker'),
      go: requestedComponents.some((c) => c.type === 'go'),
    },
    unboundComponents: unboundComponents.map((u) => ({
      type: u.component.type,
      name: u.component.name,
      dbType: u.dbType,
      candidateDbNames: u.candidateDbNames,
    })),
  };

  // 4. Write root manifest
  await writeRootManifest(targetDir, { projectName, org, domain }, rootContext);

  // 5. Scaffold root files (includes e2e/ subtree)
  await scaffoldRoot(targetDir, rootContext);

  // 6. Write initial assembled config files
  await writeInitialConfigs(targetDir, rootContext);

  // 7. Add DB resources (before components so compose wiring sees them)
  for (const [type, name] of databaseEntries) {
    await addDatabase(type, name, {
      projectRoot: targetDir,
    });
  }

  // 8. Add components via addComponent()
  for (const [type, name] of componentEntries) {
    await addComponent(type, name, {
      projectRoot: targetDir,
      skipInstall: true,
      skipWorkflowRender: true,
    });
  }

  // 9. Render GitHub workflows once at the end (after all components are added)
  await renderWorkflows(targetDir, rootContext);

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
    console.log(
      'Wiki seeding skipped (--no-seed-wiki): no gco-wiki checkout was written to.',
    );
  }

  // 10. pnpm install
  if (install) {
    await runPnpmInstall(targetDir);
  }

  // 11. git init
  if (git) {
    await runGitInit(targetDir);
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
        ...(options.runIssueSchemaCommand === undefined
          ? {}
          : { run: options.runIssueSchemaCommand }),
      })
    : undefined;

  return { unboundComponents, ...(issueSchema === undefined ? {} : { issueSchema }) };
}
