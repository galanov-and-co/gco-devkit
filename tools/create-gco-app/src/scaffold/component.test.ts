/**
 * `rescaffoldComponentEtaFiles` — the guards on its explicitly-named re-render
 * list.
 *
 * The function's contract is that the caller names every template it wants
 * re-rendered, and that a path the function cannot honour is an error rather
 * than a silent omission — a re-render list that quietly drops entries is how it
 * rots into a no-op.
 *
 * A per-locale fan-out template (`messages/__locale__.json`) is such a path.
 * This function renders one file per path and has no locale loop, so honouring
 * it would write the template's own `__locale__` name into the project: a
 * catalog for a locale nobody declared, which `gco-doctor --rule i18n` then
 * reports as drift. Its sibling `rescaffoldComponentEta` walks the whole
 * template tree and so must SKIP fan-out templates; this one is handed its paths
 * by name, so a fan-out path there is a caller bug and gets the same treatment
 * as an unknown one.
 *
 * The two failure modes are asserted apart on their messages. A fan-out path for
 * a component type that has no catalog template yet must still be diagnosed as a
 * fan-out path — "no such template" would send the reader looking for a missing
 * file instead of at the list they just wrote.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FRONTEND_BASE_DEPENDENT_ETA, rescaffoldComponentEtaFiles } from './component.js';
import type { Component, TemplateContext } from '../engine/template.js';

const FRONTEND: Component = { type: 'frontend', name: 'main', path: 'frontend/main' };
const MOBILE: Component = { type: 'mobile', name: 'app', path: 'mobile/app' };

function contextFor(component: Component): TemplateContext {
  return {
    projectName: 'acceptance-app',
    org: 'galanov-and-co',
    orgRepo: 'galanov-and-co/acceptance-app',
    domain: 'example.com',
    i18n: { defaultLocale: 'en', locales: ['en', 'de'] },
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

describe('rescaffoldComponentEtaFiles — per-locale fan-out paths', () => {
  it('refuses a fan-out template instead of writing a literal __locale__ catalog', async () => {
    const projectRoot = await makeProjectRoot();

    // `templates/components/mobile/messages/__locale__.json` exists today, so
    // the existing unknown-path guard cannot be what rejects this.
    const error = await rejectionOf(
      rescaffoldComponentEtaFiles(projectRoot, MOBILE, contextFor(MOBILE), [
        'messages/__locale__.json',
      ]),
    );

    expect(error.message).toMatch(/fan-out/i);
    expect(error.message).toContain('messages/__locale__.json');
    expect(
      existsSync(path.join(projectRoot, MOBILE.path, 'messages', '__locale__.json')),
      'the fan-out template was rendered into the project as a literal catalog',
    ).toBe(false);
  });

  it('diagnoses a fan-out path as one even where no such template exists yet', async () => {
    const projectRoot = await makeProjectRoot();

    // The shape a frontend catalog takes when one is added. Whether the template
    // exists is not what makes this a caller bug, so the fan-out diagnosis must
    // not sit behind the existence check.
    const error = await rejectionOf(
      rescaffoldComponentEtaFiles(projectRoot, FRONTEND, contextFor(FRONTEND), [
        'messages/__locale__.json.eta',
      ]),
    );

    expect(error.message).toMatch(/fan-out/i);
    expect(error.message).not.toMatch(/no such template/);
  });

  it('still refuses an unknown template path, with the unknown-path message', async () => {
    const projectRoot = await makeProjectRoot();

    const error = await rejectionOf(
      rescaffoldComponentEtaFiles(projectRoot, FRONTEND, contextFor(FRONTEND), [
        'not-a-template.ts.eta',
      ]),
    );

    expect(error.message).toMatch(/no such template/);
    expect(error.message).not.toMatch(/fan-out/i);
  });

  it('re-renders a named non-fan-out template, so the guard is not over-broad', async () => {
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

/**
 * The guard above rejects a fan-out path at runtime. This asserts the one list
 * that is actually passed to it can never contain one — in the fast suite,
 * rather than 168 s away in `cli.e2e.test.ts`.
 *
 * `FRONTEND_BASE_DEPENDENT_ETA` is not hand-written: `frontend-base.test.ts`
 * derives it as every frontend `.eta` whose render differs between a sole- and
 * a two-frontend context, and that derivation has no fan-out exclusion. So if
 * Phase 8's `frontend/messages/__locale__.json.eta` turns out to render
 * differently across those two contexts, the derivation would demand an entry
 * that the guard then throws on — a contradiction between two green tests,
 * surfacing only at the CLI. This is the assertion that makes it a fast red.
 */
describe('FRONTEND_BASE_DEPENDENT_ETA', () => {
  it('names no per-locale fan-out template, so its consumer can never throw on it', () => {
    const fanout = FRONTEND_BASE_DEPENDENT_ETA.filter((relPath) =>
      path.basename(relPath).startsWith('__locale__.'),
    );

    expect(fanout).toEqual([]);
  });
});
