/**
 * UNIT — every compose file in this repo declares its host ports through the
 * `${HOST_*_PORT:-<default>}` convention, checked with the SAME
 * `validatePortNaming` the stack runs.
 *
 * WHY THIS FILE EXISTS. `validatePortNaming` is the standing guard for half of
 * the fixed-name collision class — a bare `"8080:80"` binds one fixed host port, so two
 * checkouts or two runners on a host fight over it, and nothing can offset the
 * conflict because `findFreeOffset` only ever moves ports it can name. The
 * implementation was already here and already correct. What it lacked was a
 * GATE: its only caller was `main()`, at `stack:up`, against the CONSUMING
 * project's `compose.yaml`. So it protected whoever ran the stack, on the file
 * they ran it against, at the moment they ran it — and never once ran against
 * the compose files this repository itself ships, including
 * `templates/root/compose.yaml.eta`, the one that reaches every scaffolded
 * project. Before this file, `validatePortNaming` had no test of any kind.
 *
 * `validatePortNaming` is IMPORTED, never re-expressed. A second copy of
 * `BARE_PORT_PATTERN` living in a test would be the same duplication defect as
 * the shared-scaffolds fixture path once had — two declarations, kept in lockstep by hope — and it would let the gate
 * and the runtime disagree about what a violation is, which is worse than not
 * having the gate.
 *
 * Positive AND negative, per `devkit/how-to/update-acceptance-suite.md`: the
 * repo's own files must pass, an inlined bare mapping must throw, and the scan
 * must be shown to have actually looked at port declarations rather than at an
 * empty file list.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { discoverPorts, validatePortNaming } from '../src/index.js';

/** `tools/start-stack/tests/…` → the devkit repo root. */
const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '../../../..');

/**
 * Compose files, `.eta` templates included — a template that emits a bare
 * mapping ships the collision into every scaffolded project, which is strictly
 * worse than carrying one here.
 */
const COMPOSE_FILE = /^(?:docker-)?compose[\w.-]*\.ya?ml(?:\.eta)?$/;

const SKIPPED_DIRS = new Set(['.git', 'coverage', 'dist', 'node_modules']);

async function collectComposeFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    // Code-unit order, the same under every runtime locale; it only orders the failure list.
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) await walk(abs);
      } else if (entry.isFile() && COMPOSE_FILE.test(entry.name)) {
        found.push(abs);
      }
    }
  };
  await walk(root);
  return found;
}

/** A bare mapping — the shape `findFreeOffset` can never move out of the way. */
const BARE_PORT_COMPOSE = `
services:
  cache:
    image: redis:8
    ports:
      - "6379:6379"
`;

/** The same file written to the convention. */
const CONVENTION_COMPOSE = `
services:
  cache:
    image: redis:8
    ports:
      - "\${HOST_CACHE_PORT:-6379}:6379"
`;

describe('compose port naming — the repo holds to its own convention', () => {
  it('every compose file in the repo passes validatePortNaming', async () => {
    const files = await collectComposeFiles(REPO_ROOT);
    const failures: string[] = [];
    let filesWithPortBlocks = 0;

    for (const file of files) {
      const yamlText = await readFile(file, 'utf-8');
      if (/^\s*ports:/m.test(yamlText)) filesWithPortBlocks++;
      try {
        validatePortNaming(yamlText);
      } catch (err) {
        failures.push(`${path.relative(REPO_ROOT, file)}: ${(err as Error).message}`);
      }
    }

    // No-op proof. `validatePortNaming` returns quietly on an empty string, on a
    // file with no `ports:` block, and on a file list that is empty because the
    // walk started in the wrong directory — three different ways to report a
    // green gate that inspected nothing.
    //
    // It counts `ports:` BLOCKS rather than parsed `${HOST_*_PORT}` names on
    // purpose. Counting the parsed names looks stronger and is strictly worse:
    // a file mutated to a bare mapping parses to ZERO names, so the no-op proof
    // fires first and the run reports "the gate looked at nothing" instead of
    // naming the violation. Measured — that is exactly what the first version of
    // this test did under that mutation. The proof must be independent
    // of the property under test.
    expect(files.length, 'no compose file was found at all').toBeGreaterThan(0);
    expect(
      filesWithPortBlocks,
      'no compose file declares any port — the gate looked at nothing',
    ).toBeGreaterThan(0);

    expect(failures).toEqual([]);
  });

  it('negative — a bare host:container mapping is rejected, and named', () => {
    expect(() => {
      validatePortNaming(BARE_PORT_COMPOSE);
    }).toThrow(/6379:6379/);
    // …and the message says what to write instead, or the gate is a riddle.
    expect(() => {
      validatePortNaming(BARE_PORT_COMPOSE);
    }).toThrow(/HOST_<NAME>_PORT/);
  });

  it('negative — the SAME file passes once it uses the convention', () => {
    expect(() => {
      validatePortNaming(CONVENTION_COMPOSE);
    }).not.toThrow();
    // The differential is what attributes the rejection to the mapping rather
    // than to anything else about the fixture: one line differs between the two.
    expect(discoverPorts(CONVENTION_COMPOSE)).toEqual({ HOST_CACHE_PORT: 6379 });
    expect(discoverPorts(BARE_PORT_COMPOSE)).toEqual({});
  });

  it('a commented-out bare mapping is not a violation', () => {
    expect(() => {
      validatePortNaming('services:\n  api:\n    ports:\n      # - "8080:80"\n');
    }).not.toThrow();
  });
});
