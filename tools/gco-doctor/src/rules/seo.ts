import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Rule, RuleResult } from '../types.js';

/** Recursively grep files matching `globPattern` for a literal substring. */
async function grepInDir(
  dir: string,
  pattern: string,
  globPattern: RegExp,
): Promise<{ file: string; line: number }[]> {
  const hits: { file: string; line: number }[] = [];

  async function walk(current: string, relBase: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
      const absPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath, relPath);
      } else if (globPattern.test(entry.name)) {
        const content = await readFile(absPath, 'utf-8').catch(() => '');
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (lines[i]!.includes(pattern)) {
            hits.push({ file: relPath, line: i + 1 });
          }
        }
      }
    }
  }

  await walk(dir, '');
  return hits;
}

/** Flag placeholder SEO markers (meta description, theme color). */
async function checkSeoReadiness(componentDir: string, resource: string): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  const srcDir = path.join(componentDir, 'src');
  const publicDir = path.join(componentDir, 'public');

  if (existsSync(srcDir)) {
    const descHits = await grepInDir(
      srcDir,
      '__PLACEHOLDER_SITE_DESCRIPTION__',
      /\.(astro|tsx|ts|html)$/,
    );
    for (const hit of descHits) {
      results.push({
        resource,
        file: `src/${hit.file}`,
        line: hit.line,
        message: 'Meta description is placeholder',
        action: 'Replace __PLACEHOLDER_SITE_DESCRIPTION__ with your site description',
      });
    }
  }

  const webmanifestPath = path.join(publicDir, 'site.webmanifest');
  if (existsSync(webmanifestPath)) {
    const content = await readFile(webmanifestPath, 'utf-8');
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.includes('__PLACEHOLDER_THEME_COLOR__')) {
        results.push({
          resource,
          file: 'public/site.webmanifest',
          line: i + 1,
          message: 'Theme color is placeholder',
          action: 'Replace __PLACEHOLDER_THEME_COLOR__ with your brand color (e.g. #4f46e5)',
        });
        break;
      }
    }
  }

  return results;
}

export const seoRule: Rule = {
  name: 'seo',
  async run(projectRoot, manifest) {
    const results: RuleResult[] = [];
    for (const component of manifest.spec.components) {
      if (component.type !== 'frontend') continue;
      const componentDir = path.join(projectRoot, component.path);
      results.push(...(await checkSeoReadiness(componentDir, component.path)));
    }
    return results;
  },
};
