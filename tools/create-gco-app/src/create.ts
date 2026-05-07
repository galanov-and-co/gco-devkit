/**
 * createProject() — the main orchestrator for the `create` command.
 *
 * Step-by-step flow:
 * 1. Pre-flight: target dir must not exist or be empty
 * 2. Create target dir
 * 3. Write root manifest (package.json with gco-scaffold field)
 * 4. Scaffold root files from templates/root/
 * 5. Scaffold e2e/ from templates/e2e/
 * 6. Write initial assembled config files
 * 7. Add components via addComponent()
 * 8. pnpm install (if options.install)
 * 9. git init + initial commit (if options.git)
 */

import { readdir, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { renderTemplate } from './engine/template.js';
import type { TemplateContext } from './engine/template.js';
import { addComponent } from './add.js';
import type { ComponentType } from './add.js';
import packageJson from '../package.json' with { type: 'json' };

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, '../templates');

export interface CreateOptions {
  projectName: string;
  org: string;
  domain: string;
  /** Absolute path where the project is created */
  targetDir: string;
  components: {
    frontend?: string[];
    worker?: string[];
    backend?: string[];
    d1?: string[];
  };
  includeE2e: boolean;
  /** Run pnpm install after scaffolding */
  install: boolean;
  /** Run git init + initial commit */
  git: boolean;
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

/** Strip the `.eta` extension from a path if present. */
function stripEta(filePath: string): string {
  return filePath.endsWith('.eta') ? filePath.slice(0, -4) : filePath;
}

// ─── Files to skip during root scaffold (assembled dynamically) ───────────────

/** Root-template files that are assembled dynamically — never copied verbatim. */
const ROOT_SKIP_ALWAYS = new Set([
  'release-please-config.json.eta',
  // manifest lives at project root (dot-prefixed) — written in writeInitialConfigs
  'release-please-manifest.json.eta',
  'pnpm-workspace.yaml.eta',
  'lefthook.yml.eta',
  'dependabot.yml.eta',
  'compose.yaml.eta',
  'compose.server.yaml.eta',
  'compose.cloudflare.yaml.eta',
  // package.json written manually
  'package.json.eta',
  // .gitkeep is a placeholder — don't copy it
  '.gitkeep',
]);

/**
 * Workflow files that only apply when specific component types are present.
 * Each entry maps workflow basename → predicate key.
 * 'backend' = only if backend components exist
 * 'worker'  = only if worker components exist
 * 'api'     = only if backend OR worker components exist
 * 'e2e'     = only if e2e is included
 */
type WorkflowCondition = 'backend' | 'worker' | 'api' | 'e2e';
const CONDITIONAL_WORKFLOWS: Record<string, WorkflowCondition> = {
  'go-deploy.yml': 'backend',
  'workers-deploy.yml': 'worker',
  'openapi-ci.yml': 'api',
  'e2e-ci.yml': 'e2e',
};

interface RootScaffoldOptions {
  hasBackend: boolean;
  hasWorker: boolean;
  hasE2e: boolean;
}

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
): Promise<void> {
  const pkg = {
    name: options.projectName,
    version: '0.0.1',
    private: true,
    'gco-scaffold': {
      version: packageJson.version,
      org: options.org,
      domain: options.domain,
      components: [],
    },
  };

  await writeFile(
    path.join(targetDir, 'package.json'),
    JSON.stringify(pkg, null, 2) + '\n',
    'utf-8',
  );
}

// ─── Root scaffold ────────────────────────────────────────────────────────────

