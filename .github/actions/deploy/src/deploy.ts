/**
 * The `deploy` action's step. Two modes, from `MODE`:
 *
 * - `resolve`: the production dispatch's tag check (`resolve.ts`); writes `images`, calls no door.
 * - `deploy`: sends the set through the environment's deploy door (`door.ts`): `GET /ready`, then
 *   `POST /deploy`, printing every stream line as it arrives. The set is `IMAGES` when given (production,
 *   from `resolve`), otherwise read at the checkout (`set.ts`, staging); a set with a package not yet
 *   released deploys nothing and names it. Writes `outcome` (`succeeded`, `failed`, `unreachable` or
 *   `incomplete`) and `attempt`, and fails the step on anything but `succeeded` and `incomplete`.
 *
 * Every value arrives through the environment, none through an expression in a `run:` body.
 */

import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { writeOutputs } from '../../step-output.mjs';
import { readyThenDeploy, type Classified } from './door.ts';
import { resolveTag } from './resolve.ts';
import { readSet, SetError, type Fetch, type Registry } from './set.ts';

export const USER_AGENT = 'gco-devkit-deploy/1 (+https://github.com/galanov-and-co/gco-devkit)';
export const AUDIENCE = 'svc-deploy';

const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const TENANT = /^[a-z0-9][a-z0-9_-]*$/;
const IMAGE = /^[a-z0-9][a-z0-9._/-]*@sha256:[0-9a-f]{64}$/;
const TAG = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

export interface StepDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly print: (line: string) => void;
  readonly fetch: Fetch;
  readonly cwd: string;
  /** The door's origin for a hostname; tests point it at a local fake. */
  readonly origin?: (door: string) => URL;
}

export class StepError extends Error {}

function need(env: StepDeps['env'], name: string, what: string): string {
  const value = env[name];
  if (value === undefined || value === '') throw new StepError(`${name} is empty: ${what}`);
  return value;
}

function output(env: StepDeps['env'], values: Record<string, string>): void {
  const file = env['GITHUB_OUTPUT'];
  if (file === undefined || file === '') throw new StepError('GITHUB_OUTPUT is unset: this step runs on an Actions runner');
  writeOutputs(values, env);
}

function summary(env: StepDeps['env'], text: string): void {
  const file = env['GITHUB_STEP_SUMMARY'];
  if (file !== undefined && file !== '') appendFileSync(file, `${text}\n`);
}

function registryOf(deps: StepDeps): Registry {
  return {
    repository: need(deps.env, 'GITHUB_REPOSITORY', 'the runner sets it'),
    token: need(deps.env, 'GITHUB_TOKEN', 'pass the job token as GITHUB_TOKEN'),
    userAgent: USER_AGENT,
    fetch: deps.fetch,
    ...(deps.env['GITHUB_API_URL'] ? { apiUrl: deps.env['GITHUB_API_URL'] } : {}),
  };
}

/** Parses `IMAGES`, a JSON array of `<repository>@sha256:<hex>`. */
export function parseImages(raw: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new StepError('IMAGES is not a JSON array');
  }
  if (!Array.isArray(value) || value.length === 0) throw new StepError('IMAGES is not a non-empty JSON array');
  return value.map((image: unknown) => {
    if (typeof image !== 'string' || !IMAGE.test(image)) {
      throw new StepError(`IMAGES holds ${JSON.stringify(image)}, not <repository>@sha256:<64 hex>`);
    }
    return image;
  });
}

/** GitHub's OIDC token for the deploy door's audience, masked in the log. */
export function oidcToken(deps: StepDeps): () => Promise<string> {
  return async () => {
    const url = deps.env['ACTIONS_ID_TOKEN_REQUEST_URL'];
    const bearer = deps.env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'];
    if (!url || !bearer) {
      throw new StepError('no OIDC token can be requested: the calling job must grant `id-token: write`');
    }
    const response = await deps.fetch(`${url}&audience=${AUDIENCE}`, {
      headers: { Authorization: `Bearer ${bearer}`, 'User-Agent': USER_AGENT },
    });
    if (!response.ok) throw new StepError(`GitHub refused the OIDC token: HTTP ${String(response.status)}`);
    const value = ((await response.json()) as { value?: unknown }).value;
    if (typeof value !== 'string' || value === '') throw new StepError('GitHub answered no OIDC token');
    deps.print(`::add-mask::${value}`);
    return value;
  };
}

