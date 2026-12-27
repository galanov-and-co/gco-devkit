import { transform } from 'lightningcss';
import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const CLASS_TYPES = 'generated/class-types';

/** Writes a type file with the class names of every `*.module.css` in `src`, so that a misspelt class is a type error. */
export function writeClassTypes(project: string): number {
  // Written anew, so a deleted CSS file leaves no types behind.
  rmSync(join(project, CLASS_TYPES), { recursive: true, force: true });
  const files = globSync('src/**/*.module.css', { cwd: project });
  if (!files.length) throw new Error('There is no *.module.css in src');
  for (const file of files) {
    const { exports } = transform({
      filename: file,
      code: Buffer.from(emptyGlobalBlocks(readFileSync(join(project, file), 'utf8'))),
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

/** Class names in a `:global { … }` block belong to nobody's module, and Lightning CSS refuses the block. Braces in texts and comments don't count. */
function emptyGlobalBlocks(css: string): string {
  let result = '';
  let depth = 0;
  for (const [token] of css.matchAll(
    /\/\*[^]*?\*\/|"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|:global\s*\{|[^]/g,
  )) {
    if (depth) depth += token.endsWith('{') ? 1 : token === '}' ? -1 : 0;
    else if (token.startsWith(':global')) [result, depth] = [`${result}:global(*) {}`, 1];
    else result += token;
  }
  return result;
}
