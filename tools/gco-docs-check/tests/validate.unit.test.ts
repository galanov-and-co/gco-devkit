import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateDocs } from '../src/validate.js';
import type { ValidationIssue } from '../src/types.js';

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-docs-check-'));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function write(rel: string, body: string): void {
  const abs = path.join(tmpRoot, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

function mkdir(rel: string): void {
  fs.mkdirSync(path.join(tmpRoot, rel), { recursive: true });
}

function withFm(description: string, body: string, extra: Record<string, unknown> = {}): string {
  const fmLines = [`description: ${JSON.stringify(description)}`];
  for (const [k, v] of Object.entries(extra)) {
    if (typeof v === 'string') {
      fmLines.push(`${k}: ${JSON.stringify(v)}`);
    } else if (Array.isArray(v)) {
      fmLines.push(`${k}:`);
      for (const item of v) fmLines.push(`  - ${JSON.stringify(item)}`);
    } else {
      fmLines.push(`${k}: ${String(v)}`);
    }
  }
  return `---\n${fmLines.join('\n')}\n---\n\n${body}`;
}

const VALID_DESC = 'A valid description with at least ten characters of body text.';

function validRule(title = 'Foo'): string {
  return withFm(VALID_DESC, `# ${title}\n\n## 1. ${title} Rule\n\nBody.\n`);
}

function validHowTo(title = 'Deploy'): string {
  return withFm(VALID_DESC, `# ${title}\n\nSteps to perform the task.\n`);
}

function validOverview(title = 'Architecture'): string {
  return withFm(VALID_DESC, `# ${title}\n\nOverview content.\n`);
}

function validScope(): string {
  return withFm(VALID_DESC, `Scope description body.\n`);
}

function codes(issues: ValidationIssue[]): string[] {
  return issues.map((i) => i.code);
}

function errors(issues: ValidationIssue[]): ValidationIssue[] {
  return issues.filter((i) => i.severity === 'error');
}

function warns(issues: ValidationIssue[]): ValidationIssue[] {
  return issues.filter((i) => i.severity === 'warn');
}

describe('validateDocs — valid corpus', () => {
  it('a well-formed corpus produces zero errors', () => {
    write('rules/code-style.md', validRule('Code Style'));
    write('rules/git.md', validRule('Git'));
    write('rules/frontend/_scope.md', validScope());
    write('rules/frontend/styling.md', validRule('Styling'));
    write('how-to/deploy.md', validHowTo('Deploy'));
    write('overview/architecture.md', validOverview('Architecture'));

    const issues = validateDocs(tmpRoot);
    expect(errors(issues)).toEqual([]);
  });
});

describe('validateDocs — structural', () => {
  it('flags missing _scope.md in scope subdirectories', () => {
    write('rules/frontend/styling.md', validRule('Styling'));
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('structural.missing-scope-md');
  });

  it('flags forbidden core/ wrapper at corpus root', () => {
    mkdir('core');
    write('rules/code-style.md', validRule());
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    const offending = errors(issues).filter((i) => i.code === 'structural.forbidden-core-product-dir');
    expect(offending.length).toBe(1);
    expect(offending[0].path).toBe('core');
  });

  it('flags forbidden product/ wrapper inside a category', () => {
    write('rules/product/foo.md', validRule());
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('structural.forbidden-core-product-dir');
  });

  it('flags deep nesting under a scope', () => {
    write('rules/frontend/_scope.md', validScope());
    write('rules/frontend/styling.md', validRule());
    mkdir('rules/frontend/nested');
    write('rules/frontend/nested/buried.md', validRule());
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('structural.deep-nesting');
  });

  it('flags non-kebab scope directory names', () => {
    write('rules/FrontEnd/_scope.md', validScope());
    write('rules/FrontEnd/styling.md', validRule());
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('structural.scope-not-kebab');
  });

  it('flags non-kebab filenames', () => {
    write('rules/CodeStyle.md', validRule());
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('structural.filename-not-kebab');
  });

  it('warns when a category exists but is empty', () => {
    mkdir('rules');
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(warns(issues))).toContain('structural.empty-category');
  });

  it('rejects planning/ when allowPlanning=false (gco-docs corpus)', () => {
    write('rules/code-style.md', validRule());
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());
    write('planning/foo/plan.md', validHowTo('Plan'));

    const issues = validateDocs(tmpRoot, { allowPlanning: false });
    // Planning files are simply not walked when disallowed; no .md from planning is recorded.
    // But the directory presence itself is currently silent — categories beyond the allowed set are ignored.
    // What we do verify: nothing under planning/ becomes part of the catalog (no xref errors etc.).
    const planningRefs = issues.filter((i) => i.path.startsWith('planning/'));
    expect(planningRefs).toEqual([]);
  });
});

