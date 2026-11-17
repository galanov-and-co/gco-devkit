/**
 * The `i18n` rule's place in the runner. What it reports on each shape of the `i18n` block is in
 * `i18n-cli-delegation.unit.test.ts`.
 */

import { describe, expect, it } from 'vitest';

import type { ProjectManifest } from '../src/manifest.js';
import { i18nRule } from '../src/rules/i18n.js';
import { rules } from '../src/runner.js';

describe('i18n rule — wiring', () => {
  it('is registered in the runner exactly once', () => {
    expect(rules.filter((r) => r.name === 'i18n')).toHaveLength(1);
  });

  // Severity drives the exit code: `formatResults` treats an undefined severity
  // as 'error', and only errors make the CLI exit non-zero. A refusal reported as
  // a warning would print and let the push through.
  it('reports a block without maxTier at error severity so the CLI exits non-zero', async () => {
    const manifest: ProjectManifest = {
      name: 'demo',
      spec: { org: 'galanov-and-co', domain: 'demo.dev', i18n: undefined, components: [], databases: [] },
    };

    const results = await i18nRule.run('/nonexistent', manifest);
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => (r.severity ?? 'error') === 'error')).toBe(true);
  });
});
