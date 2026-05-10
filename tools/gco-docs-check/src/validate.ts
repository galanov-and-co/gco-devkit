import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { FrontmatterSchema, KNOWN_FRONTMATTER_FIELDS } from './schema.js';
import type { FileInfo, Severity, ValidateOptions, ValidationIssue } from './types.js';

const CATEGORIES_BASE = ['rules', 'how-to', 'overview'] as const;
type Category = FileInfo['category'];

const FORBIDDEN_WRAPPER_DIRS = new Set(['core', 'product']);
const KEBAB_DIR_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const KEBAB_FILE_RE = /^[a-z0-9]+(-[a-z0-9]+)*\.md$/;
const SCOPE_FILENAME = '_scope.md';
const INLINE_TOKEN_BUDGET = 2000;
const PROJECT_GUIDE_TOKEN_BUDGET_WARN = 6000;

const KNOWN_FIELD_SET = new Set<string>(KNOWN_FRONTMATTER_FIELDS);

export function validateDocs(root: string, options: ValidateOptions = {}): ValidationIssue[] {
  const allowPlanning = options.allowPlanning ?? true;
  const issues: ValidationIssue[] = [];
  const files: FileInfo[] = [];
  const allowedCategories = new Set<Category>([...CATEGORIES_BASE]);
  if (allowPlanning) allowedCategories.add('planning');

  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    issues.push({
      path: root,
      severity: 'error',
      code: 'root.not-a-directory',
      message: `Corpus root does not exist or is not a directory: ${root}`,
    });
    return issues;
  }

  checkRootForbiddenDirs(root, issues);
  walkCategories(root, allowedCategories, files, issues);
  checkCategorySmoke(root, files, issues);
  checkCrossReferences(root, files, issues);
  checkBudgets(files, issues);

  return sortIssues(issues);
}

function checkRootForbiddenDirs(root: string, issues: ValidationIssue[]): void {
  const entries = fs.readdirSync(root, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && FORBIDDEN_WRAPPER_DIRS.has(entry.name)) {
      issues.push({
        path: entry.name,
        severity: 'error',
        code: 'structural.forbidden-core-product-dir',
        message: `Forbidden wrapper directory '${entry.name}/' at corpus root. The new layout has no core/ or product/ wrappers.`,
      });
    }
  }
}

function walkCategories(
  root: string,
  allowedCategories: Set<Category>,
  files: FileInfo[],
  issues: ValidationIssue[],
): void {
  for (const category of allowedCategories) {
    const categoryPath = path.join(root, category);
    if (!fs.existsSync(categoryPath)) continue;
    if (!fs.statSync(categoryPath).isDirectory()) {
      issues.push({
        path: relPath(root, categoryPath),
        severity: 'error',
        code: 'structural.invalid-top-level',
        message: `Expected '${category}' to be a directory.`,
      });
      continue;
    }
    walkCategoryDir(root, category, categoryPath, files, issues);
  }
}

function walkCategoryDir(
  root: string,
  category: Category,
  categoryPath: string,
  files: FileInfo[],
  issues: ValidationIssue[],
): void {
  const entries = fs.readdirSync(categoryPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const entryAbs = path.join(categoryPath, entry.name);
    if (entry.isDirectory()) {
      if (FORBIDDEN_WRAPPER_DIRS.has(entry.name)) {
        issues.push({
          path: relPath(root, entryAbs),
          severity: 'error',
          code: 'structural.forbidden-core-product-dir',
          message: `Forbidden wrapper directory '${entry.name}/' inside ${category}/. The new layout has no core/ or product/ wrappers.`,
        });
        continue;
      }
      if (!KEBAB_DIR_RE.test(entry.name)) {
        issues.push({
          path: relPath(root, entryAbs),
          severity: 'error',
          code: 'structural.scope-not-kebab',
          message: `Scope directory name '${entry.name}' is not kebab-case.`,
        });
      }
      walkScopeDir(root, category, entry.name, entryAbs, files, issues);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      maybeRecordFile(root, category, null, entryAbs, files, issues);
    }
  }

  if (category === 'planning') {
    walkPlanningTree(root, categoryPath, files, issues);
  }
}