describe('validateDocs — frontmatter', () => {
  it('flags missing frontmatter delimiter', () => {
    write('rules/code-style.md', `# Code Style\n\nBody without frontmatter.\n`);
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('frontmatter.missing');
  });

  it('flags missing description field', () => {
    write('rules/code-style.md', `---\nproject-guide-inline: true\n---\n\n# Code Style\n\nBody.\n`);
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('frontmatter.description.missing');
  });

  it('flags empty description field', () => {
    write('rules/code-style.md', `---\ndescription: ""\n---\n\n# Code Style\n\nBody.\n`);
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('frontmatter.description.empty');
  });

  it('flags wrong type for project-guide-inline', () => {
    write('rules/code-style.md', `---\ndescription: "${VALID_DESC}"\nproject-guide-inline: "yes"\n---\n\n# Code Style\n\nBody.\n`);
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('frontmatter.invalid-type');
  });

  it('warns on unknown frontmatter fields', () => {
    write('rules/code-style.md', `---\ndescription: "${VALID_DESC}"\ndescritpion: typo\n---\n\n# Code Style\n\nBody.\n`);
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(warns(issues))).toContain('frontmatter.unknown-field');
  });

  it('warns on description length outside 10–200 range', () => {
    write('rules/code-style.md', `---\ndescription: "short"\n---\n\n# Code Style\n\nBody.\n`);
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(warns(issues))).toContain('frontmatter.description.length');
  });
});

describe('validateDocs — content', () => {
  it('flags empty body after frontmatter', () => {
    write('rules/code-style.md', `---\ndescription: "${VALID_DESC}"\n---\n`);
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('content.empty-body');
  });

  it('warns when first content line is not an H1', () => {
    write('rules/code-style.md', `---\ndescription: "${VALID_DESC}"\n---\n\nNot an H1 line.\n\n## 1. Foo\n\nBody.\n`);
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(warns(issues))).toContain('content.missing-h1');
  });

  it('warns when rules file has non-numbered ## headings', () => {
    write(
      'rules/code-style.md',
      `---\ndescription: "${VALID_DESC}"\n---\n\n# Code Style\n\n## Random Header\n\nBody.\n`,
    );
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(warns(issues))).toContain('content.rules-heading-pattern');
  });

  it('flags empty _scope.md body', () => {
    write('rules/frontend/_scope.md', `---\ndescription: "${VALID_DESC}"\n---\n\n   \n\n`);
    write('rules/frontend/styling.md', validRule());
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    const codesFound = codes(errors(issues));
    // Either content.scope-empty or content.empty-body fires — both indicate an empty scope file.
    expect(codesFound.some((c) => c === 'content.scope-empty' || c === 'content.empty-body')).toBe(true);
  });
});

describe('validateDocs — cross-references', () => {
  it('flags unresolved docs([...]) references', () => {
    write(
      'rules/code-style.md',
      `---\ndescription: "${VALID_DESC}"\n---\n\n# Code Style\n\n## 1. Foo\n\nSee \`docs(["rules/missing.md"])\`.\n`,
    );
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('xref.docs-call-unresolved');
  });

  it('accepts resolved docs([...]) references', () => {
    write(
      'rules/code-style.md',
      `---\ndescription: "${VALID_DESC}"\n---\n\n# Code Style\n\n## 1. Foo\n\nSee \`docs(["rules/git.md"])\`.\n`,
    );
    write('rules/git.md', validRule('Git'));
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).not.toContain('xref.docs-call-unresolved');
  });

  it('flags broken relative markdown links', () => {
    write(
      'rules/code-style.md',
      `---\ndescription: "${VALID_DESC}"\n---\n\n# Code Style\n\n## 1. Foo\n\nSee [missing](./missing.md).\n`,
    );
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('xref.relative-link-broken');
  });

  it('flags broken frontmatter related entries', () => {
    write(
      'rules/code-style.md',
      withFm(VALID_DESC, '# Code Style\n\n## 1. Foo\n\nBody.\n', {
        related: ['rules/missing.md'],
      }),
    );
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('xref.related-broken');
  });
});

describe('validateDocs — token budgets', () => {
  it('flags when project-guide-inline files exceed 2000 tokens', () => {
    const longBody = '# Long\n\n## 1. Long Rule\n\n' + 'word '.repeat(2500);
    write(
      'rules/code-style.md',
      `---\ndescription: "${VALID_DESC}"\nproject-guide-inline: true\n---\n\n${longBody}`,
    );
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).toContain('budget.inline-exceeded');
  });

  it('passes when inline files are under budget', () => {
    write(
      'rules/code-style.md',
      `---\ndescription: "${VALID_DESC}"\nproject-guide-inline: true\n---\n\n# Code Style\n\n## 1. Foo\n\nShort body.\n`,
    );
    write('how-to/deploy.md', validHowTo());
    write('overview/architecture.md', validOverview());

    const issues = validateDocs(tmpRoot);
    expect(codes(errors(issues))).not.toContain('budget.inline-exceeded');
  });
});

describe('validateDocs — root error', () => {
  it('returns root.not-a-directory if path does not exist', () => {
    const missing = path.join(tmpRoot, 'does-not-exist');
    const issues = validateDocs(missing);
    expect(codes(issues)).toContain('root.not-a-directory');
  });
});
