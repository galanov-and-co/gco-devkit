/**
 * UNIT — `gco-publish-npm.yml` installs with `GH__CI__PACKAGES_R_TOKEN` when its caller
 * delivers it, publishes with the built-in token, and installs exactly as before when
 * nothing is delivered.
 *
 * WHY THIS FILE EXISTS. gco-iam's release run 38105828783 cut `packages-iam-v3.1.0` and
 * its publish job 114371112256 died at "Install dependencies" with `ERR_PNPM_FETCH_401`
 * on `@galanov-and-co/config-eslint`. The step's environment shows
 * `NODE_AUTH_TOKEN: XXXXX-XXXXX-XXXXX-XXXXX`, setup-node's placeholder: the reusable
 * declared no read secret, so no caller could deliver one. devkit's own callers never
 * noticed, because devkit's `@galanov-and-co/*` dependencies resolve as workspace links.
 *
 * WHAT IS PINNED, and how.
 *   - The interface and the workflow-level mapping, through the same predicates the
 *     installing reusables are held to (`harness/ci-secrets.ts`).
 *   - The install step's `run:` body is pulled out of the workflow and EXECUTED under
 *     `bash -e` with a stub `pnpm` that records the `NODE_AUTH_TOKEN` it was started
 *     with. Nothing here restates the script.
 *   - The publish credential: the publish step names the built-in token, no step writes
 *     an `_authToken` line of its own (which would outrank the `${NODE_AUTH_TOKEN}` line
 *     setup-node writes, and publish with a `read:packages` PAT), and no step but the
 *     install names the read token, so it is the registry credential in the install
 *     step only. The workflow-level mapping still places `GH_PACKAGES_TOKEN` in every
 *     step's environment; nothing here claims otherwise.
 *   - The calibration block mutates in-memory copies of the real file and shows each row
 *     goes red on the mutation it exists to catch.
 *
 * WHY `.unit.test.ts`. Every assertion reads `DEVKIT_ROOT` or runs bash in a tmpdir;
 * nothing generates or installs a scaffold (`devkit/how-to/update-acceptance-suite.md`).
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { declaresPackagesSecret, mapsPackagesEnv } from '../harness/ci-secrets.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const PUBLISH_NPM = '.github/workflows/gco-publish-npm.yml';
const INSTALL_STEP = 'Install dependencies';
const PUBLISH_STEP = 'Publish package';
/** What actions/setup-node exports as NODE_AUTH_TOKEN when the job sets none. */
const SETUP_NODE_PLACEHOLDER = 'XXXXX-XXXXX-XXXXX-XXXXX';

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, unknown>;
}

interface Workflow {
  on?: { workflow_call?: { secrets?: Record<string, { required?: unknown }> } };
  env?: Record<string, unknown>;
  jobs: Record<string, { steps?: Step[] }>;
}

function parse(text: string): Workflow {
  const doc = parseYaml(text) as Workflow | null;
  if (doc === null || typeof doc !== 'object' || typeof doc.jobs !== 'object') {
    throw new Error(`${PUBLISH_NPM} does not parse to a workflow with jobs`);
  }
  return doc;
}

function steps(doc: Workflow): Step[] {
  const all = doc.jobs['publish']?.steps;
  if (all === undefined || all.length === 0) throw new Error(`${PUBLISH_NPM} job \`publish\` has no steps`);
  return all;
}

function stepNamed(doc: Workflow, name: string): Step {
  const found = steps(doc).filter((s) => s.name === name);
  if (found.length !== 1) throw new Error(`${PUBLISH_NPM} has ${found.length} steps named \`${name}\`, expected 1`);
  return found[0]!;
}

function installScript(doc: Workflow): string {
  const run = stepNamed(doc, INSTALL_STEP).run;
  if (typeof run !== 'string' || run.trim() === '') throw new Error(`\`${INSTALL_STEP}\` carries no \`run:\` body`);
  return run;
}

// ─── The rows, as predicates over a parsed workflow (calibrated below) ──────

function declaresOptionalReadSecret(text: string): boolean {
  const spec = parse(text).on?.workflow_call?.secrets?.['GH__CI__PACKAGES_R_TOKEN'];
  return declaresPackagesSecret(text) && spec?.required === false;
}

function publishUsesBuiltinToken(doc: Workflow): boolean {
  const token = stepNamed(doc, PUBLISH_STEP).env?.['NODE_AUTH_TOKEN'];
  return typeof token === 'string' && /^\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}$/.test(token);
}

/** No step writes an `_authToken` line or runs the composite that appends one. */
function writesNoCredentialLine(doc: Workflow): boolean {
  return steps(doc).every(
    (s) => !(s.run ?? '').includes('_authToken') && !(s.uses ?? '').includes('setup-node-pnpm'),
  );
}

/** The read token is referenced by the install step and by no other step. */
function readTokenOnlyInInstall(doc: Workflow): boolean {
  return steps(doc).every((s) => {
    const text = JSON.stringify(s);
    return s.name === INSTALL_STEP || !text.includes('GH_PACKAGES_TOKEN');
  });
}

// ─── Executing the install step ──────────────────────────────────────────────

let scratch: string;

beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'publish-npm-read-token-'));
  // A stub pnpm that records the credential it was started with and its arguments.
  const stub = path.join(scratch, 'pnpm');
  writeFileSync(stub, '#!/usr/bin/env bash\nprintf "token=%s args=%s\\n" "${NODE_AUTH_TOKEN-<unset>}" "$*"\n');
  chmodSync(stub, 0o755);
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Run the install body as the runner does: `bash -e`, setup-node's env, the job env. */
function runInstall(script: string, readToken: string | undefined): string {
  const env: NodeJS.ProcessEnv = {
    PATH: `${scratch}:${process.env['PATH'] ?? ''}`,
    NODE_AUTH_TOKEN: SETUP_NODE_PLACEHOLDER,
  };
  if (readToken !== undefined) env['GH_PACKAGES_TOKEN'] = readToken;
  return execFileSync('bash', ['-e', '-c', script], { env, encoding: 'utf-8' });
}

function pnpmLine(output: string): string {
  const lines = output.split('\n').filter((l) => l.startsWith('token='));
  if (lines.length !== 1) throw new Error(`expected one pnpm invocation, saw ${lines.length}:\n${output}`);
  return lines[0]!;
}

// ─── Rows ────────────────────────────────────────────────────────────────────

const text = readFileSync(path.join(DEVKIT_ROOT, PUBLISH_NPM), 'utf-8');
const doc = parse(text);

describe('interface — the read secret is declared optional and mapped once at workflow level', () => {
  it('declares GH__CI__PACKAGES_R_TOKEN under on.workflow_call.secrets with required: false', () => {
    expect(declaresOptionalReadSecret(text)).toBe(true);
  });

  it('maps it at workflow-level env as GH_PACKAGES_TOKEN', () => {
    expect(mapsPackagesEnv(text)).toBe(true);
  });
});

describe('install — the step’s own body, executed', () => {
  it('a delivered token is the credential pnpm installs with', () => {
    const out = runInstall(installScript(doc), 'read-token-value');
    expect(pnpmLine(out)).toBe('token=read-token-value args=install --frozen-lockfile');
    expect(out).toContain('with GH__CI__PACKAGES_R_TOKEN');
  });

  it('an EMPTY token (an undelivered secret) leaves setup-node’s NODE_AUTH_TOKEN untouched', () => {
    const out = runInstall(installScript(doc), '');
    expect(pnpmLine(out)).toBe(`token=${SETUP_NODE_PLACEHOLDER} args=install --frozen-lockfile`);
    expect(out).toContain('No GH__CI__PACKAGES_R_TOKEN delivered');
  });

  it('an UNSET token behaves as an empty one', () => {
    expect(pnpmLine(runInstall(installScript(doc), undefined))).toBe(
      `token=${SETUP_NODE_PLACEHOLDER} args=install --frozen-lockfile`,
    );
  });
});

describe('publish — the read and write credentials are never conflated', () => {
  it('the publish step authenticates with the built-in token', () => {
    expect(publishUsesBuiltinToken(doc)).toBe(true);
  });

  it('no step appends a credential line that would outrank setup-node’s ${NODE_AUTH_TOKEN} line', () => {
    expect(writesNoCredentialLine(doc)).toBe(true);
  });

  it('only the install step names the read token, so only the install presents it to the registry', () => {
    expect(readTokenOnlyInInstall(doc)).toBe(true);
  });
});

describe('calibration — each row above goes red on the mutation it exists to catch', () => {
  function mutate(from: string, to: string): string {
    if (!text.includes(from)) throw new Error(`calibration anchor not found: ${from}`);
    return text.replace(from, to);
  }

  it('required: true reddens the interface row', () => {
    const bad = mutate(
      "GH__CI__PACKAGES_R_TOKEN:\n        description: Classic PAT with read:packages, for installing other repositories' private @galanov-and-co/* packages.\n        required: false",
      "GH__CI__PACKAGES_R_TOKEN:\n        description: Classic PAT with read:packages, for installing other repositories' private @galanov-and-co/* packages.\n        required: true",
    );
    expect(declaresOptionalReadSecret(bad)).toBe(false);
  });

  it('dropping the export reddens the delivered-token row', () => {
    const bad = parse(mutate('export NODE_AUTH_TOKEN="$GH_PACKAGES_TOKEN"', 'true'));
    expect(pnpmLine(runInstall(installScript(bad), 'read-token-value'))).not.toBe(
      'token=read-token-value args=install --frozen-lockfile',
    );
  });

  it('exporting unconditionally reddens the empty-token row', () => {
    const bad = parse(mutate('if [ -n "${GH_PACKAGES_TOKEN:-}" ]; then', 'if true; then'));
    expect(pnpmLine(runInstall(installScript(bad), ''))).not.toBe(
      `token=${SETUP_NODE_PLACEHOLDER} args=install --frozen-lockfile`,
    );
  });

  it('publishing with the read token reddens the publish-credential row', () => {
    const bad = parse(
      mutate('NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}', 'NODE_AUTH_TOKEN: ${{ env.GH_PACKAGES_TOKEN }}'),
    );
    expect(publishUsesBuiltinToken(bad)).toBe(false);
    expect(readTokenOnlyInInstall(bad)).toBe(false);
  });

  it('the composite’s appended credential line reddens the no-credential-line row', () => {
    const bad = parse(
      mutate(
        '          pnpm install --frozen-lockfile\n',
        `          printf '\\n//npm.pkg.github.com/:_authToken=%s\\n' "$GH_PACKAGES_TOKEN" >> "$NPM_CONFIG_USERCONFIG"\n          pnpm install --frozen-lockfile\n`,
      ),
    );
    expect(writesNoCredentialLine(bad)).toBe(false);
  });
});
