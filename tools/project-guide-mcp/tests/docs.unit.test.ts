import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

import { getProjectRoot } from '../lib/docs-scanner.js';
import { buildDocs } from '../tools/docs.js';

const projectRoot = getProjectRoot();

describe('docs: file-level path resolution', () => {
  it('resolves a known core rule file', () => {
    const response = buildDocs(['docs/core/rules/tech-stack.md']);
    expect(response).toContain('# Documents');
    expect(response).toContain('**Requested:** 1 paths');
    expect(response).toContain('**Resolved:** 1 documents');
    expect(response).toContain('**Warnings:** 0');
    expect(response).toContain('> Source: `docs/core/rules/tech-stack.md`');
    expect(response).toContain('docs/core/rules/tech-stack.md');
    expect(response).toContain('````markdown');
  });

  it('resolves a scoped file', () => {
    const response = buildDocs(['docs/core/rules/backend/tech-stack.md']);
    expect(response).toContain('docs/core/rules/backend/tech-stack.md');
    expect(response).toContain('````markdown');
  });

  it('preserves frontmatter in output', () => {
    const response = buildDocs(['docs/core/rules/tech-stack.md']);
    // The raw file content should be included
    expect(response).toContain('# Project Tech Stack');
  });
});

describe('docs: scope-level path resolution', () => {
  it('returns all files in a scope', () => {
    const response = buildDocs(['docs/core/rules/backend']);
    // Known backend files
    expect(response).toContain('code-quality.md');
    expect(response).toContain('tech-stack.md');
  });

  it('returns files with four-backtick fencing', () => {
    const response = buildDocs(['docs/core/rules/backend']);
    expect(response).toContain('````markdown');
  });
});

describe('docs: cross-category loading', () => {
  it('loads from multiple categories in one call', () => {
    const response = buildDocs(['docs/core/rules/git.md', 'docs/core/rules/backend/tech-stack.md']);
    expect(response).toContain('docs/core/rules/git.md');
    expect(response).toContain('docs/core/rules/backend/tech-stack.md');
  });

  it('mixes scope-level and file-level in one call', () => {
    const response = buildDocs(['docs/core/rules/backend', 'docs/core/rules/git.md']);
    expect(response).toContain('docs/core/rules/git.md');
    expect(response).toContain('docs/core/rules/backend/');
  });
});

describe('docs: dual-layer resolution', () => {
  it('resolves explicit full paths against a specific layer', () => {
    const coreResponse = buildDocs(['docs/core/rules/git.md']);
    expect(coreResponse).toContain('docs/core/rules/git.md');

    // Layer is explicit — requesting core path should not include product content
    expect(coreResponse).not.toContain('docs/product/rules/git.md');
  });

  it('returns product-layer files when they exist', () => {
    // Create a temporary product-layer file, test, then clean up synchronously
    const productDir = join(projectRoot, 'docs', 'product', 'rules');
    const testFile = join(productDir, '_test-dual-layer.md');
    mkdirSync(productDir, { recursive: true });
    writeFileSync(
      testFile,
      '---\ndescription: "Test product rule"\n---\n# Test Product Rule\n\nProduct layer content.\n',
    );
    try {
      const response = buildDocs(['docs/product/rules/_test-dual-layer.md']);
      expect(response).toContain('docs/product/rules/_test-dual-layer.md');
      expect(response).toContain('Product layer content');
    } finally {
      rmSync(testFile, { force: true });
    }
  });
});

describe('docs: unknown path warnings', () => {
  it('warns on unknown scope', () => {
    const response = buildDocs(['docs/core/rules/nonexistent']);
    expect(response).toContain('## Warnings');
    expect(response).toContain('Unknown path');
    expect(response).toContain('nonexistent');
    expect(response).toContain('Available scopes');
    expect(response).toContain('Expected full path format');
  });

  it('warns on unknown file', () => {
    const response = buildDocs(['docs/core/rules/backend/does-not-exist.md']);
    expect(response).toContain('## Warnings');
    expect(response).toContain('Unknown path');
    expect(response).toContain('does-not-exist.md');
    expect(response).toContain('Expected full path format');
  });

  it('warns on deprecated short path format', () => {
    const response = buildDocs(['rules/backend/tech-stack.md']);
    expect(response).toContain('## Warnings');
    expect(response).toContain('Unknown path');
    expect(response).toContain('Short category-prefixed paths are no longer supported');
    expect(response).toContain('Expected full path format');
  });

  it('returns valid paths alongside warnings', () => {
    const response = buildDocs(['docs/core/rules/git.md', 'docs/core/rules/nonexistent']);
    expect(response).toContain('docs/core/rules/git.md');
    expect(response).toContain('Unknown path');
  });
});

describe('docs: empty and edge cases', () => {
  it('handles empty paths array', () => {
    const response = buildDocs([]);
    expect(response).toContain('No documents found');
  });

  it('handles entire category request', () => {
    const response = buildDocs(['docs/core/rules']);
    // Should return root-level rule files
    expect(response).toContain('tech-stack.md');
  });
});

describe('docs: deduplication', () => {
  it('deduplicates duplicate requested file paths', () => {
    const response = buildDocs(['docs/core/rules/git.md', 'docs/core/rules/git.md']);

    expect(response).toContain('**Requested:** 1 paths');
    expect(response).toContain('**Resolved:** 1 documents');
    expect(response.match(/> Source: `docs\/core\/rules\/git\.md`/g)).toHaveLength(1);
  });

  it('deduplicates duplicate resolved files from overlapping scope and file requests', () => {
    const response = buildDocs([
      'docs/core/rules/backend',
      'docs/core/rules/backend/tech-stack.md',
    ]);
    expect(response.match(/> Source: `docs\/core\/rules\/backend\/tech-stack\.md`/g)).toHaveLength(
      1,
    );
  });
});
