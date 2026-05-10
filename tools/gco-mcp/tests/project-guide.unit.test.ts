import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  buildProjectGuide,
  buildProjectDescription,
  buildWorkflowRules,
  collectInlineFiles,
} from '../tools/project-guide.js';
import { buildDocsIndex } from '../tools/docs-index.js';
import { buildCatalog } from '../lib/docs-scanner.js';
import { docsRoot as coreRoot } from '@galanov-and-co/gco-docs';

let tmpProjectRoot: string;
let tmpProjectDocs: string;

function withFm(description: string, body: string, extraFm = ''): string {
  return `---\ndescription: "${description}"\n${extraFm}---\n\n${body}`;
}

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

function writeProject(rel: string, content: string): void {
  const abs = join(tmpProjectDocs, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content);
}

function writeProjectReadme(content: string): void {
  writeFileSync(join(tmpProjectRoot, 'README.md'), content);
}

describe('buildProjectGuide: response format', () => {
  it('returns a non-empty string starting with # Project Guide', () => {
    const response = buildProjectGuide();
    expect(response.length).toBeGreaterThan(0);
    expect(response).toMatch(/^# Project Guide/);
  });

  it('includes the AI Workflow Rules section from the core corpus', () => {
    const response = buildProjectGuide();
    expect(response).toContain('## AI Workflow Rules');
    expect(response).toContain('(source: core)');
    expect(response).toContain('````markdown');
  });

  it('includes the precedence rule line', () => {
    const response = buildProjectGuide();
    expect(response).toContain('Precedence:');
    expect(response).toContain('project-specific takes precedence');
  });

  it('includes the two-section knowledge catalog', () => {
    const response = buildProjectGuide();
    expect(response).toContain('## Universal core');
    expect(response).toContain('## Project-specific');
  });

  it('includes the in-progress section', () => {
    const response = buildProjectGuide();
    expect(response).toContain('## In-Progress Work');
    expect(response).toContain('None detected.');
  });

  it('detects in-progress plans from project planning', () => {
    mkdirSync(join(tmpProjectDocs, 'planning', 'foo'), { recursive: true });
    writeFileSync(
      join(tmpProjectDocs, 'planning', 'foo', 'execution-state.json'),
      JSON.stringify({ current_phase: 2, completed_phases: [1], status: 'in_progress' }),
    );
    const response = buildProjectGuide();
    expect(response).toContain('Resuming plan: planning/foo/');
    expect(response).toContain('Phase 2 status: in_progress');
    expect(response).toContain('docs(["how-to/ai/execute-plan.md"])');
  });

  it('lists known core scopes in the catalog', () => {
    const response = buildProjectGuide();
    expect(response).toContain('rules/frontend/');
  });

  it('lists project files in the project section', () => {
    writeProject(
      'rules/api/_scope.md',
      withFm('Project API rules.', 'Project API rules description.'),
    );
    writeProject(
      'rules/api/billing.md',
      withFm('Billing rule for charges.', '# Billing\n\n## 1. Foo\n\nBody.'),
    );

    const response = buildProjectGuide();
    expect(response).toContain('rules/api/billing.md');
    expect(response).toContain('## Project-specific');
  });

  it('shows project-specific catalog as empty placeholder when no project docs', () => {
    const response = buildProjectGuide();
    expect(response).toContain('## Project-specific');
    expect(response).toContain('_(none)_');
  });
});

describe('buildDocsIndex: response format', () => {
  it('starts with # Documentation Index', () => {
    const response = buildDocsIndex();
    expect(response).toMatch(/^# Documentation Index/);
  });

  it('contains both source sections', () => {
    const response = buildDocsIndex();
    expect(response).toContain('## Universal core');
    expect(response).toContain('## Project-specific');
  });

  it('contains category headers within each source', () => {
    const response = buildDocsIndex();
    expect(response).toContain('### rules/');
    expect(response).toContain('### how-to/');
    expect(response).toContain('### overview/');
  });

  it('does not inline document content', () => {
    const response = buildDocsIndex();
    expect(response).not.toContain('````markdown');
  });
});

describe('buildProjectDescription', () => {
  it('returns fallback when README does not exist', () => {
    const result = buildProjectDescription('/nonexistent/path');
    expect(result).toContain('No README.md found');
  });

  it('returns fallback when README has no markers', () => {
    writeProjectReadme('# Test\n\nNo markers here.');
    const result = buildProjectDescription(tmpProjectRoot);
    expect(result).toContain('No project description markers found');
  });

  it('extracts description when README has markers', () => {
    writeProjectReadme(
      '# Test\n\n<!-- mcp:project-description -->\nHello world.\n<!-- mcp:project-description -->\n',
    );
    const result = buildProjectDescription(tmpProjectRoot);
    expect(result).toContain('# Project Guide');
    expect(result).toContain('Hello world.');
  });
});

describe('buildWorkflowRules', () => {
  it('returns empty string when workflow file does not exist', () => {
    const result = buildWorkflowRules('/nonexistent/path');
    expect(result).toBe('');
  });

  it('returns formatted workflow rules from a real core root', () => {
    const result = buildWorkflowRules(coreRoot);
    expect(result).toContain('## AI Workflow Rules');
    expect(result).toContain('(source: core)');
    expect(result).toContain('````markdown');
  });
});

describe('collectInlineFiles', () => {
  it('returns inline files from both sources', () => {
    writeProject(
      'rules/inline-project.md',
      withFm('Project inline rule.', '# Inline\n\n## 1. Foo\n\nShort.', 'project-guide-inline: true\n'),
    );
    const catalog = buildCatalog(coreRoot, tmpProjectDocs);
    const files = collectInlineFiles(catalog);
    const projectFile = files.find((f) => f.resolvedPath === 'rules/inline-project.md');
    expect(projectFile).toBeDefined();
    expect(projectFile!.source).toBe('project');
  });

  it('orders core before project', () => {
    writeProject(
      'rules/zzz-project.md',
      withFm('Project last.', '# Z\n\n## 1. Foo\n\nBody.', 'project-guide-inline: true\n'),
    );
    const catalog = buildCatalog(coreRoot, tmpProjectDocs);
    const files = collectInlineFiles(catalog);
    if (files.length >= 2) {
      const firstProject = files.findIndex((f) => f.source === 'project');
      const lastCore = (() => {
        let idx = -1;
        files.forEach((f, i) => {
          if (f.source === 'core') idx = i;
        });
        return idx;
      })();
      if (firstProject !== -1 && lastCore !== -1) {
        expect(lastCore).toBeLessThan(firstProject);
      }
    }
  });
});
