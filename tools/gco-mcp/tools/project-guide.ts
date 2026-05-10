import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { formatCatalog } from '../lib/catalog-formatter.js';
import { extractMarkers, readAndFormatLabeled } from '../lib/docs-reader.js';
import type { LabeledFile } from '../lib/docs-reader.js';
import {
  buildCatalog,
  getCoreRoot,
  getProjectDocsRoot,
  getProjectRoot,
} from '../lib/docs-scanner.js';
import type { Catalog } from '../lib/docs-scanner.js';
import { detectInProgress } from '../lib/state-reader.js';
import type { ActivePlan } from '../lib/state-reader.js';

const PRECEDENCE_RULE =
  '> Precedence: where project-specific docs contradict the universal core, project-specific takes precedence.';

/**
 * Build the projectGuide() response.
 *
 * Sections:
 *   1. Project description (from project README markers)
 *   2. AI workflow rules (inlined from gco-docs core)
 *   3. Precedence rule
 *   4. Inlined root rules + two-section knowledge catalog
 *   5. In-progress work detection (project planning/)
 */
export function buildProjectGuide(): string {
  const coreRoot = getCoreRoot();
  const projectDocsRoot = getProjectDocsRoot();
  const projectRoot = getProjectRoot();
  const sections: string[] = [];

  sections.push(buildProjectDescription(projectRoot));
  sections.push(buildWorkflowRules(coreRoot));
  sections.push(PRECEDENCE_RULE);

  const catalog = buildCatalog(coreRoot, projectDocsRoot);
  sections.push(buildRootRulesAndCatalog(catalog));

  sections.push(buildInProgressSection(projectDocsRoot));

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
export function buildWorkflowRules(coreRoot: string): string {
  const workflowPath = join(coreRoot, 'rules', 'ai', 'workflow.md');
  if (!existsSync(workflowPath)) return '';

  const files: LabeledFile[] = [
    {
      resolvedPath: 'rules/ai/workflow.md',
      absolutePath: workflowPath,
      source: 'core',
      label: 'Workflow Rules',
    },
  ];
  return `## AI Workflow Rules\n\nThese rules govern every task — follow them as written.\n\n${readAndFormatLabeled(files)}`;
}

function buildRootRulesAndCatalog(catalog: Catalog): string {
  const parts: string[] = [];

  const inlineFiles = collectInlineFiles(catalog);
  if (inlineFiles.length > 0) {
    parts.push(
      `## Root Rules\n\nAlways-applicable rules inlined here for quick reference. Scope-specific rules are in the catalog below.\n\n${readAndFormatLabeled(inlineFiles)}`,
    );
  }

  parts.push(buildCatalogIndex(catalog));

  return parts.join('\n\n');
}

/**
 * Collect files marked `project-guide-inline: true` from both sources.
 * @internal Exported for testing.
 */
export function collectInlineFiles(catalog: Catalog): LabeledFile[] {
  const result: LabeledFile[] = [];
  const coreRoot = getCoreRoot();
  const projectDocsRoot = getProjectDocsRoot();

  for (const sourceCatalog of [catalog.core, catalog.project]) {
    const root = sourceCatalog.source === 'core' ? coreRoot : projectDocsRoot;
    for (const cat of sourceCatalog.categories) {
      for (const file of cat.rootFiles) {
        if (file.projectGuideInline) {
          result.push({
            resolvedPath: file.resolvedPath,
            absolutePath: join(root, file.resolvedPath),
            source: sourceCatalog.source,
            label: labelFromPath(file.resolvedPath),
          });
        }
      }
      for (const scope of cat.scopes) {
        for (const file of scope.files) {
          if (file.projectGuideInline) {
            result.push({
              resolvedPath: file.resolvedPath,
              absolutePath: join(root, file.resolvedPath),
              source: sourceCatalog.source,
              label: labelFromPath(file.resolvedPath),
            });
          }
        }
      }
    }
  }

  return result.sort((a, b) => {
    if (a.source !== b.source) return a.source === 'core' ? -1 : 1;
    return a.resolvedPath.localeCompare(b.resolvedPath);
  });
}

function buildCatalogIndex(catalog: Catalog): string {
  const lines = [
    '## Available Knowledge Index',
    '',
    'Paths are full docs()-compatible paths — use them as-is in `docs(["path"])` calls. Each entry is labeled by source.',
    '',
    formatCatalog(catalog, { rulesPreamble: 'Root rules are inlined in the section above. Full list:' }),
  ];
  return lines.join('\n');
}

function labelFromPath(resolvedPath: string): string {
  const filename = resolvedPath.split('/').pop() ?? resolvedPath;
  const stem = filename.replace(/\.md$/, '');
  return stem
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function buildInProgressSection(projectDocsRoot: string): string {
  const activePlans = detectInProgress(projectDocsRoot);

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
    `-> Call docs(["how-to/ai/execute-plan.md"]) to continue.`,
  ].join('\n');
}
