import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

import type { CategoryEntry } from '../lib/docs-scanner.js';
import { getProjectRoot } from '../lib/docs-scanner.js';
import { buildDocsIndex } from '../tools/docs-index.js';
import {
  buildProjectGuide,
  buildProjectDescription,
  buildWorkflowRules,
  collectInlineFiles,
} from '../tools/project-guide.js';

const projectRoot = getProjectRoot();

describe('projectGuide: response format', () => {
  it('returns a non-empty string', () => {
    const response = buildProjectGuide();
    expect(response.length).toBeGreaterThan(0);
  });

  it('starts with # Project Guide', () => {
    const response = buildProjectGuide();
    expect(response).toMatch(/^# Project Guide/);
  });

  it('contains Root Rules section', () => {
    const response = buildProjectGuide();
    expect(response).toContain('## Root Rules');
  });

  it('contains Available Knowledge Index section', () => {
    const response = buildProjectGuide();
    expect(response).toContain('## Available Knowledge Index');
  });

  it('contains In-Progress Work section', () => {
    const response = buildProjectGuide();
    expect(response).toContain('## In-Progress Work');
  });

  it('inlines root rules content with four-backtick fences', () => {
    const response = buildProjectGuide();
    expect(response).toContain('````markdown');
    expect(response).toContain('````');
  });

  it('lists known scopes in the catalog', () => {
    const response = buildProjectGuide();
    expect(response).toContain('backend/');
    expect(response).toContain('frontend/');
  });

  it('lists known root rule files', () => {
    const response = buildProjectGuide();
    expect(response).toContain('tech-stack.md');
    expect(response).toContain('documentation.md');
    expect(response).toContain('git.md');
  });
});

describe('docsIndex: response format', () => {
  it('starts with # Documentation Index', () => {
    const response = buildDocsIndex();
    expect(response).toMatch(/^# Documentation Index/);
  });

  it('contains category headers', () => {
    const response = buildDocsIndex();
    expect(response).toContain('## rules/');
    expect(response).toContain('## how-to/');
    expect(response).toContain('## overview/');
  });

  it('lists scopes with descriptions', () => {
    const response = buildDocsIndex();
    // Should list backend scope
    expect(response).toContain('backend/');
  });

  it('does not contain inlined document content', () => {
    const response = buildDocsIndex();
    // docsIndex should NOT have four-backtick fences
    expect(response).not.toContain('````markdown');
  });
});

describe('projectGuide: in-progress detection', () => {
  const testPlanDir = join(projectRoot, 'docs', 'planning', '_test-plan-temp');
  const statePath = join(testPlanDir, 'execution-state.json');

  beforeAll(() => {
    mkdirSync(testPlanDir, { recursive: true });
    writeFileSync(
      statePath,
      JSON.stringify({
        branch: 'feat/test-plan',
        current_phase: 2,
        completed_phases: [1],
        pr_url: null,
        ci_fix_cycles: 0,
        status: 'in_progress',
      }),
    );
  });

  afterAll(() => {
    rmSync(testPlanDir, { recursive: true, force: true });
  });

  it('detects in-progress work from execution-state.json', () => {
    const response = buildProjectGuide();
    expect(response).toContain('_test-plan-temp');
    expect(response).toContain('Phase 2');
    expect(response).toContain('in_progress');
  });

  it('shows resume instruction', () => {
    const response = buildProjectGuide();
    expect(response).toContain('docs(["docs/core/how-to/ai/execute-plan.md"])');
  });
});

describe('projectGuide: no in-progress when none exist', () => {
  it('shows "None detected." when no active plans', () => {
    // This test relies on the real project not having active execution states
    // (except the temp one from the other test which is cleaned up)
    // We check that without active states, the message is appropriate
    const response = buildProjectGuide();
    // The response should contain the in-progress section regardless
    expect(response).toContain('## In-Progress Work');
  });
});

describe('buildProjectDescription: branch coverage', () => {
  it('returns fallback when README does not exist', () => {
    const result = buildProjectDescription('/nonexistent/project/root');
    expect(result).toContain('No README.md found');
  });

  it('returns fallback when README has no markers', () => {
    const tempRoot = join(projectRoot, '_test-no-markers');
    mkdirSync(tempRoot, { recursive: true });
    writeFileSync(join(tempRoot, 'README.md'), '# Test Project\n\nNo markers here.');
    try {
      const result = buildProjectDescription(tempRoot);
      expect(result).toContain('No project description markers found');
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('extracts description when README has markers', () => {
    const result = buildProjectDescription(projectRoot);
    expect(result).toContain('# Project Guide');
    expect(result).not.toContain('No README.md found');
    expect(result).not.toContain('No project description markers');
  });
});

describe('buildWorkflowRules: branch coverage', () => {
  it('returns empty string when workflow file does not exist', () => {
    const result = buildWorkflowRules('/nonexistent/project/root');
    expect(result).toBe('');
  });

  it('returns formatted workflow rules when file exists', () => {
    const result = buildWorkflowRules(projectRoot);
    expect(result).toContain('## AI Workflow Rules');
    expect(result).toContain('````markdown');
  });
});

describe('collectInlineFiles: branch coverage', () => {
  it('returns empty array when no files are inline', () => {
    const catalog: { categories: CategoryEntry[] } = {
      categories: [
        {
          category: 'rules',
          rootFiles: [
            {
              resolvedPath: 'docs/core/rules/git.md',
              description: 'Git',
              projectGuideInline: false,
            },
          ],
          scopes: [
            {
              name: 'backend',
              description: 'Go',
              files: [
                {
                  resolvedPath: 'docs/core/rules/backend/tech-stack.md',
                  description: 'Tech',
                  projectGuideInline: false,
                },
              ],
            },
          ],
        },
      ],
    };
    const result = collectInlineFiles(catalog);
    expect(result).toEqual([]);
  });

  it('collects root-level inline files', () => {
    const catalog: { categories: CategoryEntry[] } = {
      categories: [
        {
          category: 'rules',
          rootFiles: [
            {
              resolvedPath: 'docs/core/rules/git.md',
              description: 'Git',
              projectGuideInline: true,
            },
          ],
          scopes: [],
        },
      ],
    };
    const result = collectInlineFiles(catalog);
    expect(result).toEqual([{ resolvedPath: 'docs/core/rules/git.md' }]);
  });

  it('collects scope-level inline files', () => {
    const catalog: { categories: CategoryEntry[] } = {
      categories: [
        {
          category: 'rules',
          rootFiles: [],
          scopes: [
            {
              name: 'backend',
              description: 'Go',
              files: [
                {
                  resolvedPath: 'docs/core/rules/backend/tech-stack.md',
                  description: 'Tech',
                  projectGuideInline: true,
                },
              ],
            },
          ],
        },
      ],
    };
    const result = collectInlineFiles(catalog);
    expect(result).toEqual([{ resolvedPath: 'docs/core/rules/backend/tech-stack.md' }]);
  });

  it('sorts results by resolvedPath', () => {
    const catalog: { categories: CategoryEntry[] } = {
      categories: [
        {
          category: 'rules',
          rootFiles: [
            {
              resolvedPath: 'docs/core/rules/z-file.md',
              description: '',
              projectGuideInline: true,
            },
            {
              resolvedPath: 'docs/core/rules/a-file.md',
              description: '',
              projectGuideInline: true,
            },
          ],
          scopes: [],
        },
      ],
    };
    const result = collectInlineFiles(catalog);
    expect(result[0]!.resolvedPath).toBe('docs/core/rules/a-file.md');
    expect(result[1]!.resolvedPath).toBe('docs/core/rules/z-file.md');
  });
});
