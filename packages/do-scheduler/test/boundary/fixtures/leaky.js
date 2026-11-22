// Reaches Node built-ins the ways a dependency does: an import, a `node:` import, and a `require` inside a function
// of a CommonJS module, which Wrangler's bundler hoists into an import at the top of the Worker.
import { readFile } from 'node:fs/promises';
import { join } from 'path';

import load from './lazy.cjs';

export { join, load, readFile };
