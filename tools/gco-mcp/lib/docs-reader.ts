import { readFileSync } from 'node:fs';

import type { ResolvedFile, Source } from './docs-scanner.js';

/**
 * Read files and format each with a heading, source-labeled provenance line, and fenced content.
 */
export function readAndFormat(files: ResolvedFile[]): string {
  const sections: string[] = [];

  for (const file of files) {
    try {
      const content = readFileSync(file.absolutePath, 'utf-8');
      const label = extractPrimaryHeading(content) ?? labelFromPath(file.resolvedPath);
      sections.push(formatSection(label, file.resolvedPath, file.source, content));
    } catch {
      const label = labelFromPath(file.resolvedPath);
      sections.push(formatErrorSection(label, file.resolvedPath, file.source));
    }
  }

  return sections.join('\n\n');
}

export interface LabeledFile extends ResolvedFile {
  label: string;
}

export function readAndFormatLabeled(files: LabeledFile[]): string {
  const sections: string[] = [];

  for (const file of files) {
    try {
      const content = readFileSync(file.absolutePath, 'utf-8');
      sections.push(formatSection(file.label, file.resolvedPath, file.source, content));
    } catch {
      sections.push(formatErrorSection(file.label, file.resolvedPath, file.source));
    }
  }

  return sections.join('\n\n');
}

function formatSection(label: string, resolvedPath: string, source: Source, content: string): string {
  return `### ${label}\n\n> Source: \`${resolvedPath}\` (source: ${source})\n\n\`\`\`\`markdown\n${content}\n\`\`\`\``;
}

function formatErrorSection(label: string, resolvedPath: string, source: Source): string {
  return `### ${label}\n\n> Source: \`${resolvedPath}\` (source: ${source})\n\nWARNING: Could not read file.`;
}

export function extractMarkers(absolutePath: string, marker: string): string {
  try {
    const content = readFileSync(absolutePath, 'utf-8');
    // marker is a hardcoded internal constant; escapeRegex sanitizes it before use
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
