import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Rule, RuleResult } from '../types.js';
import type { Component } from '../manifest.js';

/** Flag placeholder values in component config files (wrangler.toml, .env). */
async function checkConfigPlaceholders(
  componentDir: string,
  componentType: Component['type'],
  resource: string,
): Promise<RuleResult[]> {
  const results: RuleResult[] = [];

  if (componentType === 'worker') {
    const wranglerPath = path.join(componentDir, 'wrangler.toml');
    if (!existsSync(wranglerPath)) return results;

    const lines = (await readFile(wranglerPath, 'utf-8')).split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.includes('placeholder-replace-with-')) {
        results.push({
          resource,
          file: 'wrangler.toml',
          line: i + 1,
          message: 'D1 database ID is a placeholder',
          action:
            'Create the D1 database with `wrangler d1 create <name>` and replace the placeholder ID',
        });
      }
    }
  }

  if (componentType === 'frontend') {
    const envPath = path.join(componentDir, '.env');
    if (!existsSync(envPath)) return results;

    const lines = (await readFile(envPath, 'utf-8')).split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (line && !line.startsWith('#') && line.includes('=') && line.endsWith('=')) {
        const key = line.split('=')[0]!;
        results.push({
          resource,
          file: '.env',
          line: i + 1,
          message: `Environment variable ${key} has no value`,
          action: `Set ${key} in your .env file`,
        });
      }
    }
  }

  return results;
}

export const scaffoldRule: Rule = {
  name: 'scaffold',
  async run(projectRoot, manifest) {
    const results: RuleResult[] = [];
    for (const component of manifest.spec.components) {
      const componentDir = path.join(projectRoot, component.path);
      results.push(
        ...(await checkConfigPlaceholders(componentDir, component.type, component.path)),
      );
    }
    return results;
  },
};
