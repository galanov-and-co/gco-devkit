import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { Component } from '../manifest.js';
import type { Rule, RuleResult } from '../types.js';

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
            'Create the D1 database with `wrangler d1 create <name> --location enam` and replace the placeholder ID',
        });
      }
    }
  }

  if (componentType === 'website') {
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

  if (componentType === 'mobile') {
    const configPath = path.join(componentDir, 'app.config.ts');
    if (!existsSync(configPath)) return results;

    // The template marks every value that must be configured before release
    // with a `REPLACE_WITH_*` token (EAS project ID in extra.eas.projectId and
    // updates.url; the Sentry org/project). The bundle identifier is a fixed,
    // derived value (co.galanov.<project>.<component>) — NOT a placeholder.
    const lines = (await readFile(configPath, 'utf-8')).split('\n');
    for (let i = 0; i < lines.length; i++) {
      for (const match of lines[i]!.matchAll(/REPLACE_WITH_[A-Z_]+/g)) {
        const marker = match[0];
        const action = marker.includes('EAS_PROJECT_ID')
          ? 'Run `eas init` (and `eas update:configure`) to set the EAS project ID'
          : 'Set the Sentry organization/project on first Sentry setup';
        results.push({
          resource,
          file: 'app.config.ts',
          line: i + 1,
          message: `app.config.ts has an unconfigured placeholder (${marker})`,
          action,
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