function walkScopeDir(
  root: string,
  category: Category,
  scope: string,
  scopeAbs: string,
  files: FileInfo[],
  issues: ValidationIssue[],
): void {
  const entries = fs.readdirSync(scopeAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  let hasScopeMd = false;

  for (const entry of entries) {
    const entryAbs = path.join(scopeAbs, entry.name);
    if (entry.isDirectory()) {
      if (FORBIDDEN_WRAPPER_DIRS.has(entry.name)) {
        issues.push({
          path: relPath(root, entryAbs),
          severity: 'error',
          code: 'structural.forbidden-core-product-dir',
          message: `Forbidden wrapper directory '${entry.name}/' inside ${category}/${scope}/.`,
        });
      } else {
        issues.push({
          path: relPath(root, entryAbs),
          severity: 'error',
          code: 'structural.deep-nesting',
          message: `Nested directory under scope '${category}/${scope}/${entry.name}/' is not allowed; only one scope level under a category.`,
        });
      }
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      if (entry.name === SCOPE_FILENAME) {
        hasScopeMd = true;
      } else if (!KEBAB_FILE_RE.test(entry.name)) {
        issues.push({
          path: relPath(root, entryAbs),
          severity: 'error',
          code: 'structural.filename-not-kebab',
          message: `Filename '${entry.name}' is not kebab-case + .md.`,
        });
      }
      maybeRecordFile(root, category, scope, entryAbs, files, issues);
    }
  }

  if (!hasScopeMd) {
    issues.push({
      path: relPath(root, scopeAbs),
      severity: 'error',
      code: 'structural.missing-scope-md',
      message: `Scope directory '${category}/${scope}/' is missing _scope.md.`,
    });
  }
}

function walkPlanningTree(root: string, planningAbs: string, files: FileInfo[], issues: ValidationIssue[]): void {
  // Planning is freer-form: nested initiative dirs of any depth, .md files anywhere underneath.
  const stack: string[] = [planningAbs];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    for (const entry of entries) {
      const entryAbs = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(entryAbs);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        maybeRecordFile(root, 'planning', null, entryAbs, files, issues);
      }
    }
  }
}

function maybeRecordFile(
  root: string,
  category: Category,
  scope: string | null,
  abs: string,
  files: FileInfo[],
  issues: ValidationIssue[],
): void {
  const rel = relPath(root, abs);
  const filename = path.basename(abs);

  if (filename !== SCOPE_FILENAME && !KEBAB_FILE_RE.test(filename)) {
    issues.push({
      path: rel,
      severity: 'error',
      code: 'structural.filename-not-kebab',
      message: `Filename '${filename}' is not kebab-case + .md.`,
    });
  }

  const raw = fs.readFileSync(abs, 'utf8');
  let frontmatter: Record<string, unknown> | null = null;
  let body = '';
  let bodyLineOffset = 0;
  let inlineFlag = false;

  const hasFrontmatter = /^---\s*\n/.test(raw);
  if (!hasFrontmatter) {
    issues.push({
      path: rel,
      severity: 'error',
      code: 'frontmatter.missing',
      message: 'File is missing YAML frontmatter (no leading "---" delimiter).',
    });
    body = raw;
  } else {
    let parsed;
    try {
      parsed = matter(raw);
    } catch (err) {
      issues.push({
        path: rel,
        severity: 'error',
        code: 'frontmatter.parse-error',
        message: `YAML frontmatter failed to parse: ${(err as Error).message}`,
      });
      body = raw;
    }
    if (parsed) {
      frontmatter = (parsed.data ?? {}) as Record<string, unknown>;
      body = parsed.content ?? '';
      const matterMatch = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
      bodyLineOffset = matterMatch ? matterMatch[0].split('\n').length - 1 : 0;
      validateFrontmatter(rel, frontmatter, issues);
      const flagValue = frontmatter['project-guide-inline'];
      inlineFlag = flagValue === true;
    }
  }

  validateContent(rel, filename, category, body, bodyLineOffset, issues);

  files.push({
    absPath: abs,
    relPath: rel,
    category,
    scope,
    isScope: filename === SCOPE_FILENAME,
    raw,
    body,
    frontmatter,
    inlineFlag,
    bodyLineOffset,
  });
}

function validateFrontmatter(
  rel: string,
  fm: Record<string, unknown>,
  issues: ValidationIssue[],
): void {
  const result = FrontmatterSchema.safeParse(fm);
  if (!result.success) {
    for (const issue of result.error.issues) {
      const field = issue.path.join('.');
      if (field === 'description') {
        if (fm['description'] === undefined) {
          issues.push({
            path: rel,
            severity: 'error',
            code: 'frontmatter.description.missing',
            message: 'Frontmatter is missing required field: description.',
          });
        } else {
          issues.push({
            path: rel,
            severity: 'error',
            code: 'frontmatter.description.empty',
            message: 'Frontmatter description must be a non-empty string.',
          });
        }
      } else if (field === 'project-guide-inline') {
        issues.push({
          path: rel,
          severity: 'error',
          code: 'frontmatter.invalid-type',
          message: `Frontmatter field 'project-guide-inline' must be a boolean.`,
        });
      } else if (field === 'related') {
        issues.push({
          path: rel,
          severity: 'error',
          code: 'frontmatter.invalid-type',
          message: `Frontmatter field 'related' must be an array of strings.`,
        });
      } else {
        issues.push({
          path: rel,
          severity: 'error',
          code: 'frontmatter.invalid-type',
          message: `Frontmatter field '${field}' has an invalid type: ${issue.message}.`,
        });
      }
    }
  }

  const description = fm['description'];
  if (typeof description === 'string' && description.length > 0) {
    if (description.length < 10 || description.length > 200) {
      issues.push({
        path: rel,
        severity: 'warn',
        code: 'frontmatter.description.length',
        message: `Frontmatter description length (${description.length}) is outside the recommended 10–200 range.`,
      });
    }
  }

  for (const key of Object.keys(fm)) {
    if (!KNOWN_FIELD_SET.has(key)) {
      issues.push({
        path: rel,
        severity: 'warn',
        code: 'frontmatter.unknown-field',
        message: `Unknown frontmatter field '${key}'. Known fields: ${[...KNOWN_FIELD_SET].join(', ')}.`,
      });
    }
  }
}

