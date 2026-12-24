/**
 * UNIT — `deploy-workers/leave-routes-out.mjs`, EXECUTED: a deploy whose routes are unchanged hands its tool a config
 * without them, and the declared config stays as it is.
 *
 * `wrangler deploy` and `cf deploy` write the Worker's routes whenever their config declares any, so a deploy token that
 * may only read routes needs a config with none. The wrangler rows run the script as the composite does, with the
 * workspace's own wrangler, and read the copy back with that wrangler's config reader: what it reads is what the deploy
 * would write. The cf rows run it on a restored Build Output. When the routes are left out, the route guard decides
 * (`devkit-route-guard.unit.test.ts`); that the deploy gets the copy, the deploy step's test shows
 * (`devkit-deploy-workers-auth-error.unit.test.ts`).
 */

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const ACTION = path.join(DEVKIT_ROOT, '.github/actions/deploy-workers');
const SCRIPT = path.join(ACTION, 'leave-routes-out.mjs');
const COPY = 'wrangler.gco-deploy.json';
const FIXTURE = path.join(DEVKIT_ROOT, 'tools/create-gco-app/acceptance/fixtures/cf-build-output');
const WORKER_CONFIG = 'workers/default/worker.config.json';

type Config = Record<string, unknown>;
interface Reader {
  version: string;
  read: (configPath: string, env: string) => Config;
  readRaw?: (configPath: string) => Config;
}
interface ReaderModule {
  loadReader: (dir: string) => Promise<Reader>;
  findConfigFile: (dir: string) => string | undefined;
}
interface ScriptModule {
  writeDeployConfig: (configPath: string, environment: string, reader: Reader) => string;
}

const readerModule = (await import(pathToFileURL(path.join(ACTION, 'wrangler-reader.mjs')).href)) as ReaderModule;
const script = (await import(pathToFileURL(SCRIPT).href)) as ScriptModule;

let work = '';
let readerDir = '';
let reader: Reader;
beforeAll(async () => {
  work = realpathSync(mkdtempSync(path.join(tmpdir(), 'gco-leave-routes-out-')));
  readerDir = path.join(work, 'reader');
  mkdirSync(path.join(readerDir, 'node_modules'), { recursive: true });
  symlinkSync(
    realpathSync(path.join(DEVKIT_ROOT, 'packages/i18n/node_modules/wrangler')),
    path.join(readerDir, 'node_modules', 'wrangler'),
  );
  reader = await readerModule.loadReader(readerDir);
});
afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

/** The script as the composite's step runs it. */
function run(cwd: string, env: Record<string, string>) {
  const githubOutput = path.join(work, 'github-output');
  writeFileSync(githubOutput, '');
  try {
    const out = execFileSync('node', [SCRIPT], {
      cwd,
      env: { ...process.env, ENVIRONMENT: 'staging', READER_DIR: '', DEPLOY_DIR: '', GITHUB_OUTPUT: githubOutput, ...env },
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, out, outputs: readFileSync(githubOutput, 'utf-8') };
  } catch (error) {
    const e = error as { status?: number; stdout?: string };
    if (typeof e.status !== 'number') throw error;
    return { status: e.status, out: e.stdout ?? '', outputs: readFileSync(githubOutput, 'utf-8') };
  }
}

function service(name: string, text: string, file = 'wrangler.toml'): string {
  const dir = path.join(work, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, file), text);
  return dir;
}

const STAGING_ROUTE = 'routes = [ { pattern = "staging.example.com/*", zone_name = "example.com" } ]';
/** Every part a copy could lose: inherited and own keys, a list of tables, a relative path and another environment. */
const WORKER = `name = "w"
main = "src/index.ts"
compatibility_date = "2026-01-01"
compatibility_flags = ["nodejs_compat"]
upload_source_maps = true

[assets]
directory = "dist"

[observability]
enabled = true

[env.staging]
name = "w-staging"
workers_dev = false
preview_urls = false
${STAGING_ROUTE}

[env.staging.vars]
ENVIRONMENT = "staging"

[env.staging.triggers]
crons = ["*/5 * * * *"]

[[env.staging.migrations]]
tag = "v1"
new_sqlite_classes = ["Room"]

[env.production]
name = "w-production"
routes = [ { pattern = "example.com/*", zone_name = "example.com" } ]
`;

function without(config: Config, keys: string[]): Config {
  return Object.fromEntries(Object.entries(config).filter(([key]) => !keys.includes(key)));
}

/** A config as wrangler reads it, without the keys the copy may change. */
function rest(config: Config): Config {
  return without(config, ['route', 'routes', 'workers_dev', 'configPath', 'userConfigPath']);
}

