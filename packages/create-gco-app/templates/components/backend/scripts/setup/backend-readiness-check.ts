import fs from 'node:fs/promises';
import path from 'node:path';

const TEMPLATE_MODULE_PATH = 'github.com/galanov-and-co/new-project-template/backend/api';
const TEMPLATE_REPO_FRAGMENT = 'galanov-and-co/new-project-template';

const BACKEND_ROOT = path.resolve(process.env['BACKEND_ROOT'] || process.cwd());
const GO_MOD_PATH = path.join(BACKEND_ROOT, 'go.mod');

async function findGoFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== 'vendor' && entry.name !== '.bootstrap') {
      results.push(...(await findGoFiles(fullPath)));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.go')) {
      results.push(fullPath);
    }
  }

  return results;
}

async function main(): Promise<void> {
  const errors: string[] = [];

  const goMod = await fs.readFile(GO_MOD_PATH, 'utf8');
  const hasTemplateGoMod = goMod.includes(TEMPLATE_MODULE_PATH);

  const goFiles = await findGoFiles(BACKEND_ROOT);
  let filesWithTemplatePath = 0;
  let hasAnyNonTemplateModulePath = false;

  const modulePathPattern = /github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\/backend\/api/g;

  for (const goFile of goFiles) {
    const content = await fs.readFile(goFile, 'utf8');

    if (content.includes(TEMPLATE_MODULE_PATH) || content.includes(TEMPLATE_REPO_FRAGMENT)) {
      filesWithTemplatePath += 1;
    }

    const matches = content.match(modulePathPattern) ?? [];
    if (matches.some((match) => match !== TEMPLATE_MODULE_PATH)) {
      hasAnyNonTemplateModulePath = true;
    }
  }

  if (hasTemplateGoMod && !hasAnyNonTemplateModulePath) {
    console.log(
      'Readiness check skipped: template defaults detected (backend module path). Enable this check in downstream projects.',
    );
    process.exit(2);
  }

  if (hasTemplateGoMod) {
    errors.push(
      `go.mod contains template module path (${TEMPLATE_MODULE_PATH}). Run backend-init to customize.`,
    );
  }

  if (filesWithTemplatePath > 0) {
    errors.push(
      `${filesWithTemplatePath} Go file(s) still contain template import path (${TEMPLATE_REPO_FRAGMENT}). Run backend-init.`,
    );
  }

  if (errors.length > 0) {
    console.error('Readiness check failed:');
    for (const error of errors) {
      console.error(`- ${error}`);
    }
    process.exit(1);
  }

  console.log('Readiness check passed.');
}

main().catch((error: unknown) => {
  console.error(
    `Readiness check errored: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
