import { transform } from 'lightningcss';
import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const CLASS_TYPES = 'generated/class-types';

/** Writes a type file with the class names of every `*.module.css` in `src`, so that a misspelt class is a type error. */
export function writeClassTypes(project: string): number {
  // Written anew, so a deleted CSS file leaves no types behind.
  rmSync(join(project, CLASS_TYPES), { recursive: true, force: true });
  const files = globSync('src/**/*.module.css', { cwd: project });
  for (const file of files) {
    const code = readFileSync(join(project, file));
    const { exports } = transform({
      filename: file,
      code,
      cssModules: true,
      drafts: { customMedia: true },
    });
    const names = Object.keys(exports as object).sort();
    const types = join(project, CLASS_TYPES, `${file}.d.ts`);
    mkdirSync(dirname(types), { recursive: true });
    const lines = names.map((name) => `  readonly ${JSON.stringify(name)}: string;\n`).join('');
    writeFileSync(types, `declare const styles: {\n${lines}};\nexport default styles;\n`);
  }
  return files.length;
}
