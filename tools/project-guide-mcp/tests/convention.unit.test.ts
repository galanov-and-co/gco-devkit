import { readdirSync, readFileSync, existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

import {
  formatFileEntry,
  formatScopeEntry,
  formatCategoryHeader,
  formatCatalogEntries,
} from '../lib/catalog-formatter.js';
import { readAndFormat, extractMarkers } from '../lib/docs-reader.js';
import {
  getProjectRoot,
  buildCatalog,
  extractFrontmatterFields,
  resolvePaths,
} from '../lib/docs-scanner.js';
import { detectInProgress } from '../lib/state-reader.js';
import { buildProjectGuide } from '../tools/project-guide.js';

const projectRoot = getProjectRoot();
const CATEGORIES = ['rules', 'how-to', 'overview'] as const;
const LAYERS = ['core', 'product'] as const;

/**
 * Rough token estimate: ~4 chars per token for English text.
 */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Collect all scope directories across all layers and categories.
 */
function collectScopeDirectories(): { path: string; label: string }[] {
  const dirs: { path: string; label: string }[] = [];
  for (const layer of LAYERS) {
    for (const category of CATEGORIES) {
      const catDir = join(projectRoot, 'docs', layer, category);
      if (!existsSync(catDir)) continue;
      const entries = readdirSync(catDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name !== 'node_modules') {
          dirs.push({
            path: join(catDir, entry.name),
            label: `docs/${layer}/${category}/${entry.name}`,
          });
        }
      }
    }
  }
  return dirs;
}

/**
 * Collect all markdown files (excluding _scope.md) across all layers and categories.
 */
function collectMarkdownFiles(): { path: string; label: string }[] {
  const files: { path: string; label: string }[] = [];

  function walk(dir: string, prefix: string): void {
    if (!existsSync(dir)) return;
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== 'node_modules') {
        walk(join(dir, entry.name), `${prefix}/${entry.name}`);
      } else if (entry.isFile() && entry.name.endsWith('.md') && entry.name !== '_scope.md') {
        files.push({
          path: join(dir, entry.name),
          label: `${prefix}/${entry.name}`,
        });
      }
    }
  }

  for (const layer of LAYERS) {
    for (const category of CATEGORIES) {
      walk(join(projectRoot, 'docs', layer, category), `docs/${layer}/${category}`);
    }
  }
  return files;
}

describe('convention: _scope.md presence', () => {
  const scopeDirs = collectScopeDirectories();

  it('has scope directories to validate', () => {
    expect(scopeDirs.length).toBeGreaterThan(0);
  });

  it.each(scopeDirs.map((d) => [d.label, d.path]))('%s has _scope.md', (_label, dirPath) => {
    const scopeFile = join(dirPath, '_scope.md');
    expect(existsSync(scopeFile), `Missing _scope.md in ${_label}`).toBe(true);
  });

  it.each(scopeDirs.map((d) => [d.label, d.path]))(
    '%s _scope.md has non-empty first line',
    (_label, dirPath) => {
      const scopeFile = join(dirPath, '_scope.md');
      if (!existsSync(scopeFile)) return; // Covered by presence test
      const content = readFileSync(scopeFile, 'utf-8').trim();
      expect(content.length, `Empty _scope.md in ${_label}`).toBeGreaterThan(0);
      const firstLine = content.split('\n')[0]?.trim() ?? '';
      expect(firstLine.length, `Empty first line in _scope.md at ${_label}`).toBeGreaterThan(0);
    },
  );
});

describe('convention: frontmatter description', () => {
  const mdFiles = collectMarkdownFiles();

  it('has markdown files to validate', () => {
    expect(mdFiles.length).toBeGreaterThan(0);
  });

  it('all docs have YAML frontmatter with non-empty description', () => {
    const missing: string[] = [];

    for (const file of mdFiles) {
      const content = readFileSync(file.path, 'utf-8');
      const match = /^---\n([\s\S]*?)\n---/.exec(content);
      if (!match) {
        missing.push(`${file.label}: no frontmatter`);
        continue;
      }
      const frontmatter = match[1] ?? '';
      const descMatch = /^description:\s*"?([^"\n]+)"?\s*$/m.exec(frontmatter);
      if (!descMatch?.[1]?.trim()) {
        missing.push(`${file.label}: missing or empty description`);
      }
    }

    expect(missing, `Files missing frontmatter description:\n${missing.join('\n')}`).toHaveLength(
      0,
    );
  });
});

