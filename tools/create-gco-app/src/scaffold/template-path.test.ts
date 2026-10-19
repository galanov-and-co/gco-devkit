import { describe, expect, it } from 'vitest';

import { templateDestPath } from './template-path.js';

describe('templateDestPath', () => {
  it('drops the `.eta` marker extension', () => {
    expect(templateDestPath('lefthook.yml.eta')).toBe('lefthook.yml');
    expect(templateDestPath('src/env.ts.eta')).toBe('src/env.ts');
  });

  it('leaves any other name untouched', () => {
    expect(templateDestPath('compose.yaml')).toBe('compose.yaml');
    expect(templateDestPath('e2e/.prettierignore')).toBe('e2e/.prettierignore');
  });

  // npm never packs a file named `.gitignore` or `.npmrc`, so both ship dotless and get the dot back here.
  it.each([
    ['gitignore', '.gitignore'],
    ['e2e/gitignore', 'e2e/.gitignore'],
    ['gitignore.eta', '.gitignore'],
    ['npmrc', '.npmrc'],
    ['e2e/npmrc', 'e2e/.npmrc'],
    ['npmrc.eta', '.npmrc'],
  ])('restores the dot npm would strip: %s -> %s', (template, emitted) => {
    expect(templateDestPath(template)).toBe(emitted);
  });

  it('renames only the exact basename, never a name that merely contains it', () => {
    expect(templateDestPath('npmrc.example')).toBe('npmrc.example');
    expect(templateDestPath('my-gitignore')).toBe('my-gitignore');
  });
});