function validateContent(
  rel: string,
  filename: string,
  category: Category,
  body: string,
  bodyLineOffset: number,
  issues: ValidationIssue[],
): void {
  const trimmed = body.trim();
  if (trimmed.length === 0) {
    issues.push({
      path: rel,
      severity: 'error',
      code: 'content.empty-body',
      message: 'File body is empty (no content after frontmatter).',
    });
    return;
  }

  const lines = body.split('\n');
  const firstNonBlankIdx = lines.findIndex((line) => line.trim().length > 0);

  if (filename === SCOPE_FILENAME) {
    const firstNonBlankLine = firstNonBlankIdx === -1 ? '' : (lines[firstNonBlankIdx] ?? '');
    if (firstNonBlankIdx === -1 || firstNonBlankLine.trim().length === 0) {
      issues.push({
        path: rel,
        severity: 'error',
        code: 'content.scope-empty',
        message: '_scope.md must have a non-empty first content line as the scope description.',
      });
    }
    return;
  }

  if (firstNonBlankIdx !== -1) {
    const firstLine = (lines[firstNonBlankIdx] ?? '').trim();
    if (!firstLine.startsWith('# ')) {
      issues.push({
        path: rel,
        line: bodyLineOffset + firstNonBlankIdx + 1,
        severity: 'warn',
        code: 'content.missing-h1',
        message: 'First non-blank content line should be an H1 (`# Title`).',
      });
    }
  }

  if (category === 'rules') {
    const sectionHeaders = lines
      .map((line, idx) => ({ line: line.trim(), idx }))
      .filter((entry) => entry.line.startsWith('## '));
    if (sectionHeaders.length > 0) {
      const numberedRe = /^##\s+\d+\.\s+\S/;
      const offending = sectionHeaders.find((entry) => !numberedRe.test(entry.line));
      if (offending) {
        issues.push({
          path: rel,
          line: bodyLineOffset + offending.idx + 1,
          severity: 'warn',
          code: 'content.rules-heading-pattern',
          message: `Rules files should use '## N. [Rule Name]' pattern; found: '${offending.line}'.`,
        });
      }
    }
  }
}

function checkCategorySmoke(root: string, files: FileInfo[], issues: ValidationIssue[]): void {
  for (const category of CATEGORIES_BASE) {
    const categoryPath = path.join(root, category);
    if (!fs.existsSync(categoryPath)) continue;
    const hasMd = files.some((f) => f.category === category);
    if (!hasMd) {
      issues.push({
        path: category,
        severity: 'warn',
        code: 'structural.empty-category',
        message: `Category '${category}/' contains no .md files.`,
      });
    }
  }
}

function checkCrossReferences(root: string, files: FileInfo[], issues: ValidationIssue[]): void {
  const fileSet = new Set(files.map((f) => f.relPath));

  for (const file of files) {
    const scannedBody = stripFencedCodeBlocks(file.body);
    checkDocsCallReferences(file, scannedBody, fileSet, issues);
    checkRelativeMarkdownLinks(root, file, scannedBody, issues);
    checkRelatedFrontmatter(file, fileSet, issues);
  }
}

