import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { formatCatalogEntries } from '../lib/catalog-formatter.js';
import { extractMarkers, readAndFormatLabeled } from '../lib/docs-reader.js';
import type { LabeledFile } from '../lib/docs-reader.js';
import { buildCatalog, getProjectRoot } from '../lib/docs-scanner.js';
import type { CategoryEntry } from '../lib/docs-scanner.js';
import { detectInProgress } from '../lib/state-reader.js';
import type { ActivePlan } from '../lib/state-reader.js';

/**
 * Build the projectGuide() response.
 *
 * Sections:
 *   1. Project description (from README markers)
 *   2. AI workflow rules (from docs/core/rules/ai/workflow.md)
 *   3. Root rules (inlined) + available knowledge catalog
 *   4. In-progress work detection
 */
export function buildProjectGuide(): string {
  const projectRoot = getProjectRoot();
  const sections: string[] = [];

  // Section 1: Project Description
  sections.push(buildProjectDescription(projectRoot));

  // Section 2: AI Workflow Rules
  sections.push(buildWorkflowRules(projectRoot));

  // Section 3: Root Rules + Catalog
  const catalog = buildCatalog(projectRoot);
  sections.push(buildRootRulesAndCatalog(catalog));

  // Section 4: In-Progress Work
  sections.push(buildInProgressSection(projectRoot));

  return sections.filter(Boolean).join('\n\n');
}

/** @internal Exported for testing only. */
export function buildProjectDescription(projectRoot: string): string {
  const readmePath = join(projectRoot, 'README.md');
  if (!existsSync(readmePath)) return '# Project Guide\n\nNo README.md found.';

  const description = extractMarkers(readmePath, 'mcp:project-description');
  if (!description) {
    return '# Project Guide\n\nNo project description markers found in README.md.';
  }

  return `# Project Guide\n\n${description}`;
}

/** @internal Exported for testing only. */
export function buildWorkflowRules(projectRoot: string): string {
  const workflowPath = join(projectRoot, 'docs', 'core', 'rules', 'ai', 'workflow.md');
  if (!existsSync(workflowPath)) return '';

  const files: LabeledFile[] = [
    {
      resolvedPath: 'docs/core/rules/ai/workflow.md',
      absolutePath: workflowPath,
      label: 'Workflow Rules',
    },
  ];
  return `## AI Workflow Rules\n\nThese rules govern every task — follow them as written.\n\n${readAndFormatLabeled(files)}`;
}

function buildRootRulesAndCatalog(catalog: { categories: CategoryEntry[] }): string {
  const parts: string[] = [];

  // Collect all files with project-guide-inline: true across all categories
  const inlineFiles = collectInlineFiles(catalog);

  if (inlineFiles.length > 0) {
    const labeledFiles: LabeledFile[] = inlineFiles.map((f) => ({
      resolvedPath: f.resolvedPath,
      absolutePath: resolveAbsolutePath(f.resolvedPath),
      label: labelFromPath(f.resolvedPath),
    }));
    parts.push(
      `## Root Rules\n\nAlways-applicable rules inlined here for quick reference. Scope-specific rules are in the catalog below.\n\n${readAndFormatLabeled(labeledFiles)}`,
    );
  }

  // Build catalog index
  parts.push(buildCatalogIndex(catalog));

  return parts.join('\n\n');
}

/**
 * Collect all files with projectGuideInline: true from the catalog,
 * scanning root files and scope files across all categories.
 * @internal Exported for testing only.
 */
export function collectInlineFiles(catalog: {
  categories: CategoryEntry[];
}): { resolvedPath: string }[] {
  const files: { resolvedPath: string }[] = [];

  for (const cat of catalog.categories) {
    for (const file of cat.rootFiles) {
      if (file.projectGuideInline) {
        files.push({ resolvedPath: file.resolvedPath });
      }
    }
    for (const scope of cat.scopes) {
      for (const file of scope.files) {
        if (file.projectGuideInline) {
          files.push({ resolvedPath: file.resolvedPath });
        }
      }
    }
  }

  return files.sort((a, b) => a.resolvedPath.localeCompare(b.resolvedPath));
}

function buildCatalogIndex(catalog: { categories: CategoryEntry[] }): string {
  const lines: string[] = ['## Available Knowledge Index'];
  lines.push('');
  lines.push('Paths are full docs()-compatible paths — use them as-is in `docs(["path"])` calls.');

  lines.push(
    ...formatCatalogEntries(catalog.categories, {
      headingLevel: 3,
      verbose: true,
      rulesPreamble: 'Root rules are inlined in the section above. Full list:',
    }),
  );

  return lines.join('\n');
}

/**
 * Derive a human-readable label from a resolved doc path.
 * "docs/core/rules/git.md" → "Git", "docs/core/rules/tech-stack.md" → "Tech Stack"
 */
function labelFromPath(resolvedPath: string): string {
  const filename = resolvedPath.split('/').pop() ?? resolvedPath;
  const stem = filename.replace(/\.md$/, '');
  return stem
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function resolveAbsolutePath(resolvedPath: string): string {
  return join(getProjectRoot(), resolvedPath);
}

function buildInProgressSection(projectRoot: string): string {
  const activePlans = detectInProgress(projectRoot);

  if (activePlans.length === 0) {
    return '## In-Progress Work\n\nNone detected.';
  }

  const lines = ['## In-Progress Work'];
  for (const plan of activePlans) {
    lines.push('');
    lines.push(formatActivePlan(plan));
  }

  return lines.join('\n');
}

function formatActivePlan(plan: ActivePlan): string {
  return [
    `Resuming plan: ${plan.planPath}`,
    `Phase ${String(plan.currentPhase)} status: ${plan.phaseStatus}`,
    `-> Call docs(["docs/core/how-to/ai/execute-plan.md"]) to continue.`,
  ].join('\n');
}
