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

import { describe, expect, it } from 'vitest';

import { parseFrontendMode } from './frontend-mode.ts';
import { buildFrontendModeContent } from './switch-frontend-mode.ts';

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
