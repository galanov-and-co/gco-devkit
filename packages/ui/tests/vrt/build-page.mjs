#!/usr/bin/env node
/** Builds the VRT page's stylesheet into `tests/vrt/.build/ui.css`, on the host, before the container runs. */
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { buildCss } from '../build-css.mjs';

mkdirSync(fileURLToPath(new URL('.build', import.meta.url)), { recursive: true });
buildCss('tests/vrt/global.css', fileURLToPath(new URL('.build/ui.css', import.meta.url)));
