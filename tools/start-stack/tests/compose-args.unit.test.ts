import { describe, expect, it } from 'vitest';

import { buildComposeArgs } from '../src/index.js';

// gco-e2e-ci.yml runs `pnpm stack:up -- -d --build` and relies on every flag reaching
// `docker compose up` as written: `--build` is what makes CI test the commit under test
// instead of an image an earlier job left on the runner.
//
// This file pins ONE of the three links on that path: `buildComposeArgs`. The other two
// are in `main()` and `execComposeUp`, which are not exported and have no test: `main()`
// drops pnpm's `--` separator and nothing else, and `execComposeUp` spreads the result
// after `docker compose up`.
describe('buildComposeArgs', () => {
  it('returns the flags of a detached invocation unchanged, --build included', () => {
    expect(buildComposeArgs(['-d', '--build'])).toEqual(['-d', '--build']);
    expect(buildComposeArgs(['--build', '--detach'])).toEqual(['--build', '--detach']);
    expect(buildComposeArgs(['-d'])).toEqual(['-d']);
  });

  it('adds --watch to an attached invocation and keeps its flags', () => {
    expect(buildComposeArgs([])).toEqual(['--watch']);
    expect(buildComposeArgs(['--build'])).toEqual(['--build', '--watch']);
  });
});