describe('the config wrangler deploy gets', () => {
  it('declares no route and everything else as before, and the config on disk is untouched', () => {
    const dir = service('own-routes', WORKER);
    const declared = path.join(dir, 'wrangler.toml');
    const result = run(dir, { READER_DIR: readerDir });
    expect(result.status, result.out).toBe(0);
    expect(result.outputs).toBe(`config=${path.join(dir, COPY)}\n`);
    expect(result.out).toContain(`left out of ${path.join(dir, COPY)}`);

    expect(readFileSync(declared, 'utf-8')).toBe(WORKER);
    const before = reader.read(declared, 'staging');
    expect(before['routes']).toHaveLength(1);
    const handed = reader.read(path.join(dir, COPY), 'staging');
    expect(handed['routes']).toBeUndefined();
    expect(handed['route']).toBeUndefined();
    expect(handed['workers_dev']).toBe(false);
    expect(rest(handed)).toEqual(rest(before));
    expect(rest(handed)).toMatchObject({ name: 'w-staging', triggers: { crons: ['*/5 * * * *'] }, vars: { ENVIRONMENT: 'staging' } });
    // The guard after the deploy, and every later step, still finds the declared one.
    expect(readerModule.findConfigFile(dir)).toBe(declared);
  });

  it.each([
    ['routes the environment inherits from the top level', WORKER.replace(`${STAGING_ROUTE}\n`, '').replace('\n[assets]', `${STAGING_ROUTE}\n\n[assets]`)],
    ['a single `route`', WORKER.replace(STAGING_ROUTE, 'route = { pattern = "staging.example.com/*", zone_name = "example.com" }')],
    ['a config with no environment table', `name = "w"\nmain = "src/index.ts"\ncompatibility_date = "2026-01-01"\n${STAGING_ROUTE}\n`],
  ])('%s: none is left to inherit or write', (label, toml) => {
    const dir = service(label.replaceAll(/\W/g, '-'), toml);
    const before = reader.read(path.join(dir, 'wrangler.toml'), 'staging');
    expect(before['routes'] ?? before['route'], 'the declared config has no route').toBeDefined();
    const result = run(dir, { READER_DIR: readerDir });
    expect(result.status, result.out).toBe(0);
    const handed = reader.read(path.join(dir, COPY), 'staging');
    expect(handed['routes'] ?? handed['route']).toBeUndefined();
    expect(rest(handed)).toEqual(rest(before));
  });

  // With no route in its config, wrangler turns workers.dev on unless the config says otherwise.
  it.each([
    ['left out', '', false],
    ['declared on', 'workers_dev = true\n', true],
  ])('workers_dev %s: the copy keeps what a deploy of the declared config would do', (label, line, expected) => {
    const dir = service(`dev-${label.replaceAll(' ', '-')}`, WORKER.replace('workers_dev = false\n', line));
    expect(run(dir, { READER_DIR: readerDir }).status).toBe(0);
    expect(reader.read(path.join(dir, COPY), 'staging')['workers_dev']).toBe(expected);
  });

  it('a JSONC config keeps its comments on disk', () => {
    const jsonc = `{
  // the routes staging's setup script made
  "name": "w", "main": "src/index.ts", "compatibility_date": "2026-01-01",
  "env": { "staging": { "routes": [{ "pattern": "staging.example.com/*", "zone_name": "example.com" }] } },
}
`;
    const dir = service('jsonc', jsonc, 'wrangler.jsonc');
    expect(run(dir, { READER_DIR: readerDir }).status).toBe(0);
    expect(readFileSync(path.join(dir, 'wrangler.jsonc'), 'utf-8')).toBe(jsonc);
    expect(reader.read(path.join(dir, COPY), 'staging')['routes']).toBeUndefined();
  });

  it('a copy wrangler reads as another configuration is refused', () => {
    const dir = service('drift', WORKER);
    const readRaw = (file: string) => without(reader.readRaw!(file), ['compatibility_flags']);
    expect(() => script.writeDeployConfig(path.join(dir, 'wrangler.toml'), 'staging', { ...reader, readRaw })).toThrow(
      /reads the copy of .*wrangler\.toml without its routes as another configuration \(--env staging\)\. Nothing was deployed/,
    );
    expect(existsSync(path.join(dir, COPY))).toBe(false);
  });

  it('a wrangler that cannot parse the config for the script fails the deploy, naming its version', () => {
    const dir = service('no-export', WORKER);
    const { version, read } = reader;
    expect(() => script.writeDeployConfig(path.join(dir, 'wrangler.toml'), 'staging', { version, read })).toThrow(
      new RegExp(`wrangler ${version.replaceAll('.', '\\.')} has no function export "experimental_readRawConfig"`),
    );
    expect(existsSync(path.join(dir, COPY))).toBe(false);
  });
});