async function runResolve(deps: StepDeps): Promise<number> {
  const tag = need(deps.env, 'TAG', 'pass the release tag');
  const resolved = await resolveTag(deps.cwd, registryOf(deps), tag);
  deps.print(`deploy: ${tag} resolves to ${String(resolved.images.length)} image(s):`);
  for (const image of resolved.images) deps.print(`deploy:   ${image}`);
  output(deps.env, { images: JSON.stringify(resolved.images) });
  summary(deps.env, `### ${tag}\n\n${resolved.images.map((i) => `- \`${i}\``).join('\n')}`);
  return 0;
}

async function runDeploy(deps: StepDeps): Promise<number> {
  const env = deps.env;
  const door = need(env, 'DOOR', "the job's environment holds no variable GCO_DEPLOY_DOOR");
  if (!HOSTNAME.test(door)) throw new StepError(`DOOR '${door}' is not a hostname`);
  const tenant = need(env, 'TENANT', "the job's environment holds no variable GCO_APP");
  if (!TENANT.test(tenant)) throw new StepError(`TENANT '${tenant}' is not a tenant name`);
  const tag = need(env, 'TAG', 'pass the release tag');
  if (!TAG.test(tag)) throw new StepError(`TAG '${tag}' is not a tag`);
  const what = "the job's environment holds no secrets named by its variable GCO_DEPLOY_SECRETS";
  const accessClientId = need(env, 'ACCESS_CLIENT_ID', what);
  const accessClientSecret = need(env, 'ACCESS_CLIENT_SECRET', what);

  let images: readonly string[];
  const given = env['IMAGES'] ?? '';
  if (given !== '') {
    images = parseImages(given);
  } else {
    const set = await readSet(deps.cwd, registryOf(deps));
    if (!set.complete) {
      const names = set.waiting.map((p) => `${p.component} (${p.path}, ${p.releaseTag})`).join(', ');
      deps.print(`::notice title=Deploy::nothing deployed: ${names} waiting for a first release`);
      output(env, { outcome: 'incomplete', attempt: '' });
      summary(env, `### Deploy: nothing deployed\n\nWaiting for a first release: ${names}.`);
      return 0;
    }
    images = set.images;
  }

  deps.print(`deploy: ${tenant} ${tag} through ${door}: ${images.join(' ')}`);
  const origin = deps.origin?.(door) ?? new URL(`https://${door}`);
  const result: Classified = await readyThenDeploy(
    { origin, accessClientId, accessClientSecret, userAgent: USER_AGENT, print: deps.print },
    { tenant, tag, images },
    oidcToken(deps),
  );
  const attempt = result.attempt === undefined ? '' : String(result.attempt);
  output(env, { outcome: result.outcome, attempt });

  const lines = [`### Deploy: ${result.outcome}`, '', `- Tenant \`${tenant}\`, tag \`${tag}\`, door \`${door}\``];
  if (attempt !== '') lines.push(`- Attempt \`${attempt}\``);
  lines.push(`- ${result.detail}`);
  if (result.outcome === 'failed' && attempt !== '') {
    lines.push(
      '',
      `The attempt goes on on the host whatever this job did: read it there with \`gco-deployer status\` (attempt ${attempt}).`,
    );
  }
  if (result.outcome === 'unreachable') {
    lines.push('', 'No deploy reached the deployer, so nothing changed on the host.');
  }
  summary(env, lines.join('\n'));

  if (result.outcome === 'succeeded') {
    deps.print(`deploy: succeeded, attempt ${attempt}`);
    return 0;
  }
  const where = attempt === '' ? '' : ` (attempt ${attempt}; read it on the host with gco-deployer status)`;
  deps.print(`::error title=Deploy ${result.outcome}::${result.detail}${where}`);
  return 1;
}

/** The step: its exit code. */
export async function run(deps: StepDeps): Promise<number> {
  const mode = deps.env['MODE'] ?? 'deploy';
  try {
    if (mode === 'resolve') return await runResolve(deps);
    if (mode === 'deploy') return await runDeploy(deps);
    throw new StepError(`MODE '${mode}' is neither resolve nor deploy`);
  } catch (error) {
    if (error instanceof StepError || error instanceof SetError) {
      deps.print(`::error title=Deploy::${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const code = await run({
    env: process.env,
    print: (line) => {
      process.stdout.write(`${line}\n`);
    },
    fetch: (input, init) => fetch(input, init),
    cwd: process.cwd(),
  });
  process.exitCode = code;
}
