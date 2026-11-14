/**
 * Faithfulness proof for `harness/glob.ts` — the gobwas-equivalent matcher the
 * §6.5 lefthook glob check depends on.
 *
 * RELOCATED from `acceptance/tests/structure-lefthook-globs.acceptance.test.ts`
 * (plan 20260727-acceptance-suite-runtime, step 4.10). These three rows read no
 * scaffold and spawn no process — they are pure in-memory pattern matching over
 * literal path strings — so gating them behind an acceptance run that no CI
 * workflow invokes bought nothing. Here the default `pnpm test` runs them on
 * every PR.
 *
 * IMPORT THE LEAF MODULE, NOT THE BARREL. `./glob.js`, never
 * `./index.js`: the barrel re-exports `capabilities` / `shared-scaffolds` /
 * `live-stack`, and pulling it into the default test graph would drag those into
 * a run that sets no `GCO_ACCEPTANCE_CAPS`. `workspace.unit.test.ts` sets the
 * same precedent.
 *
 * WHAT THESE PROVE. `structure-lefthook-globs` asserts every hook `glob:` matches ≥1
 * scaffold file. If the matcher were a plain single-level globber (minimatch /
 * picomatch semantics, where `*` stops at `/`), the css-glob assertion there
 * would report zero matches for a file that lefthook really does match — a
 * false failure — or, with the assertion inverted, a false pass. So the
 * no-separator gobwas semantics are asserted directly: `*` crosses `/`, braces
 * alternate, and a non-matching path stays non-matching.
 */

import { describe, expect, it } from 'vitest';
import { countGobwasMatches, gobwasMatch } from './glob.js';

describe('gobwas matcher faithfulness (matcher choice proof)', () => {
  it('`*` crosses `/` (no-separator gobwas semantics)', () => {
    // The exact lefthook css glob shape against a nested file.
    expect(
      gobwasMatch(
        'frontend/main/src/*.{css,astro,html,mdx}',
        'frontend/main/src/styles/global.css',
      ),
    ).toBe(true);
    // …and against a direct child.
    expect(
      gobwasMatch('frontend/main/src/*.{ts,tsx}', 'frontend/main/src/env.d.ts'),
    ).toBe(true);
  });

  it('does not match outside the glob prefix / extension set', () => {
    expect(
      gobwasMatch('frontend/main/src/*.{ts,tsx}', 'frontend/main/src/x.css'),
    ).toBe(false);
    expect(
      gobwasMatch('edge/workers/api/src/*.ts', 'edge/workers/edge/src/x.ts'),
    ).toBe(false);
  });

  it('counts only matching paths', () => {
    const files = [
      'server/api/cmd/main.go',
      'server/api/modules/health/facade.go',
      'server/api/Makefile',
    ];
    expect(countGobwasMatches('server/api/**/*.go', files)).toBe(2);
  });
});
