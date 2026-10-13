// The version `package.json` holds, read from the file: what a test compares a sent version with. Test-only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')) as {
  version: string;
};

export const PACKAGE_VERSION = manifest.version;