async function scaffoldRoot(
  targetDir: string,
  context: TemplateContext,
  scaffoldOpts: RootScaffoldOptions,
): Promise<void> {
  const rootTemplateDir = path.join(TEMPLATES_DIR, 'root');
  const allFiles = await collectFiles(rootTemplateDir);

  for (const relPath of allFiles) {
    // Determine the base filename for skip-list lookup
    const baseName = path.basename(relPath);

    if (ROOT_SKIP_ALWAYS.has(baseName)) continue;

    // Map templates/root/github/ → targetDir/.github/
    let destRelPath: string;
    if (relPath.startsWith('github/')) {
      // 'github/workflows/foo.yml.eta' → '.github/workflows/foo.yml.eta'
      destRelPath = '.github/' + relPath.slice('github/'.length);
    } else {
      destRelPath = relPath;
    }

    destRelPath = stripEta(destRelPath);

    // Skip component-type-specific workflow files when those types aren't requested
    const workflowBase = path.basename(destRelPath);
    const condition = CONDITIONAL_WORKFLOWS[workflowBase];
    if (condition !== undefined) {
      const pass =
        condition === 'backend'
          ? scaffoldOpts.hasBackend
          : condition === 'worker'
            ? scaffoldOpts.hasWorker
            : condition === 'e2e'
              ? scaffoldOpts.hasE2e
              : scaffoldOpts.hasBackend || scaffoldOpts.hasWorker; // 'api'
      if (!pass) continue;
    }

    const srcPath = path.join(rootTemplateDir, relPath);
    const rendered = await renderTemplate(srcPath, context);
    const destPath = path.join(targetDir, destRelPath);

    await mkdir(path.dirname(destPath), { recursive: true });
    await writeFile(destPath, rendered, 'utf-8');
  }
}

// ─── E2e scaffold ─────────────────────────────────────────────────────────────

