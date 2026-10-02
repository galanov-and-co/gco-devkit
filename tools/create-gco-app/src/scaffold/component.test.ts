/**
 * `rescaffoldComponentEtaFiles` — the guards on its explicitly-named re-render
 * list.
 *
 * The function's contract is that the caller names every template it wants
 * re-rendered, and that a path the function cannot honour is an error rather
 * than a silent omission — a re-render list that quietly drops entries is how it
 * rots into a no-op.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { rescaffoldComponentEtaFiles } from './component.js';
import type { Component, TemplateContext } from '../engine/template.js';

const FRONTEND: Component = { type: 'frontend', name: 'main', path: 'frontend/main' };

function contextFor(component: Component): TemplateContext {
  return {
    projectName: 'acceptance-app',
    org: 'galanov-and-co',
    orgRepo: 'galanov-and-co/acceptance-app',
    domain: 'example.com',
    componentName: component.name,
    componentPath: component.path,
    components: [FRONTEND],
  };
}

const tempDirs: string[] = [];

async function makeProjectRoot(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'cga-rescaffold-'));
  tempDirs.push(dir);
  return dir;
}

/** The error a rejected re-render threw, for assertions on its wording. */
async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  const outcome = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(outcome, 'the re-render resolved instead of throwing').toBeInstanceOf(Error);
  return outcome as Error;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('rescaffoldComponentEtaFiles — named re-render paths', () => {
  it('still refuses an unknown template path, with the unknown-path message', async () => {
    const projectRoot = await makeProjectRoot();

    const error = await rejectionOf(
      rescaffoldComponentEtaFiles(projectRoot, FRONTEND, contextFor(FRONTEND), [
        'not-a-template.ts.eta',
      ]),
    );

    expect(error.message).toMatch(/no such template/);
  });

  it('re-renders a named template, so the guard is not over-broad', async () => {
    const projectRoot = await makeProjectRoot();

    const rendered = await rescaffoldComponentEtaFiles(
      projectRoot,
      FRONTEND,
      contextFor(FRONTEND),
      ['public/robots.txt.eta'],
    );

    expect(rendered).toEqual([path.join(FRONTEND.path, 'public/robots.txt')]);
    expect(existsSync(path.join(projectRoot, FRONTEND.path, 'public', 'robots.txt'))).toBe(
      true,
    );
  });
});
