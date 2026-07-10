/**
 * Theme-token contract test. Tokens live in the Uniwind config
 * (`src/global.css`), the single source of truth (mobile/styling.md §2), so this
 * test reads that file rather than a TS token module. It proves the template
 * ships a working default theme and that light/dark color roles stay in lockstep
 * (styling.md §4) — every `--color-*` role defined for one scheme is defined for
 * the other.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const globalCss = readFileSync(path.resolve(__dirname, '../src/global.css'), 'utf-8');

/** Pull the `--color-*` role names declared inside a `@variant <scheme>` block. */
function colorRolesForScheme(scheme: 'light' | 'dark'): string[] {
  const block = new RegExp(`@variant ${scheme}\\s*\\{([\\s\\S]*?)\\}`).exec(globalCss);
  if (!block) return [];
  return [...block[1]!.matchAll(/--color-([\w-]+)\s*:/g)].map((m) => m[1]!).sort();
}

describe('theme token config (src/global.css)', () => {
  it('wires the Tailwind + Uniwind imports', () => {
    expect(globalCss).toContain("@import 'tailwindcss'");
    expect(globalCss).toContain("@import 'uniwind'");
  });

  it('defines the static token scales (type, spacing, radii)', () => {
    expect(globalCss).toContain('--text-title:');
    expect(globalCss).toContain('--text-body:');
    expect(globalCss).toContain('--spacing-md:');
    expect(globalCss).toContain('--radius-md:');
  });

  it('defines color roles for both light and dark', () => {
    expect(colorRolesForScheme('light').length).toBeGreaterThan(0);
    expect(colorRolesForScheme('dark').length).toBeGreaterThan(0);
  });

  it('keeps light and dark color roles in lockstep (same role names)', () => {
    expect(colorRolesForScheme('dark')).toEqual(colorRolesForScheme('light'));
  });
});
