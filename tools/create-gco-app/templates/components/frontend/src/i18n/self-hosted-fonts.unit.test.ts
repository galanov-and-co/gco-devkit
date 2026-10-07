import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { FONT_STACKS } from './fonts.ts';
import { SELF_HOSTED_FONT_CSS } from './self-hosted-fonts.ts';

const SOURCES: Readonly<Record<string, string>> = {
  Mtei: '@fontsource/noto-sans-meetei-mayek/meetei-mayek-400.css',
  Nkoo: '@fontsource/noto-sans-nko/nko-400.css',
  Olck: '@fontsource/noto-sans-ol-chiki/ol-chiki-400.css',
  Tfng: '@fontsource/noto-sans-tifinagh/tifinagh-400.css',
};

describe('self-hosted fonts', () => {
  it('links a stylesheet for every script whose stack is one Noto family, and only those', () => {
    const notoOnly = Object.entries(FONT_STACKS)
      .filter(([, families]) => families.length === 1 && families[0]?.startsWith('Noto '))
      .map(([script]) => script);
    expect(Object.keys(SELF_HOSTED_FONT_CSS).sort()).toEqual(notoOnly.sort());
  });

  it("declares the family each script's stack names", () => {
    const require = createRequire(import.meta.url);
    const module = readFileSync(path.join(import.meta.dirname, 'self-hosted-fonts.ts'), 'utf8');
    for (const [script, source] of Object.entries(SOURCES)) {
      const css = readFileSync(require.resolve(source), 'utf8');
      expect(css, script).toContain(`font-family: '${FONT_STACKS[script]?.[0] ?? ''}'`);
      expect(module, script).toContain(`'${source}?url'`);
    }
  });
});