async function scaffoldE2e(targetDir: string): Promise<void> {
  const e2eTemplateDir = path.join(TEMPLATES_DIR, 'e2e');
  const allFiles = await collectFiles(e2eTemplateDir);
  const e2eDestDir = path.join(targetDir, 'e2e');

  for (const relPath of allFiles) {
    const baseName = path.basename(relPath);
    if (baseName === '.gitkeep') continue;

    const srcPath = path.join(e2eTemplateDir, relPath);
    // e2e files have no .eta — copy verbatim
    const { readFile } = await import('node:fs/promises');
    const content = await readFile(srcPath, 'utf-8');

    const destPath = path.join(e2eDestDir, relPath);
    await mkdir(path.dirname(destPath), { recursive: true });
    await writeFile(destPath, content, 'utf-8');
  }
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
  // Render with an empty components list so we get just the catalog
  const workspaceContent = await renderTemplate(workspaceTemplatePath, {
    ...context,
    components: [],
    hasComponentType: {
      frontend: false,
      worker: false,
      backend: false,
      d1: false,
      e2e: false,
    },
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
      backend: false,
      d1: false,
      e2e: false,
    },
  });
  await writeFile(path.join(targetDir, 'compose.yaml'), composeContent, 'utf-8');

  // lefthook.yml — minimal structure
  const lefthookContent = [
    '# glob matcher has unique behavior: to match 0 or more depth directories we use /*.{} e.g.,',
    '# to match .ts files in frontend/src we should use frontend/src/*.{ts}',
    'glob_matcher: gobwas',
    '',
    'pre-commit:',
    '  parallel: true',
    '  commands:',
    '    # Utils pre-commit hooks',
    '    utils-format:',
    "      root: 'utils'",
    "      glob: 'utils/*.{ts,js,json}'",
    '      stage_fixed: true',
    '      run: pnpm prettier --write {staged_files}',
    '',
    '    utils-lint-code:',
    "      root: 'utils'",
    "      glob: 'utils/*.{ts}'",
    '      stage_fixed: true',
    '      run: pnpm eslint --fix {staged_files}',
    '',
    '    utils-lint-tsc:',
    "      root: 'utils'",
    "      glob: 'utils/*.{ts}'",
    '      run: pnpm lint:tsc',
    '',
    '',
    'pre-push:',
    '  parallel: true',
    '  commands: {}',
    '',
    'commit-msg:',
    '  commands:',
    '    # Conventional commit format validation',
    '    commitlint:',
    '      run: npx commitlint --edit $1',
    '',
  ].join('\n');
  await writeFile(
    path.join(targetDir, 'lefthook.yml'),
    lefthookContent,
    'utf-8',
  );

  // .github/dependabot.yml — minimal structure
  const githubDir = path.join(targetDir, '.github');
  await mkdir(githubDir, { recursive: true });

  const dependabotContent = [
    '# Dependabot keeps dependencies and GitHub Actions up to date.',
    'version: 2',
    'updates:',
    '  # Node ecosystem (shared tooling)',
    '  - package-ecosystem: "npm"',
    '    directory: "/"',
    '    schedule:',
    '      interval: "monthly"',
    '    rebase-strategy: "disabled"',
    '    groups:',
    '      all-minor-patch:',
    '        applies-to: version-updates',
    '        patterns:',
    '          - "*"',
    '        update-types: ["minor", "patch"]',
    '    open-pull-requests-limit: 3',
    '    labels: ["dependencies"]',
    '',
    '  # Keep GitHub Actions up to date as well',
    '  - package-ecosystem: "github-actions"',
    '    directory: "/"',
    '    schedule:',
    '      interval: "monthly"',
    '    rebase-strategy: "disabled"',
    '    groups:',
    '      all-actions:',
    '        applies-to: version-updates',
    '        patterns:',
    '          - "*"',
    '    open-pull-requests-limit: 3',
    '    labels: ["dependencies", "ci"]',
    '',
  ].join('\n');
  await writeFile(
    path.join(githubDir, 'dependabot.yml'),
    dependabotContent,
    'utf-8',
  );

  // .github/release-please-config.json — initial structure with separator/tag settings
  const releasePleaseConfig = {
    $schema:
      'https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json',
    packages: {},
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

export async function createProject(options: CreateOptions): Promise<void> {
  const { projectName, org, domain, targetDir, components, includeE2e, install, git } = options;

  // Validate: check for duplicate component names within each type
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

  const hasBackend = (components.backend?.length ?? 0) > 0;
  const hasWorker = (components.worker?.length ?? 0) > 0;

  // 1. Pre-flight
  await preflight(targetDir);

  // 2. Create target dir
  await mkdir(targetDir, { recursive: true });

  // 3. Write root manifest
  await writeRootManifest(targetDir, { projectName, org, domain });

  // 4. Build root template context
  const rootContext: TemplateContext = {
    projectName,
    org,
    orgRepo: `${org}/${projectName}`,
    domain,
    componentName: '',
    componentPath: '',
    components: [],
    hasComponentType: {
      frontend: false,
      worker: false,
      backend: false,
      d1: false,
      e2e: includeE2e,
    },
  };

  // 5. Scaffold root files
  await scaffoldRoot(targetDir, rootContext, { hasBackend, hasWorker, hasE2e: includeE2e });

  // 6. Scaffold e2e
  if (includeE2e) {
    await scaffoldE2e(targetDir);
  }

  // 7. Write initial assembled config files
  await writeInitialConfigs(targetDir, rootContext);

  // 8. Add components via addComponent()
  const componentEntries: [ComponentType, string][] = [
    ...((components.frontend ?? []).map((name) => ['frontend', name] as [ComponentType, string])),
    ...((components.worker ?? []).map((name) => ['worker', name] as [ComponentType, string])),
    ...((components.backend ?? []).map((name) => ['backend', name] as [ComponentType, string])),
    ...((components.d1 ?? []).map((name) => ['d1', name] as [ComponentType, string])),
  ];

  for (const [type, name] of componentEntries) {
    await addComponent(type, name, {
      projectRoot: targetDir,
      skipInstall: true,
    });
  }

  // 9. pnpm install
  if (install) {
    await runPnpmInstall(targetDir);
  }

  // 10. git init
  if (git) {
    await runGitInit(targetDir);
  }
}
