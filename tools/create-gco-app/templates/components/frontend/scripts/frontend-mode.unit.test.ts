/**
 * The mode detector, held against the only other writer of the file it reads.
 *
 * `parseFrontendMode` and `buildFrontendModeContent` are the two halves of one
 * contract — `pnpm mode:ssr` writes the line, a build-tooling script reads it
 * back — and they live in different files. Asserting the parser against a
 * literal would let the writer's wording change underneath it, which is the
 * failure that matters: a detector that silently answers `static` on an SSR
 * project runs the artifact sweeps against an empty `dist/` and reports a clean
 * result.
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseFrontendMode } from './frontend-mode.ts';
import { buildFrontendModeContent, buildServerTContent } from './switch-frontend-mode.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('the frontend mode detector', () => {
  it('reads back exactly what the mode switcher writes, in both directions', () => {
    expect(parseFrontendMode(buildFrontendModeContent('static'))).toBe('static');
    expect(parseFrontendMode(buildFrontendModeContent('ssr'))).toBe('ssr');
  });

  it('throws rather than defaulting when the re-export is unrecognizable', () => {
    // Defaulting to `static` here is the silent version of the bug above.
    expect(() => parseFrontendMode('export const modeConfig = {};\n')).toThrow(
      /frontend mode cannot be determined/,
    );
  });
});

describe('the mode re-exports a scaffold ships', () => {
  // Each re-export the switch writes must read as the switch would write it for the current mode: a
  // hand-written variant would be overwritten, differently, by the next `pnpm mode:*`.
  it('read as the switch writes them for the current mode', () => {
    const read = (file: string): string => readFileSync(path.join(ROOT, file), 'utf8');
    const mode = parseFrontendMode(read('src/config/frontend-mode.ts'));
    expect(read('src/config/frontend-mode.ts')).toBe(buildFrontendModeContent(mode));
    expect(read('src/i18n/server-t.ts')).toBe(buildServerTContent(mode));
  });

  it('point the server `t` at a variant that exists, in both modes', () => {
    for (const mode of ['static', 'ssr'] as const) {
      const target = /from '\.\/(server-t\/[\w-]+\.ts)'/.exec(buildServerTContent(mode))?.[1];
      expect(target, `${mode}: no re-export target`).toBeDefined();
      expect(existsSync(path.join(ROOT, 'src/i18n', target ?? '')), `${mode}: ${target}`).toBe(
        true,
      );
    }
  });
});
