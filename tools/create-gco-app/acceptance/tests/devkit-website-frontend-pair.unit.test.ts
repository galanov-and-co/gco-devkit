/**
 * UNIT — each `gco-website-*` reusable and the `build-website` action is its frontend twin renamed (RFC §6 rename
 * step 1), so a caller on the website reusables runs the same jobs as on the frontend ones.
 *
 * The comparison is on the parsed YAML, comments excluded: every key and string value of the frontend file, with
 * `frontend` renamed `website` in each case form (`frontend`, `Frontend`, `FRONTEND`) except in the mode file
 * `frontend-mode`, which keeps its name (plan-input 21), must equal the website file. A change to one file and not
 * the other fails here. The frontend files and this test go together in the rename's step 3.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process signal handlers and would turn this
 * fast PR gate into an acceptance run.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const PAIRS: readonly (readonly [string, string])[] = [
  ['.github/workflows/gco-frontend-ci.yml', '.github/workflows/gco-website-ci.yml'],
  ['.github/workflows/gco-frontend-deploy-staging.yml', '.github/workflows/gco-website-deploy-staging.yml'],
  ['.github/workflows/gco-frontend-deploy-production.yml', '.github/workflows/gco-website-deploy-production.yml'],
  ['.github/workflows/gco-frontend-psi.yml', '.github/workflows/gco-website-psi.yml'],
  ['.github/workflows/gco-frontend-vrt-baselines.yml', '.github/workflows/gco-website-vrt-baselines.yml'],
  ['.github/actions/build-frontend/action.yml', '.github/actions/build-website/action.yml'],
];

/** `frontend` renamed `website` in each case form, but not in `frontend-mode`. */
function renamed(text: string): string {
  return text.replace(/(frontend|Frontend|FRONTEND)(?!-mode)/g, (word) =>
    word === 'frontend' ? 'website' : word === 'Frontend' ? 'Website' : 'WEBSITE',
  );
}

/** Every key and string value of a parsed document, renamed. */
function renamedDocument(value: unknown): unknown {
  if (typeof value === 'string') return renamed(value);
  if (Array.isArray(value)) return value.map(renamedDocument);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [renamed(key), renamedDocument(entry)]));
  return value;
}

async function parsed(file: string): Promise<unknown> {
  return parseYaml(await readFile(path.join(DEVKIT_ROOT, file), 'utf-8')) as unknown;
}

describe('the website reusables are their frontend twins renamed', () => {
  it('pairs every frontend reusable and action with a website one', async () => {
    const workflows = await readdir(path.join(DEVKIT_ROOT, '.github/workflows'));
    const actions = await readdir(path.join(DEVKIT_ROOT, '.github/actions'));
    const named = (scope: string): string[] =>
      [
        ...workflows.filter((file) => file.startsWith(`gco-${scope}-`)).map((file) => `.github/workflows/${file}`),
        ...actions.filter((dir) => dir.endsWith(`-${scope}`)).map((dir) => `.github/actions/${dir}/action.yml`),
      ].sort();

    expect(named('frontend')).toEqual(PAIRS.map(([frontend]) => frontend).sort());
    expect(named('website')).toEqual(PAIRS.map(([, website]) => website).sort());
  });

  it.each(PAIRS)('%s renamed is %s', async (frontend, website) => {
    expect(await parsed(website)).toEqual(renamedDocument(await parsed(frontend)));
  });

  it('keeps the mode file name, and renames every other spelling', () => {
    expect(renamed('"$FRONTEND_PATH/src/config/frontend-mode.ts"')).toBe('"$WEBSITE_PATH/src/config/frontend-mode.ts"');
    expect(renamed('Build Frontend: build_frontend, frontend-dist-x')).toBe('Build Website: build_website, website-dist-x');
  });

  it('fails a website file that drifts from its twin', async () => {
    const [frontend, website] = PAIRS[0]!;
    const drifted = structuredClone(await parsed(website)) as { jobs: Record<string, { 'timeout-minutes'?: number }> };
    const job = Object.values(drifted.jobs).find((entry) => entry['timeout-minutes'] !== undefined)!;
    job['timeout-minutes'] = (job['timeout-minutes'] ?? 0) + 1;

    expect(drifted).not.toEqual(renamedDocument(await parsed(frontend)));
  });

  it('fails a website file left with a frontend name', async () => {
    const [frontend, website] = PAIRS[0]!;
    const text = (await readFile(path.join(DEVKIT_ROOT, website), 'utf-8')).replace(
      'build-website@v1',
      'build-frontend@v1',
    );

    expect(text).toContain('build-frontend@v1');
    expect(parseYaml(text)).not.toEqual(renamedDocument(await parsed(frontend)));
  });
});
