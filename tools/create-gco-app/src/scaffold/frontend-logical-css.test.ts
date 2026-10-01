/**
 * The frontend template's physical inline-axis patterns (`.stylelintrc.json`,
 * `declaration-property-value-disallowed-list`, portfolio/rules/i18n.md §5).
 *
 * stylelint turns a `/…/` string into a RegExp and tests the declaration's
 * value against it, so the patterns are read from the template and run the same
 * way here. A value is one or more space-separated parts, and a function call's
 * parentheses may hold spaces: `calc(var(--a) + 1px)` is one part, not three.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const STYLELINT_CONFIG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../templates/components/frontend/.stylelintrc.json',
);

interface StylelintConfig {
  readonly rules: Record<string, unknown>;
}

const config = JSON.parse(readFileSync(STYLELINT_CONFIG, 'utf8')) as StylelintConfig;
const [disallowed] = config.rules['declaration-property-value-disallowed-list'] as [Record<string, string[]>];

/** stylelint's reading of a `/pattern/` string. */
function toRegExp(source: string): RegExp {
  const match = /^\/(.*)\/([a-z]*)$/s.exec(source);
  if (match === null) throw new Error(`not a /regex/ string: ${source}`);
  return new RegExp(match[1]!, match[2]);
}

function patternsFor(property: string): RegExp[] {
  const entry = Object.entries(disallowed).find(([key]) => toRegExp(key).test(property));
  if (entry === undefined) throw new Error(`no disallowed-list entry for ${property}`);
  return entry[1].map(toRegExp);
}

const refuses = (property: string, value: string): boolean =>
  patternsFor(property).some((pattern) => pattern.test(value));

describe('four-value margin, padding and inset', () => {
  it('refuses a shorthand whose right and left differ', () => {
    expect(refuses('margin', '0 1px 0 2px')).toBe(true);
    expect(refuses('padding', '1px 2px 3px 4px')).toBe(true);
    expect(refuses('inset', '0 auto 0 0')).toBe(true);
  });

  it('reads a function call with spaces as one part', () => {
    expect(refuses('margin', '0 calc(var(--a) + 1px) 0 var(--b)')).toBe(true);
    expect(refuses('margin', '0 var(--b) 0 calc(var(--a) + 1px)')).toBe(true);
    expect(refuses('padding', 'calc(1px + 2px) min(1px, 2px) 0 max(var(--x, 1px), 3px)')).toBe(true);
  });

  it('passes a shorthand whose right and left are the same', () => {
    expect(refuses('margin', '0 1px 0 1px')).toBe(false);
    expect(refuses('margin', '0 calc(var(--a) + 1px) 0 calc(var(--a) + 1px)')).toBe(false);
    expect(refuses('padding', '1px var(--x) 2px var(--x)')).toBe(false);
  });

  it('passes a shorthand of one, two or three parts, which mirrors', () => {
    expect(refuses('margin', '0')).toBe(false);
    expect(refuses('margin', '0 calc(var(--a) + 1px)')).toBe(false);
    expect(refuses('padding', '1px calc(2px + 3px) 4px')).toBe(false);
  });
});

describe('left and right in background-position and transform-origin', () => {
  it('refuses the keyword', () => {
    expect(refuses('background-position', 'left top')).toBe(true);
    expect(refuses('background-position', 'right 10px center')).toBe(true);
    expect(refuses('transform-origin', 'top left')).toBe(true);
  });

  it('passes a custom property whose name holds the word', () => {
    expect(refuses('background-position', 'var(--left-gap) center')).toBe(false);
    expect(refuses('transform-origin', 'var(--origin-right)')).toBe(false);
    expect(refuses('background-position', 'calc(100% - var(--gap-left)) top')).toBe(false);
  });

  it('passes a position without the keyword', () => {
    expect(refuses('background-position', 'center top')).toBe(false);
    expect(refuses('transform-origin', '50% 50%')).toBe(false);
  });
});