describe('convention: directory structure', () => {
  it('only has expected categories under docs/core/', () => {
    const coreDir = join(projectRoot, 'docs', 'core');
    if (!existsSync(coreDir)) return;
    const entries = readdirSync(coreDir, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    for (const dir of dirs) {
      expect(CATEGORIES as readonly string[]).toContain(dir);
    }
  });

  it('only has expected categories under docs/product/', () => {
    const productDir = join(projectRoot, 'docs', 'product');
    if (!existsSync(productDir)) return;
    const entries = readdirSync(productDir, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    for (const dir of dirs) {
      expect(CATEGORIES as readonly string[]).toContain(dir);
    }
  });

  it('scope directory names are kebab-case', () => {
    const scopeDirs = collectScopeDirectories();
    for (const dir of scopeDirs) {
      const name = dir.path.split('/').pop()!;
      expect(name, `${dir.label} is not kebab-case`).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
    }
  });
});

describe('convention: token budgets', () => {
  it('inlined documents (project-guide-inline: true) total under 2000 tokens', () => {
    const mdFiles = collectMarkdownFiles();
    let totalContent = '';

    for (const file of mdFiles) {
      const fields = extractFrontmatterFields(file.path);
      if (fields.projectGuideInline) {
        totalContent += readFileSync(file.path, 'utf-8');
      }
    }

    const tokens = estimateTokens(totalContent);
    expect(tokens, `Inlined documents are ~${String(tokens)} tokens, limit is 2000`).toBeLessThan(
      2000,
    );
  });

  it('projectGuide() response under 6000 tokens', () => {
    const response = buildProjectGuide();
    const tokens = estimateTokens(response);
    expect(tokens, `projectGuide() is ~${String(tokens)} tokens, limit is 6000`).toBeLessThan(6000);
  });
});

describe('convention: catalog accuracy', () => {
  it('buildCatalog discovers all scope directories', () => {
    const catalog = buildCatalog(projectRoot);
    const scopeDirs = collectScopeDirectories();

    // Group scope dirs by category
    const expectedScopes = new Map<string, Set<string>>();
    for (const dir of scopeDirs) {
      // Extract category and scope name from label like "docs/core/rules/backend"
      const parts = dir.label.split('/');
      const category = parts[2] ?? ''; // rules, how-to, overview
      const scope = parts[3] ?? ''; // backend, frontend, etc.
      if (!expectedScopes.has(category)) {
        expectedScopes.set(category, new Set());
      }
      expectedScopes.get(category)!.add(scope);
    }

    for (const cat of catalog.categories) {
      const expected = expectedScopes.get(cat.category);
      if (!expected) continue;
      const actual = new Set(cat.scopes.map((s) => s.name));
      for (const scope of expected) {
        expect(actual.has(scope), `Missing scope '${scope}' in ${cat.category} catalog`).toBe(true);
      }
    }
  });

  it('buildCatalog discovers root files', () => {
    const catalog = buildCatalog(projectRoot);
    const rulesCategory = catalog.categories.find((c) => c.category === 'rules');
    expect(rulesCategory).toBeDefined();
    const rootFileNames = rulesCategory!.rootFiles.map((f) => f.resolvedPath.split('/').pop());
    // Known root rules that must exist
    expect(rootFileNames).toContain('tech-stack.md');
    expect(rootFileNames).toContain('documentation.md');
    expect(rootFileNames).toContain('git.md');
  });
});

describe('docs-reader: error handling', () => {
  it('readAndFormat returns warning for unreadable file', () => {
    const result = readAndFormat([
      { resolvedPath: 'docs/core/rules/nonexistent.md', absolutePath: '/nonexistent/path/file.md' },
    ]);
    expect(result).toContain('### Nonexistent');
    expect(result).toContain('> Source: `docs/core/rules/nonexistent.md`');
    expect(result).toContain('WARNING: Could not read file.');
    expect(result).not.toContain('````markdown');
  });

  it('readAndFormat returns mix of content and warnings', () => {
    const knownFile = join(projectRoot, 'docs', 'core', 'rules', 'git.md');
    const result = readAndFormat([
      { resolvedPath: 'docs/core/rules/git.md', absolutePath: knownFile },
      { resolvedPath: 'docs/core/rules/missing.md', absolutePath: '/nonexistent/path/missing.md' },
    ]);
    expect(result).toContain('### Git Workflow');
    expect(result).toContain('> Source: `docs/core/rules/git.md`');
    expect(result).toContain('````markdown');
    expect(result).toContain('WARNING: Could not read file.');
  });

  it('extractMarkers returns empty string for nonexistent file', () => {
    const result = extractMarkers('/nonexistent/path/file.md', 'some-marker');
    expect(result).toBe('');
  });

  it('extractMarkers returns empty string when marker not found in file', () => {
    // README.md exists but 'nonexistent-marker' won't be found
    const readmePath = join(projectRoot, 'README.md');
    const result = extractMarkers(readmePath, 'nonexistent-marker');
    expect(result).toBe('');
  });
});

describe('catalog-formatter: branch coverage', () => {
  it('formatFileEntry with description', () => {
    expect(formatFileEntry('test.md', 'A description')).toBe('- test.md: "A description"');
  });

  it('formatFileEntry without description', () => {
    expect(formatFileEntry('test.md', '')).toBe('- test.md');
  });

  it('formatScopeEntry with description', () => {
    expect(
      formatScopeEntry({ name: 'backend', description: 'Go services', files: [] }, 'rules', 'core'),
    ).toBe('- docs/core/rules/backend/ -- Go services');
  });

  it('formatScopeEntry without description', () => {
    expect(
      formatScopeEntry({ name: 'backend', description: '', files: [] }, 'rules', 'product'),
    ).toBe('- docs/product/rules/backend/');
  });

  it('formatCategoryHeader for unknown category', () => {
    const result = formatCategoryHeader('unknown', { headingLevel: 2, verbose: false });
    expect(result).toBe('## unknown/');
  });

  it('formatCategoryHeader verbose mode', () => {
    const result = formatCategoryHeader('rules', { headingLevel: 2, verbose: true });
    expect(result).toContain('## rules/');
    expect(result).toContain('Prescriptive constraints');
  });

  it('formatCategoryHeader non-verbose mode', () => {
    const result = formatCategoryHeader('rules', { headingLevel: 2, verbose: false });
    expect(result).toContain('## rules/');
    expect(result).not.toContain('Prescriptive constraints');
  });

  it('formatCatalogEntries with rulesPreamble', () => {
    const categories = [
      { category: 'rules' as const, rootFiles: [], scopes: [] },
      { category: 'how-to' as const, rootFiles: [], scopes: [] },
    ];
    const lines = formatCatalogEntries(categories, {
      headingLevel: 3,
      verbose: false,
      rulesPreamble: 'Root rules are inlined above.',
    });
    expect(lines).toContain('Root rules are inlined above.');
  });

  it('formatCatalogEntries without rulesPreamble', () => {
    const categories = [{ category: 'rules' as const, rootFiles: [], scopes: [] }];
    const lines = formatCatalogEntries(categories, { headingLevel: 3, verbose: false });
    expect(lines).not.toContain('Root rules are inlined above.');
  });

  it('formatCatalogEntries with rootFiles and scoped files', () => {
    const categories = [
      {
        category: 'rules' as const,
        rootFiles: [
          {
            resolvedPath: 'docs/core/rules/git.md',
            description: 'Git workflow',
            projectGuideInline: false,
          },
        ],
        scopes: [
          {
            name: 'backend',
            description: 'Go services',
            files: [
              {
                resolvedPath: 'docs/core/rules/backend/tech-stack.md',
                description: 'Backend tech',
                projectGuideInline: false,
              },
            ],
          },
        ],
      },
    ];
    const lines = formatCatalogEntries(categories, { headingLevel: 2, verbose: false });
    const output = lines.join('\n');
    expect(output).toContain('docs/core/rules/git.md: "Git workflow"');
    expect(output).toContain('- docs/core/rules/backend/ -- Go services');
    expect(output).toContain('docs/core/rules/backend/tech-stack.md: "Backend tech"');
  });

  it('formatCatalogEntries preserves both core and product file paths with same filename', () => {
    const categories = [
      {
        category: 'rules' as const,
        rootFiles: [
          {
            resolvedPath: 'docs/core/rules/frontend-aesthetics.md',
            description: 'Core aesthetics',
            projectGuideInline: false,
          },
          {
            resolvedPath: 'docs/product/rules/frontend-aesthetics.md',
            description: 'Product aesthetics',
            projectGuideInline: false,
          },
        ],
        scopes: [],
      },
    ];

    const lines = formatCatalogEntries(categories, { headingLevel: 2, verbose: false });
    const output = lines.join('\n');
    expect(output).toContain('docs/core/rules/frontend-aesthetics.md: "Core aesthetics"');
    expect(output).toContain('docs/product/rules/frontend-aesthetics.md: "Product aesthetics"');
  });

  it('formatCatalogEntries rulesPreamble not applied to non-rules category', () => {
    const categories = [{ category: 'how-to' as const, rootFiles: [], scopes: [] }];
    const lines = formatCatalogEntries(categories, {
      headingLevel: 2,
      verbose: false,
      rulesPreamble: 'Only for rules.',
    });
    expect(lines).not.toContain('Only for rules.');
  });
});

describe('state-reader: branch coverage', () => {
  const planningDir = join(projectRoot, 'docs', 'planning');

  it('detectInProgress handles completed plan', () => {
    // Create a temp plan with completed status
    const tempDir = join(planningDir, '_test-completed');
    mkdirSync(tempDir, { recursive: true });
    writeFileSync(
      join(tempDir, 'execution-state.json'),
      JSON.stringify({
        current_phase: 3,
        completed_phases: [1, 2, 3],
        status: 'completed',
      }),
    );
    try {
      const plans = detectInProgress(projectRoot);
      // Should NOT include the completed plan
      const found = plans.find((p) => p.planPath.includes('_test-completed'));
      expect(found).toBeUndefined();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('detectInProgress handles phase that is already completed', () => {
    const tempDir = join(planningDir, '_test-phase-done');
    mkdirSync(tempDir, { recursive: true });
    writeFileSync(
      join(tempDir, 'execution-state.json'),
      JSON.stringify({
        current_phase: 2,
        completed_phases: [1, 2],
        status: 'in_progress',
      }),
    );
    try {
      const plans = detectInProgress(projectRoot);
      const found = plans.find((p) => p.planPath.includes('_test-phase-done'));
      expect(found).toBeDefined();
      expect(found!.phaseStatus).toBe('complete');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('detectInProgress handles invalid JSON', () => {
    const tempDir = join(planningDir, '_test-invalid-json');
    mkdirSync(tempDir, { recursive: true });
    writeFileSync(join(tempDir, 'execution-state.json'), 'not valid json{{{');
    try {
      const plans = detectInProgress(projectRoot);
      const found = plans.find((p) => p.planPath.includes('_test-invalid-json'));
      expect(found).toBeUndefined();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('detectInProgress handles missing required fields', () => {
    const tempDir = join(planningDir, '_test-missing-fields');
    mkdirSync(tempDir, { recursive: true });
    writeFileSync(
      join(tempDir, 'execution-state.json'),
      JSON.stringify({ some_other_field: 'value' }),
    );
    try {
      const plans = detectInProgress(projectRoot);
      const found = plans.find((p) => p.planPath.includes('_test-missing-fields'));
      expect(found).toBeUndefined();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('detectInProgress handles missing completed_phases field', () => {
    const tempDir = join(planningDir, '_test-no-completed-phases');
    mkdirSync(tempDir, { recursive: true });
    writeFileSync(
      join(tempDir, 'execution-state.json'),
      JSON.stringify({
        current_phase: 1,
        status: 'in_progress',
        // no completed_phases field
      }),
    );
    try {
      const plans = detectInProgress(projectRoot);
      const found = plans.find((p) => p.planPath.includes('_test-no-completed-phases'));
      expect(found).toBeDefined();
      expect(found!.phaseStatus).toBe('in_progress');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('detectInProgress returns empty for nonexistent planning dir', () => {
    const plans = detectInProgress('/nonexistent/project/root');
    expect(plans).toEqual([]);
  });
});

describe('docs-scanner: additional branch coverage', () => {
  it('resolvePaths warns on empty category with no documents', () => {
    // Use a temp project root with an empty category directory
    const tempRoot = join(projectRoot, '_test-empty-category');
    const emptyDir = join(tempRoot, 'docs', 'core', 'rules');
    mkdirSync(emptyDir, { recursive: true });
    try {
      const result = resolvePaths(tempRoot, ['docs/core/rules']);
      expect(result.warnings.length).toBeGreaterThan(0);
      expect(result.warnings[0]).toContain('No documents found');
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('findAlternatives falls back to scope listing when file not in scope', () => {
    // Request a nonexistent file in a nonexistent scope
    const result = resolvePaths(projectRoot, ['docs/core/rules/nonexistent-scope/missing.md']);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings[0]).toContain('Available scopes');
  });

  it('resolvePaths warns on deprecated short path', () => {
    const result = resolvePaths(projectRoot, ['rules/backend/tech-stack.md']);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings[0]).toContain('Short category-prefixed paths are no longer supported');
    expect(result.warnings[0]).toContain('Expected full path format');
  });

  it('extractFrontmatterFields handles file with no frontmatter', () => {
    const tempFile = join(projectRoot, '_test-no-frontmatter.md');
    writeFileSync(tempFile, '# Just a heading\n\nNo frontmatter here.');
    try {
      const result = extractFrontmatterFields(tempFile);
      expect(result.description).toBe('');
      expect(result.projectGuideInline).toBe(false);
    } finally {
      rmSync(tempFile, { force: true });
    }
  });

  it('extractFrontmatterFields handles unreadable file', () => {
    const result = extractFrontmatterFields('/nonexistent/path/file.md');
    expect(result.description).toBe('');
    expect(result.projectGuideInline).toBe(false);
  });

  it('buildCatalog merges scopes from core and product layers', () => {
    // Create a temp project root with overlapping scopes in core and product
    const tempRoot = join(projectRoot, '_test-merge-scopes');
    const coreDir = join(tempRoot, 'docs', 'core', 'rules', 'shared-scope');
    const productDir = join(tempRoot, 'docs', 'product', 'rules', 'shared-scope');
    mkdirSync(coreDir, { recursive: true });
    mkdirSync(productDir, { recursive: true });
    writeFileSync(join(coreDir, 'core-file.md'), '---\ndescription: "Core file"\n---\n# Core\n');
    writeFileSync(
      join(productDir, 'product-file.md'),
      '---\ndescription: "Product file"\n---\n# Product\n',
    );
    // Add _scope.md with description only in product layer
    writeFileSync(join(productDir, '_scope.md'), 'Shared scope description');
    try {
      const catalog = buildCatalog(tempRoot);
      const rulesCategory = catalog.categories.find((c) => c.category === 'rules');
      expect(rulesCategory).toBeDefined();
      const sharedScope = rulesCategory!.scopes.find((s) => s.name === 'shared-scope');
      expect(sharedScope).toBeDefined();
      // Should have files from both layers
      expect(sharedScope!.files.length).toBe(2);
      // Description should come from the product layer (core had none)
      expect(sharedScope!.description).toBe('Shared scope description');
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('buildCatalog handles nonexistent category directories', () => {
    // Use a temp project root with only one category present
    const tempRoot = join(projectRoot, '_test-partial-categories');
    const rulesDir = join(tempRoot, 'docs', 'core', 'rules');
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(join(rulesDir, 'test.md'), '---\ndescription: "Test"\n---\n# Test\n');
    try {
      const catalog = buildCatalog(tempRoot);
      // Should still have all 3 categories but how-to and overview should be empty
      expect(catalog.categories.length).toBe(3);
      const howTo = catalog.categories.find((c) => c.category === 'how-to');
      expect(howTo).toBeDefined();
      expect(howTo!.rootFiles.length).toBe(0);
      expect(howTo!.scopes.length).toBe(0);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('resolvePaths finds file alternatives in existing scope', () => {
    // Request a nonexistent file in a known scope
    const result = resolvePaths(projectRoot, ['docs/core/rules/backend/nonexistent.md']);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings[0]).toContain('Available files in docs/core/rules/backend/');
  });
});
