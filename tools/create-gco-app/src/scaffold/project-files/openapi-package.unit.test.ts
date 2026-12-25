/** UNIT — `packages/openapi/config.yaml`: which websites an `add` gives a new API to. */
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import type { Component } from '../../engine/template.js';
import { withComponentEntries } from './openapi-package.js';

const WEBSITE = { type: 'website', name: 'main', path: 'website/main' } as Component;
const GO = { type: 'go', name: 'core', path: 'server/core', area: 'core' } as Component;
const INTERNAL = { type: 'go', name: 'core', path: 'server/core', internal: true } as Component;
const WORKER = { type: 'worker', name: 'user', path: 'edge/workers/user', area: 'user' } as Component;

/** The website's `calls` after WORKER joins `existing`, whose config.yaml the project edited with `edit`. */
function callsAfterAdd(existing: Component[], edit: (config: string) => string): unknown {
  const config = edit(withComponentEntries('components: []\n', existing));
  const { components } = parse(withComponentEntries(config, [...existing, WORKER])) as {
    components: { name: string; calls?: string[] }[];
  };
  return components.find((c) => c.name === 'website-main')?.calls;
}

describe("a website's calls, when the project gains its first Worker", () => {
  const without = (config: string): string => config.replace(/\n +calls:.*(\n +- go-core)?/, '');

  it.each([
    ['gains it beside the Go service', [GO, WEBSITE], (c: string) => c, ['go-core', 'worker-user']],
    ['gains it as the first API of the project', [INTERNAL, WEBSITE], (c: string) => c, ['worker-user']],
    ['stays without calls the project removed', [GO, WEBSITE], without, undefined],
    ['stays empty', [GO, WEBSITE], (c: string) => `${without(c).trimEnd()}\n    calls: []\n`, []],
  ])('%s', (_title, existing, edit, calls) => {
    expect(callsAfterAdd(existing, edit)).toEqual(calls);
  });
});
