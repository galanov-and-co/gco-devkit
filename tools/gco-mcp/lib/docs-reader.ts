import { readFileSync } from 'node:fs';

import type { ResolvedPath } from './docs-scanner.js';

/**
 * Read files and format each with a human-readable heading, source line, and fenced content.
 * Returns concatenated markdown output. Unreadable files produce a warning instead of crashing.
 */
export function readAndFormat(files: ResolvedPath[]): string {
  const sections: string[] = [];

  for (const file of files) {
    try {
      const content = readFileSync(file.absolutePath, 'utf-8');
      const label = extractPrimaryHeading(content) ?? labelFromPath(file.resolvedPath);
      sections.push(
        `### ${label}\n\n> Source: \`${file.resolvedPath}\`\n\n\`\`\`\`markdown\n${content}\n\`\`\`\``,
      );
    } catch {
      const label = labelFromPath(file.resolvedPath);
      sections.push(
        `### ${label}\n\n> Source: \`${file.resolvedPath}\`\n\nWARNING: Could not read file.`,
      );
    }
  }

  return sections.join('\n\n');
}

export interface LabeledFile extends ResolvedPath {
  /** Human-readable label used as heading instead of the file path */
  label: string;
}

/**
 * Like readAndFormat but uses a human-readable label as the heading instead of the file path.
 * The file path is shown as a smaller reference below the heading.
 */
export function readAndFormatLabeled(files: LabeledFile[]): string {
  const sections: string[] = [];

  for (const file of files) {
    try {
      const content = readFileSync(file.absolutePath, 'utf-8');
      sections.push(
        `### ${file.label}\n\n> Source: \`${file.resolvedPath}\`\n\n\`\`\`\`markdown\n${content}\n\`\`\`\``,
      );
    } catch {
      sections.push(
        `### ${file.label}\n\n> Source: \`${file.resolvedPath}\`\n\nWARNING: Could not read file.`,
      );
    }
  }

  return sections.join('\n\n');
}

/**
 * Extract content between HTML comment markers in a file.
 * Looks for `<!-- marker -->` pairs and returns the content between them.
 * Returns empty string if the file cannot be read.
 */
export function extractMarkers(absolutePath: string, marker: string): string {
  try {
    const content = readFileSync(absolutePath, 'utf-8');
    // marker is always a hardcoded internal constant; escapeRegex() sanitizes it before use
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
    const regex = new RegExp(
      `<!--\\s*${escapeRegex(marker)}\\s*-->([\\s\\S]*?)<!--\\s*${escapeRegex(marker)}\\s*-->`,
    );
    const match = regex.exec(content);
    return match?.[1]?.trim() ?? '';
  } catch {
    return '';
  }
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractPrimaryHeading(content: string): string | null {
  const match = /^#\s+(.+)$/m.exec(content);
  return match?.[1]?.trim() ?? null;
}

function labelFromPath(resolvedPath: string): string {
  const filename = resolvedPath.split('/').pop() ?? resolvedPath;
  const stem = filename.replace(/\.md$/, '');
  return stem
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}
