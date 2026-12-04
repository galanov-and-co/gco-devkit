import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const fromSource = path.resolve(here, '../../templates');

/** The package's `templates/` directory, from `src/scaffold/` in the source tree or from the bundled `dist/`. */
export const TEMPLATES_DIR = existsSync(fromSource) ? fromSource : path.resolve(here, '../templates');
