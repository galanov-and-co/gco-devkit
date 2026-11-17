import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const path = join(process.cwd(), 'tools/gh-repo-config/package.json');

function refuse(reason) {
  console.error(`check:guards: gh-repo-config manifest ${reason}`);
  process.exitCode = 1;
}

let manifest;
try {
  manifest = JSON.parse(await readFile(path, 'utf8'));
} catch (error) {
  refuse(`missing or unreadable: ${error.message}`);
}

if (manifest) {
  if (manifest.private !== true) refuse('must be private');
  if (manifest.scripts?.validate !== 'node validate.mjs')
    refuse('must have a validate script that runs the payload validator');
  if (manifest.scripts?.test !== "node validate.mjs && node --test '**/*.test.{js,mjs,cjs}'")
    refuse('test must run validate and the mutation tests');
  if (manifest.scripts?.['quality:local'] !== 'pnpm test') refuse('quality:local must run test');
  if (!process.exitCode)
    console.log(
      'check:guards: gh-repo-config manifest has validate, test, and quality:local scripts',
    );
}
