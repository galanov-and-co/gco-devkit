/**
 * UNIT — the `deploy-workers` version read-back, EXECUTED.
 *
 * `.github/actions/deploy-workers/read-back.mjs` reads the version wrangler uploaded from its
 * ND-JSON output file and requires `wrangler deployments status --json` to route exactly that
 * version at 100%. The shapes below are wrangler 4.124.0's: the output entry is
 * `{ type: "deploy", version: 1, worker_name, version_id, targets, … }` and the status is the
 * latest deployment, `JSON.stringify`-ed, with `versions: [{ version_id, percentage }]`.
 *
 * The last block runs the script as the composite does, with a stub `npx` first on PATH.
 */

import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { linkedActions, runActionStep } from '../harness/action-step.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const SCRIPT = path.join(DEVKIT_ROOT, '.github/actions/deploy-workers/read-back.mjs');

interface ReadBackModule {
  parseDeployEntry: (text: string) => { versionId: string; targets: string[] };
  checkStatus: (status: unknown, versionId: string) => void;
  parseStatusOutput: (stdout: string) => unknown;
  readBack: (options: { versionId: string; runStatus: () => string; attempts?: number; delayMs?: number }) => Promise<void>;
  runStatusCommand: (command: string, args: string[], timeoutMs?: number) => string;
  StatusHungError: new (message: string) => Error;
  STATUS_TIMEOUT_MS: number;
}
const m = (await import(pathToFileURL(SCRIPT).href)) as ReadBackModule;

const V = '3f2a9c1e-0000-4000-8000-000000000001';
const OTHER = '3f2a9c1e-0000-4000-8000-000000000002';

const ndjson = (...entries: unknown[]) => entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
const DEPLOY = {
  type: 'deploy',
  version: 1,
  worker_name: 'nightale-web',
  worker_tag: 'abc',
  version_id: V,
  targets: ['staging.nightale.co/*'],
  wrangler_environment: 'staging',
};
const status = (...versions: [string, number][]) => ({
  id: 'd1',
  source: 'wrangler',
  strategy: 'percentage',
  versions: versions.map(([version_id, percentage]) => ({ version_id, percentage })),
});

describe('parseDeployEntry', () => {
  it('reads version_id and targets from the deploy entry among others', () => {
    const text = ndjson({ type: 'wrangler-session', version: 1 }, DEPLOY, { type: 'other' });
    expect(m.parseDeployEntry(text)).toEqual({ versionId: V, targets: ['staging.nightale.co/*'] });
  });

  it('skips lines that are not JSON', () => {
    expect(m.parseDeployEntry(`garbage\n${ndjson(DEPLOY)}`).versionId).toBe(V);
  });

  it('a missing deploy entry fails', () => {
    expect(() => m.parseDeployEntry(ndjson({ type: 'wrangler-session' }))).toThrow(/no "deploy" entry/);
    expect(() => m.parseDeployEntry('')).toThrow(/no "deploy" entry/);
  });

  it('a deploy entry without a version_id fails', () => {
    expect(() => m.parseDeployEntry(ndjson({ ...DEPLOY, version_id: undefined }))).toThrow(/no version_id/);
  });

  // `wrangler versions upload` then `versions deploy <id>@100%`: the path that writes no route.
  const UPLOAD = { type: 'version-upload', version: 1, version_id: V, worker_name: 'w' };
  const VERSION_DEPLOY = { type: 'version-deploy', version: 1, version_traffic: {} };

  it('reads version_id from a version-upload entry a version-deploy entry follows, with no targets', () => {
    const text = ndjson({ type: 'wrangler-session', version: 1 }, UPLOAD, VERSION_DEPLOY);
    expect(m.parseDeployEntry(text)).toEqual({ versionId: V, targets: [] });
  });

  it('a version-upload entry with no version-deploy after it fails', () => {
    expect(() => m.parseDeployEntry(ndjson(UPLOAD))).toThrow(/no "version-deploy" after it/);
    expect(() => m.parseDeployEntry(ndjson(VERSION_DEPLOY, UPLOAD))).toThrow(/no "version-deploy" after it/);
  });

  it('a version-upload entry without a version_id fails', () => {
    expect(() => m.parseDeployEntry(ndjson({ ...UPLOAD, version_id: undefined }, VERSION_DEPLOY))).toThrow(
      /"version-upload" entry carries no version_id/,
    );
  });
});