function stripFencedCodeBlocks(text: string): string {
  const lines = text.split('\n');
  let inFence = false;
  let fenceMarker = '';
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (!inFence && fenceMatch) {
      inFence = true;
      fenceMarker = fenceMatch[1] ?? '';
      out.push(line);
      continue;
    }
    if (inFence && fenceMatch && fenceMatch[1] === fenceMarker) {
      inFence = false;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(' '.repeat(line.length));
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

function checkDocsCallReferences(
  file: FileInfo,
  scannedBody: string,
  fileSet: Set<string>,
  issues: ValidationIssue[],
): void {
  const docsCallRe = /docs\(\s*\[([\s\S]*?)\]\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = docsCallRe.exec(scannedBody)) !== null) {
    const arrBody = match[1] ?? '';
    const callOffset = match.index;
    const lineNum = countLines(scannedBody, callOffset);
    const items = splitDocsArgs(arrBody);
    for (const item of items) {
      const referenced = stripQuotes(item).trim();
      if (referenced.length === 0) continue;
      if (fileSet.has(referenced)) continue;
      // Allow references to category-root or scope-root paths (no .md extension)
      const isMdRef = referenced.endsWith('.md');
      if (!isMdRef) continue;
      issues.push({
        path: file.relPath,
        line: file.bodyLineOffset + lineNum,
        severity: 'warn',
        code: 'xref.docs-call-unresolved',
        message: `docs([...]) reference '${referenced}' does not resolve within this corpus (may resolve in the other corpus at runtime).`,
      });
    }
  }
}

function checkRelativeMarkdownLinks(
  root: string,
  file: FileInfo,
  scannedBody: string,
  issues: ValidationIssue[],
): void {
  const linkRe = /\[(?:[^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match: RegExpExecArray | null;
  const rootResolved = path.resolve(root);
  while ((match = linkRe.exec(scannedBody)) !== null) {
    const target = match[1] ?? '';
    if (target.length === 0) continue;
    if (/^https?:/i.test(target)) continue;
    if (/^mailto:/i.test(target)) continue;
    if (target.startsWith('#')) continue;
    if (target.startsWith('//')) continue;
    const lineNum = countLines(scannedBody, match.index);
    const targetPath = (target.split('#')[0] ?? '').split('?')[0] ?? '';
    if (targetPath.length === 0) continue;
    if (!targetPath.endsWith('.md')) continue;
    const fileDir = path.dirname(file.absPath);
    const resolved = path.resolve(fileDir, targetPath);
    const insideCorpus = resolved === rootResolved || resolved.startsWith(rootResolved + path.sep);
    if (!insideCorpus && fs.existsSync(resolved)) continue;
    if (!fs.existsSync(resolved)) {
      issues.push({
        path: file.relPath,
        line: file.bodyLineOffset + lineNum,
        severity: 'error',
        code: 'xref.relative-link-broken',
        message: `Relative markdown link '${target}' does not resolve.`,
      });
    }
  }
}

function checkRelatedFrontmatter(file: FileInfo, fileSet: Set<string>, issues: ValidationIssue[]): void {
  if (!file.frontmatter) return;
  const related = file.frontmatter['related'];
  if (!Array.isArray(related)) return;
  for (const entry of related) {
    if (typeof entry !== 'string') continue;
    if (!fileSet.has(entry)) {
      issues.push({
        path: file.relPath,
        severity: 'error',
        code: 'xref.related-broken',
        message: `Frontmatter related entry '${entry}' does not resolve within this corpus.`,
      });
    }
  }
}

function checkBudgets(files: FileInfo[], issues: ValidationIssue[]): void {
  const inlineFiles = files.filter((f) => f.inlineFlag);
  let inlineTotal = 0;
  for (const file of inlineFiles) {
    inlineTotal += estimateTokens(file.body);
  }
  if (inlineTotal > INLINE_TOKEN_BUDGET) {
    issues.push({
      path: '',
      severity: 'error',
      code: 'budget.inline-exceeded',
      message: `Sum of project-guide-inline files (${inlineTotal} tokens) exceeds ${INLINE_TOKEN_BUDGET}-token budget.`,
    });
  }
  // Project-guide rough estimate: inlined files + a generic catalog overhead.
  const catalogOverhead = files.length * 20;
  const projectGuideTotal = inlineTotal + catalogOverhead;
  if (projectGuideTotal > PROJECT_GUIDE_TOKEN_BUDGET_WARN) {
    issues.push({
      path: '',
      severity: 'warn',
      code: 'budget.project-guide-warn',
      message: `Estimated projectGuide() response (${projectGuideTotal} tokens) exceeds ${PROJECT_GUIDE_TOKEN_BUDGET_WARN}-token soft cap.`,
    });
  }
}

function estimateTokens(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.ceil(words * 1.3);
}

function splitDocsArgs(arrBody: string): string[] {
  return arrBody
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function stripQuotes(s: string): string {
  const trimmed = s.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function countLines(text: string, offset: number): number {
  let count = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') count++;
  }
  return count;
}

function relPath(root: string, abs: string): string {
  const rel = path.relative(root, abs);
  return rel.split(path.sep).join('/');
}

function sortIssues(issues: ValidationIssue[]): ValidationIssue[] {
  return [...issues].sort((a, b) => {
    if (a.path !== b.path) return a.path.localeCompare(b.path);
    if ((a.line ?? 0) !== (b.line ?? 0)) return (a.line ?? 0) - (b.line ?? 0);
    return a.code.localeCompare(b.code);
  });
}

export type { Severity, ValidationIssue, ValidateOptions };
