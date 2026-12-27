import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';

import { CLASS_TYPES, writeClassTypes } from './class-types.ts';

const TSC = join(import.meta.dirname, '../node_modules/typescript/bin/tsc');

it('makes a misspelt class a type error, and forgets a deleted file', { timeout: 60_000 }, () => {
  const project = mkdtempSync(join(tmpdir(), 'ui-checks-types-'));
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(project, file)), { recursive: true });
    writeFileSync(join(project, file), text);
  };
  write(
    'src/button/Button.module.css',
    '.root { color: red; @media (--phone) { & .icon-left { color: blue } } }\n:global(.outside) { color: red }\n:global { .outside { color: red; &:hover { color: blue } } }\n.root :global { .outside { content: "}" } }\n.last { color: red }',
  );
  write('src/old/Old.module.css', '.root { color: red }');
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        module: 'esnext',
        moduleResolution: 'bundler',
        types: [],
        rootDirs: ['.', CLASS_TYPES],
      },
      include: ['src', CLASS_TYPES],
    }),
  );
  const errors = (className: string) => {
    write(
      'src/button/button.ts',
      `import styles from './Button.module.css';\nexport const name: string = styles${className};`,
    );
    return spawnSync(process.execPath, [TSC, '-p', project], { encoding: 'utf8' }).stdout;
  };

  expect(writeClassTypes(project)).toBe(2);
  expect(errors(`['icon-left'] + styles.root + styles.last`)).toBe('');
  expect(errors('.rot')).toContain(`Property 'rot' does not exist`);
  expect(errors('.outside')).toContain(`Property 'outside' does not exist`);

  rmSync(join(project, 'src/old'), { recursive: true });
  expect(writeClassTypes(project)).toBe(1);
  expect(existsSync(join(project, CLASS_TYPES, 'src/old'))).toBe(false);
});

it('refuses a project without CSS modules, which would check nothing', () => {
  expect(() => writeClassTypes(mkdtempSync(join(tmpdir(), 'ui-checks-types-')))).toThrow(
    'no *.module.css in src',
  );
});
