/**
 * Theme-token contract test. Tokens live in the Uniwind config
 * (`src/global.css`), the single source of truth (mobile/styling.md §2), so this
 * test reads that file rather than a TS token module. It proves the template
 * ships gluestack-ui's semantic token vocabulary as working defaults, that
 * light/dark color roles stay in lockstep (styling.md §4) — every role defined
 * for one scheme is defined for the other — and that each role is exposed as a
 * Tailwind color utility.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const globalCss = readFileSync(path.resolve(__dirname, '../src/global.css'), 'utf-8');

/**
 * gluestack-ui's 17 semantic color roles. The `@variant` blocks define them as
 * un-prefixed RGB channel triplets (`--primary: 23 23 23`); `@theme inline` maps
 * each to a `--color-*` utility (`rgb(var(--primary))`) so `bg-primary`,
 * `text-muted-foreground`, and alpha modifiers like `bg-primary/90` resolve.
 */
const GLUESTACK_ROLES = [
  'accent',
  'accent-foreground',
  'background',
  'border',
  'card',
  'destructive',
  'foreground',
  'input',
  'muted',
  'muted-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'ring',
  'secondary',
  'secondary-foreground',
].sort();

/** Pull the un-prefixed role names declared inside a `@variant <scheme>` block. */
function colorRolesForScheme(scheme: 'light' | 'dark'): string[] {
  const block = new RegExp(`@variant ${scheme}\\s*\\{([\\s\\S]*?)\\}`).exec(globalCss);
  if (!block) return [];
  return [...block[1]!.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]!).sort();
}

/** Pull the `--color-*` utility names mapped in the `@theme inline` block. */
function mappedColorUtilities(): string[] {
  const block = /@theme inline\s*\{([\s\S]*?)\}/.exec(globalCss);
  if (!block) return [];
  return [...block[1]!.matchAll(/--color-([\w-]+)\s*:/g)].map((m) => m[1]!).sort();
}

/** The declarations of an `@utility <name>` block, whitespace collapsed. */
function utilityBlock(name: string): string | undefined {
  const block = new RegExp(`@utility ${name}\\s*\\{([^}]*)\\}`).exec(globalCss);
  return block?.[1]?.replace(/\s+/g, ' ').trim();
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

  it("ships gluestack-ui's 17 semantic color roles in both schemes", () => {
    expect(colorRolesForScheme('light')).toEqual(GLUESTACK_ROLES);
    expect(colorRolesForScheme('dark')).toEqual(GLUESTACK_ROLES);
  });

  it('keeps light and dark color roles in lockstep (same role names)', () => {
    expect(colorRolesForScheme('dark')).toEqual(colorRolesForScheme('light'));
  });

  it('maps every role to a Tailwind color utility via @theme inline', () => {
    expect(mappedColorUtilities()).toEqual(GLUESTACK_ROLES);
  });

  it('gives React Native a text-start and a text-end: left and right, which it mirrors', () => {
    // React Native's `textAlign` has no `start` or `end`; Tailwind's own utilities
    // compile to them, and React Native drops the value.
    expect(utilityBlock('text-start')).toBe('text-align: left;');
    expect(utilityBlock('text-end')).toBe('text-align: right;');
  });
});