describe('the Build Output cf deploy gets', () => {
  function restored(name: string, change: (worker: Config) => Config = (worker) => worker) {
    const deployDir = path.join(work, name);
    const root = path.join(deployDir, '.cloudflare/output/v1');
    cpSync(path.join(FIXTURE, 'staging'), root, { recursive: true });
    const file = path.join(root, WORKER_CONFIG);
    const declared = change(JSON.parse(readFileSync(file, 'utf-8')) as Config);
    writeFileSync(file, JSON.stringify(declared));
    const files = () => readdirSync(root, { recursive: true }).sort();
    const before = files();
    const result = run(work, { DEPLOY_DIR: deployDir });
    expect(result.status, result.out).toBe(0);
    expect(files(), 'a file of the Build Output appeared or went').toEqual(before);
    return { declared, handed: JSON.parse(readFileSync(file, 'utf-8')) as Config };
  }

  it('declares no route, and its schedules and everything else as before', () => {
    const schedule = { type: 'scheduled', schedule: '*/5 * * * *' };
    const { declared, handed } = restored('cf', (worker) => ({
      ...worker,
      triggers: [...(worker['triggers'] as unknown[]), schedule],
    }));
    expect(declared['triggers']).toHaveLength(2);
    expect(handed).toEqual({ ...declared, triggers: [schedule] });
  });

  // cf, as wrangler: with no route, workers.dev goes on unless the config says otherwise.
  it.each([
    ['left out', undefined, false],
    ['declared on', true, true],
  ])('workersDev %s: the Build Output keeps what a deploy of the declared one would do', (label, workersDev, expected) => {
    const { handed } = restored(`cf-dev-${label.replaceAll(' ', '-')}`, (worker) => ({
      ...without(worker, ['workersDev']),
      ...(workersDev === undefined ? {} : { workersDev }),
    }));
    expect(handed['workersDev']).toBe(expected);
  });
});

describe('deploy-workers runs it', () => {
  interface Step {
    name?: string;
    id?: string;
    if?: string;
    uses?: string;
    run?: string;
    env?: Record<string, string>;
  }
  const { steps } = (parseYaml(readFileSync(path.join(ACTION, 'action.yml'), 'utf-8')) as { runs: { steps: Step[] } }).runs;
  const at = (name: string) => {
    const index = steps.findIndex((step) => step.name === name);
    expect(index, `deploy-workers has no step "${name}"`).toBeGreaterThanOrEqual(0);
    return index;
  };

  it('between the checks and both deploys, only when the guard says so', () => {
    const index = at('Leave unchanged routes out of the deploy');
    const step = steps[index]!;
    expect(step.if).toBe("steps.guard-pre.outputs.leave-routes-out == 'true'");
    expect(step.run).toBe('node "$GITHUB_ACTION_PATH/leave-routes-out.mjs"');
    expect(index).toBeGreaterThan(at('Check Durable Object classes before the deploy'));
    expect(index).toBeLessThan(at('Deploy to ${{ inputs.environment }}'));
    expect(index).toBeLessThan(at('Deploy to ${{ inputs.environment }} with cf'));
    expect(steps[at('Deploy to ${{ inputs.environment }}')]!.env?.['DEPLOY_CONFIG']).toBe(
      `\${{ steps.${step.id}.outputs.config }}`,
    );
  });

  it.each([
    ['deploy', 'true', '', '(none written: the routes above are unchanged)'],
    ['cf', 'true', '', '(none written: the routes above are unchanged)'],
    ['deploy', 'true', 'schedule: */5 * * * *', 'schedule: */5 * * * *'],
    ['deploy', 'false', '', '(none published)'],
  ])('the summary of a %s, routes left out %s, targets "%s": %s', (command, leftOut, targets, line) => {
    const summary = path.join(work, 'summary.md');
    writeFileSync(summary, '');
    const step = steps[at('Publish summary')]!;
    expect(step.env?.['ROUTES_LEFT_OUT']).toBe('${{ steps.guard-pre.outputs.leave-routes-out }}');
    const env = { ...Object.fromEntries(Object.keys(step.env ?? {}).map((key) => [key, 'x'])), PATH: process.env['PATH'] };
    execFileSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run!], {
      env: { ...env, GITHUB_STEP_SUMMARY: summary, COMMAND: command, ROUTES_LEFT_OUT: leftOut, TARGETS: targets },
    });
    expect(readFileSync(summary, 'utf-8')).toContain(`**Targets:** ${line}\n`);
  });

  // The restored copy has lost its routes by then: a guard that read it would compare nothing.
  it('both route checks read the declared Build Output in the release, never the copy cf gets', () => {
    for (const name of ['Check routes before the deploy', 'Check routes after the deploy']) {
      expect(steps[at(name)]!.env?.['BUILD_OUTPUT'], name).toBe('${{ steps.target.outputs.config }}');
    }
  });
});