describe('checkStatus', () => {
  it('exactly the uploaded version at 100% passes', () => {
    expect(() => m.checkStatus(status([V, 100]), V)).not.toThrow();
  });

  it.each([
    ['a split', status([V, 90], [OTHER, 10]), /routes .* at 90%, .* at 10%, not .* at 100%/],
    ['a different version', status([OTHER, 100]), new RegExp(`routes ${OTHER} at 100%, not ${V}`)],
    ['no versions', { id: 'd1', versions: [] }, /lists no versions/],
  ])('%s fails', (_label, value, message) => {
    expect(() => m.checkStatus(value, V)).toThrow(message);
  });
});

describe('readBack', () => {
  it('retries until the status agrees', async () => {
    const answers = [JSON.stringify(status([OTHER, 100])), JSON.stringify(status([V, 100]))];
    let calls = 0;
    await m.readBack({ versionId: V, runStatus: () => answers[calls++] ?? '', delayMs: 1 });
    expect(calls).toBe(2);
  });

  it('fails with the last disagreement once the attempts run out', async () => {
    let calls = 0;
    await expect(
      m.readBack({
        versionId: V,
        runStatus: () => {
          calls += 1;
          return `Some banner\n${JSON.stringify(status([OTHER, 100]))}\n`;
        },
        attempts: 3,
        delayMs: 1,
      }),
    ).rejects.toThrow(/not .* at 100%/);
    expect(calls).toBe(3);
  });

  it('does not retry a status read that hung', async () => {
    let calls = 0;
    await expect(
      m.readBack({
        versionId: V,
        runStatus: () => {
          calls += 1;
          throw new m.StatusHungError('hung');
        },
        delayMs: 1,
      }),
    ).rejects.toThrow('hung');
    expect(calls).toBe(1);
  });
});

describe('runStatusCommand', () => {
  it('is bounded at 60 s', () => {
    expect(m.STATUS_TIMEOUT_MS).toBe(60_000);
  });

  // The grandchild holds stdout open, as wrangler under npx does: the bound must still hold.
  it('fails a command that outlives its bound, grandchildren included', () => {
    const started = Date.now();
    expect(() => m.runStatusCommand('bash', ['-c', 'sleep 3 & sleep 3'], 300)).toThrow(
      /did not finish within 0.3 s/,
    );
    expect(Date.now() - started).toBeLessThan(2_500);
  });

  // The step's own stderr: a grandchild that inherited it would hold the job log open after the
  // read returned. Run the read in a child process and time when that process's stderr closes.
  it('leaves no grandchild holding the stderr of the caller', { timeout: 20_000 }, async () => {
    const code =
      `const m = await import(${JSON.stringify(pathToFileURL(SCRIPT).href)});` +
      `try { m.runStatusCommand('bash', ['-c', 'echo to-stderr >&2; sleep 4 & sleep 4'], 300); } catch {}`;
    const started = Date.now();
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    await new Promise((resolve) => child.stderr.on('close', resolve));
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(stderr).toContain('to-stderr');
  });

  it('returns stdout of a command that exits 0, and names the exit code otherwise', () => {
    expect(m.runStatusCommand('bash', ['-c', 'echo ok'])).toBe('ok\n');
    expect(() => m.runStatusCommand('bash', ['-c', 'exit 3'])).toThrow(/exited 3/);
  });
});

