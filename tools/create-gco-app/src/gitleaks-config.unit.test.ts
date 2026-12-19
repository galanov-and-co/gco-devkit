import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';
import { describe, expect, it } from 'vitest';

/**
 * gco-devkit's root `.gitleaks.toml` and the template's copy carry the same custom
 * rules. The acceptance row `run-root-checks` proves the rules against gitleaks
 * through the template's copy only, so this test is what makes that proof hold for
 * gco-devkit's own history scan too.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const devkitConfig = path.join(packageRoot, '../../.gitleaks.toml');
const templateConfig = path.join(packageRoot, 'templates/root/.gitleaks.toml');

/** The custom rule ids both copies must define. */
const CUSTOM_RULES = ['fal-api-key', 'authorization-key-header'];

/** The text from the first `[[rules]]` line to the end of the file. */
function rulesSection(source: string): string {
  const start = source.search(/^\[\[rules\]\]$/m);
  if (start < 0) throw new Error('no [[rules]] line');
  return source.slice(start);
}

describe('custom gitleaks rules', () => {
  it('both copies define the custom rules on top of the upstream ruleset', async () => {
    for (const file of [devkitConfig, templateConfig]) {
      const config = parse(await readFile(file, 'utf8')) as {
        extend?: { useDefault?: boolean };
        rules?: { id: string }[];
      };
      expect(config.extend?.useDefault, file).toBe(true);
      expect(config.rules?.map((rule) => rule.id), file).toEqual(CUSTOM_RULES);
    }
  });

  it('keeps the rules section of the two copies byte-identical', async () => {
    const [devkit, template] = await Promise.all([
      readFile(devkitConfig, 'utf8'),
      readFile(templateConfig, 'utf8'),
    ]);

    expect(rulesSection(devkit)).toBe(rulesSection(template));
  });
});
