import { expect, it } from 'vitest';

import { checksConfig } from './config.ts';
import type { Checks } from './settings.ts';

const checks = (serve: string): Checks => ({
  screens: 'pages',
  languages: ['en'],
  build: 'no-such-folder',
  serve,
});

it('refuses a serve command that would serve the same build twice', () => {
  expect(() => checksConfig(checks('vite preview --port $PORT'))).toThrow('$BUILD');
  expect(() => checksConfig(checks('serve ${BUILD} $PORT'))).not.toThrow();
});
