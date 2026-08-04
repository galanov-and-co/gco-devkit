import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageNames = [
  '@formatjs/intl-pluralrules',
  '@formatjs/intl-numberformat',
  '@formatjs/intl-datetimeformat',
  '@formatjs/intl-relativetimeformat',
  '@formatjs/intl-listformat',
] as const;

const toolRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(toolRoot, '../..');
const outputPath = path.join(toolRoot, 'dependencies/formatjs/locale-data.json');

async function buildMetadata(): Promise<string> {
  const entries = await Promise.all(
    packageNames.map(async (packageName) => {
      const packageRoot = path.join(
        workspaceRoot,
        'packages/i18n/node_modules',
        packageName,
      );
      const packageJson = JSON.parse(
        await readFile(path.join(packageRoot, 'package.json'), 'utf8'),
      ) as { version: string };
      const tags = (await readdir(path.join(packageRoot, 'locale-data')))
        .filter((file) => file.endsWith('.js'))
        .map((file) => file.slice(0, -3))
        .sort();
      return [packageName, { version: packageJson.version, tags }] as const;
    }),
  );
  const packages: Record<string, { version: string; tags: string[] }> = {};
  for (const [packageName, packageMetadata] of entries) {
    packages[packageName] = packageMetadata;
  }
  return `${JSON.stringify({ schemaVersion: 1, packages }, null, 2)}\n`;
}

const expected = await buildMetadata();
if (process.argv.includes('--check')) {
  const actual = await readFile(outputPath, 'utf8').catch(() => '');
  if (actual !== expected) {
    throw new Error(
      'FormatJS locale-data metadata is stale; run pnpm sync:formatjs-locale-data.',
    );
  }
} else {
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, expected, 'utf8');
}