describe('read-back.mjs as the composite runs it', () => {
  let work = '';
  beforeAll(() => {
    work = mkdtempSync(path.join(tmpdir(), 'gco-read-back-'));
  });
  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  function run(statusJson: unknown, extraEnv: Record<string, string> = {}) {
    const bin = path.join(work, `bin-${Math.random().toString(36).slice(2)}`);
    execFileSync('mkdir', ['-p', bin]);
    const argsFile = path.join(bin, 'args');
    // The stub records its arguments and prints the status JSON.
    writeFileSync(
      path.join(bin, 'npx'),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > '${argsFile}'\ncat <<'JSON'\n${JSON.stringify(statusJson)}\nJSON\n`,
    );
    chmodSync(path.join(bin, 'npx'), 0o755);
    const outputFile = path.join(bin, 'output.ndjson');
    writeFileSync(outputFile, ndjson(DEPLOY));
    const githubOutput = path.join(bin, 'github-output');
    writeFileSync(githubOutput, '');
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      OUTPUT_FILE: outputFile,
      ENVIRONMENT: 'staging',
      WRANGLER_SPEC: 'wrangler@0.0.0-test',
      GITHUB_OUTPUT: githubOutput,
      ...extraEnv,
    };
    let code = 0;
    let out = '';
    try {
      out = execFileSync('node', [SCRIPT], { cwd: work, env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      const e = error as { status?: number; stdout?: string };
      if (typeof e.status !== 'number') throw error;
      code = e.status;
      out = e.stdout ?? '';
    }
    return { code, out, outputs: readFileSync(githubOutput, 'utf-8'), args: readFileSync(argsFile, 'utf-8') };
  }

  it('a matching status exits 0 and writes version-id and targets', () => {
    const r = run(status([V, 100]));
    expect(r.code, r.out).toBe(0);
    expect(r.args.trim().split('\n')).toEqual(['--yes', 'wrangler@0.0.0-test', 'deployments', 'status', '--env', 'staging', '--json']);
    expect(r.outputs).toBe(`version-id=${V}\ntargets=staging.nightale.co/*\n`);
  });

  it("the action's step, by a symlinked path, fails without a deploy and passes on the version it read back", async () => {
    const actions = linkedActions(work);
    const bin = mkdtempSync(path.join(work, 'step-'));
    // It leaves an unfinished line in the output file, which it inherits.
    writeFileSync(
      path.join(bin, 'npx'),
      `#!/usr/bin/env bash\nprintf 'tool=ok' >> "$GITHUB_OUTPUT"\ncat <<'JSON'\n${JSON.stringify(status([V, 100]))}\nJSON\n`,
    );
    chmodSync(path.join(bin, 'npx'), 0o755);
    writeFileSync(path.join(bin, 'output.ndjson'), ndjson(DEPLOY));
    const step = (file: string) =>
      runActionStep(actions, 'deploy-workers', 'Read back the deployed version', {
        cwd: work,
        env: {
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
          OUTPUT_FILE: path.join(bin, file),
          ENVIRONMENT: 'staging',
          WRANGLER_SPEC: 'wrangler@0.0.0-test',
        },
        before: '',
      });
    const missing = await step('missing.ndjson');
    expect(missing.out).toMatch(/^::error::Version read-back: wrangler's output file .* does not exist/m);
    expect(missing).toMatchObject({ status: 1, outputs: '' });
    expect(await step('output.ndjson')).toMatchObject({
      status: 0,
      outputs: `tool=ok\nversion-id=${V}\ntargets=staging.nightale.co/*\n`,
    });
  });

  // Four attempts five seconds apart: a disagreeing status takes ~15 s to fail.
  it('a disagreeing status exits 1 with an ::error:: line and no outputs', { timeout: 60_000 }, () => {
    const r = run(status([OTHER, 100]));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^::error::Version read-back: the active deployment routes/m);
    expect(r.outputs).toBe('');
  });
});

// ---- a Build Output release (deployed by cf) -------------------------------------------------

interface CfReadBackModule {
  parseCfDeployLog: (text: string) => string;
  cfLatestDeployment: (stdout: string) => unknown;
  readBack: (options: {
    versionId: string;
    runStatus: () => string;
    parse?: (stdout: string) => unknown;
    attempts?: number;
    delayMs?: number;
  }) => Promise<void>;
}
const cfm = m as unknown as CfReadBackModule;

/** `cf deploy`'s log as it prints it: the upload, then the version lines. */
const CF_LOG = [
  'Read 4 files from the assets directory /tmp/gco-cf-deploy/.cloudflare/output/v1/workers/default/assets',
  'Total Upload: 12.40 KiB / gzip: 4.10 KiB',
  'Uploaded spk-web-staging (2.31 sec)',
  'Deployed spk-web-staging triggers (0.84 sec)',
  '  staging.spike.example/* (zone name: spike.example)',
  `Current Version ID: ${V}`,
  '',
].join('\n');

const deployments = (...latest: [string, number][]) => ({
  deployments: [status(...latest), status([OTHER, 100])],
});

describe('parseCfDeployLog', () => {
  it('reads the version id from the Current Version ID line', () => {
    expect(cfm.parseCfDeployLog(CF_LOG)).toBe(V);
  });

  it('takes the last such line', () => {
    expect(cfm.parseCfDeployLog(`Current Version ID: ${OTHER}\n${CF_LOG}`)).toBe(V);
  });

  it('a log with no version line fails', () => {
    expect(() => cfm.parseCfDeployLog('Uploaded spk-web-staging\n')).toThrow(/no "Current Version ID" line/);
  });

  it('a value that is no version id fails', () => {
    expect(() => cfm.parseCfDeployLog('Current Version ID: (none)\n')).toThrow(/is not a version id/);
  });
});

describe('cfLatestDeployment', () => {
  it('the first of { deployments }, after any leading text', () => {
    expect(cfm.cfLatestDeployment(`note\n${JSON.stringify(deployments([V, 100]))}`)).toEqual(status([V, 100]));
  });

  it('also inside { result } or as the bare list', () => {
    expect(cfm.cfLatestDeployment(JSON.stringify({ result: deployments([V, 100]) }))).toEqual(status([V, 100]));
    expect(cfm.cfLatestDeployment(JSON.stringify(deployments([V, 100]).deployments))).toEqual(status([V, 100]));
  });

  it.each([
    ['no JSON', 'nothing here', /no JSON/],
    ['broken JSON', '{"deployments": [', /not JSON/],
    ['an empty list', '{"deployments": []}', /is empty/],
  ])('%s fails', (_label, stdout, error) => {
    expect(() => cfm.cfLatestDeployment(stdout)).toThrow(error);
  });

  it('read back: a latest deployment that splits traffic is refused', async () => {
    await expect(
      cfm.readBack({
        versionId: V,
        runStatus: () => JSON.stringify(deployments([V, 50], [OTHER, 50])),
        parse: cfm.cfLatestDeployment,
        attempts: 1,
        delayMs: 0,
      }),
    ).rejects.toThrow();
    await cfm.readBack({
      versionId: V,
      runStatus: () => JSON.stringify(deployments([V, 100])),
      parse: cfm.cfLatestDeployment,
      attempts: 1,
      delayMs: 0,
    });
  });
});

describe('read-back.mjs on a Build Output release', () => {
  let work = '';
  beforeAll(() => {
    work = mkdtempSync(path.join(tmpdir(), 'gco-read-back-cf-'));
  });
  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  function run(listJson: unknown, log = CF_LOG) {
    const dir = mkdtempSync(path.join(work, 'run-'));
    const deployDir = path.join(dir, 'gco-cf-deploy');
    execFileSync('mkdir', ['-p', deployDir]);
    const record = path.join(dir, 'record');
    // A stub cf: records its arguments and working directory, prints the deployments list.
    const cf = path.join(dir, 'cf');
    writeFileSync(
      cf,
      `#!/usr/bin/env bash\n{ pwd; printf '%s\\n' "$@"; } > '${record}'\ncat <<'JSON'\n${JSON.stringify(listJson)}\nJSON\n`,
    );
    chmodSync(cf, 0o755);
    const deployLog = path.join(dir, 'gco-cf-deploy.log');
    writeFileSync(deployLog, log);
    const githubOutput = path.join(dir, 'github-output');
    writeFileSync(githubOutput, '');
    const env = {
      ...process.env,
      CF_BIN: cf,
      DEPLOY_LOG: deployLog,
      DEPLOY_DIR: deployDir,
      WORKER: 'spk-web-staging',
      GITHUB_OUTPUT: githubOutput,
    };
    let code = 0;
    let out = '';
    try {
      out = execFileSync('node', [SCRIPT], { cwd: dir, env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      const e = error as { status?: number; stdout?: string };
      if (typeof e.status !== 'number') throw error;
      code = e.status;
      out = e.stdout ?? '';
    }
    let recorded: string[] = [];
    try {
      recorded = readFileSync(record, 'utf-8').trim().split('\n');
    } catch {
      // cf was never called.
    }
    return { code, out, outputs: readFileSync(githubOutput, 'utf-8'), recorded, deployDir };
  }

  it('runs cf workers deployments list in the deploy directory and writes version-id', () => {
    const r = run(deployments([V, 100]));
    expect(r.code, r.out).toBe(0);
    expect(r.recorded).toEqual([realpathSync(r.deployDir), 'workers', 'deployments', 'list', '--worker', 'spk-web-staging']);
    expect(r.outputs).toBe(`version-id=${V}\ntargets=\n`);
  });

  it('a log with no version fails before any cf call', () => {
    const r = run(deployments([V, 100]), 'Uploaded spk-web-staging\n');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^::error::Version read-back: the cf deploy log has no "Current Version ID" line/m);
    expect(r.recorded).toEqual([]);
    expect(r.outputs).toBe('');
  });
});
