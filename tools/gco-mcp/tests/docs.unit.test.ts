import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildDocs } from '../tools/docs.js';
import { docsRoot as coreRoot } from '@galanov-and-co/gco-docs';

let tmpProjectDocs: string;
let tmpProjectRoot: string;

beforeEach(() => {
  tmpProjectRoot = mkdtempSync(join(os.tmpdir(), 'gco-mcp-test-'));
  tmpProjectDocs = join(tmpProjectRoot, 'docs');
  mkdirSync(tmpProjectDocs, { recursive: true });
  process.env['VITEST_PROJECT_ROOT'] = tmpProjectRoot;
  process.env['VITEST_PROJECT_DOCS'] = tmpProjectDocs;
});

afterEach(() => {
  rmSync(tmpProjectRoot, { recursive: true, force: true });
  delete process.env['VITEST_PROJECT_ROOT'];
  delete process.env['VITEST_PROJECT_DOCS'];
});

function withFm(description: string, body: string): string {
  return `---\ndescription: "${description}"\n---\n\n${body}`;
}

function writeProject(rel: string, content: string): void {
  const abs = join(tmpProjectDocs, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content);
}

describe('buildDocs: core resolution', () => {
  it('resolves a known core rule file with source label', () => {
    const response = buildDocs(['rules/git.md']);
    expect(response).toContain('# Documents');
    expect(response).toContain('**Resolved:** 1 documents');
    expect(response).toContain('> Source: `rules/git.md` (source: core)');
    expect(response).toContain('````markdown');
  });

  it('resolves a scoped core file', () => {
    const response = buildDocs(['rules/frontend/styling.md']);
    expect(response).toContain('rules/frontend/styling.md');
    expect(response).toContain('(source: core)');
  });

  it('resolves an entire core scope and returns multiple files', () => {
    const response = buildDocs(['rules/frontend']);
    const match = /\*\*Resolved:\*\* (\d+) documents/.exec(response);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBeGreaterThanOrEqual(2);
    expect(response).toContain('rules/frontend/');
  });

  it('preserves frontmatter in inlined content', () => {
    const response = buildDocs(['rules/git.md']);
    expect(response).toContain('description:');
  });
});

describe('buildDocs: project resolution', () => {
  it('resolves project-only files with project source label', () => {
    writeProject('rules/api/_scope.md', withFm('Project API rules.', 'Project API rules description.'));
    writeProject('rules/api/billing.md', withFm('Billing rules.', '# Billing\n\n## 1. Foo\n\nBody.'));

    const response = buildDocs(['rules/api/billing.md']);
    expect(response).toContain('rules/api/billing.md');
    expect(response).toContain('(source: project)');
    expect(response).not.toContain('(source: core)');
  });

  it('resolves planning paths from the project corpus', () => {
    writeProject('planning/foo/plan.md', withFm('Plan for foo.', '# Plan\n\nContent.'));
    const response = buildDocs(['planning/foo/plan.md']);
    expect(response).toContain('planning/foo/plan.md');
    expect(response).toContain('(source: project)');
  });
});

describe('buildDocs: two-source returns when path exists in both', () => {
  it('returns both versions for a path shadowed by the project', () => {
    writeProject('rules/git.md', withFm('Project git override.', '# Git (project)\n\n## 1. Override\n\nProject override content.'));

    const response = buildDocs(['rules/git.md']);
    expect(response).toContain('**Resolved:** 2 documents');
    expect(response).toContain('(source: core)');
    expect(response).toContain('(source: project)');
    // Both labels appear in their respective sections
    expect(response.match(/> Source: `rules\/git\.md`/g)?.length).toBe(2);
  });
});

describe('buildDocs: warnings and miss hints', () => {
  it('warns on unknown path with available-files hint', () => {
    const response = buildDocs(['rules/frontend/does-not-exist.md']);
    expect(response).toContain('## Warnings');
    expect(response).toContain('Unknown path');
    expect(response).toContain('Available files in rules/frontend/');
  });

  it('warns on unknown scope with available-scopes hint', () => {
    const response = buildDocs(['rules/nonexistent-scope']);
    expect(response).toContain('## Warnings');
    expect(response).toContain('Available scopes under rules/');
  });

  it('warns on legacy docs/{core|product}/ prefix', () => {
    const response = buildDocs(['docs/core/rules/git.md']);
    expect(response).toContain('## Warnings');
    expect(response).toContain('Legacy docs/{core|product}/');
  });

  it('returns valid documents alongside warnings', () => {
    const response = buildDocs(['rules/git.md', 'rules/nonexistent-scope']);
    expect(response).toContain('rules/git.md');
    expect(response).toContain('Unknown path');
  });
});

describe('buildDocs: deduplication', () => {
  it('deduplicates duplicate requested paths', () => {
    const response = buildDocs(['rules/git.md', 'rules/git.md']);
    expect(response).toContain('**Requested:** 1 paths');
    expect(response).toContain('**Resolved:** 1 documents');
  });

  it('deduplicates within a source but keeps cross-source pairs', () => {
    writeProject('rules/git.md', withFm('Project git override.', '# Git\n\n## 1. Foo\n\nBody.'));
    const response = buildDocs(['rules/git.md', 'rules/git.md']);
    expect(response).toContain('**Resolved:** 2 documents');
  });

  it('deduplicates resolved files from overlapping scope and file requests', () => {
    const response = buildDocs(['rules/frontend', 'rules/frontend/styling.md']);
    const matches = response.match(/> Source: `rules\/frontend\/styling\.md` \(source: core\)/g);
    expect(matches?.length).toBe(1);
  });
});

describe('buildDocs: edge cases', () => {
  it('handles empty paths array', () => {
    const response = buildDocs([]);
    expect(response).toContain('No documents found');
  });

  it('handles entire core category request', () => {
    const response = buildDocs(['rules']);
    expect(response).toContain('rules/');
    expect(response).toContain('(source: core)');
  });

  it('reads source from gco-docs package', () => {
    expect(coreRoot).toContain('docs/gco');
  });
});
