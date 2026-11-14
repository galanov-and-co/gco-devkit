/**
 * The template Go service's `make openapi-codegen-check` leaves `pkg/api` as it found it (gco-devkit#1044).
 *
 * WHAT. The target regenerates `pkg/api` in place and diffs it against a snapshot. It used to exit 1 on drift with the
 * regenerated files left behind, so the rerun diffed codegen's output with itself and passed: the same defect as the
 * Worker's `generate-check.mjs` (`devkit-worker-generate-check.unit.test.ts`). Every outcome is driven here: no drift;
 * a file changed, added and removed; `pkg/api` absent and created by codegen; codegen failing partway; an interrupt.
 *
 * HOW. `Makefile.eta` is rendered as a scaffold renders it and run with the real `make`, against a fixture service with
 * an `oapi-codegen` stand-in on PATH that runs a fixture script. The real codegen's drift is the run tier's
 * `openapi-codegen-check:negative` in `run-go-checks`.
 *
 * WHY `.unit.test.ts`. It renders one template and scaffolds nothing, so the default config runs it on every PR.
 */

import { execFile, spawn } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderTemplate, type TemplateContext } from '../../src/engine/template.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const execFileAsync = promisify(execFile);

const MAKEFILE = path.join(
  DEVKIT_ROOT,
  'tools/create-gco-app/templates/components/go/Makefile.eta',
);
const SPEC = 'openapi: 3.1.0\n';

const OAPI_CODEGEN_STAND_IN = `#!/bin/bash
exec /bin/bash "$CODEGEN"
`;

let scratch: string;
let bin: string;
let makefile: string;

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'gco-go-codegen-check-'));
  bin = path.join(scratch, 'bin');
  await mkdir(bin);
  await writeFile(path.join(bin, 'oapi-codegen'), OAPI_CODEGEN_STAND_IN, 'utf8');
  await chmod(path.join(bin, 'oapi-codegen'), 0o755);
  makefile = await renderTemplate(MAKEFILE, {
    projectName: 'demo',
    org: 'galanov-and-co',
    orgRepo: 'galanov-and-co/demo',
    domain: 'demo.example',
    componentName: 'svc',
    componentPath: 'services/svc',
    components: [{ name: 'svc', type: 'go', path: 'services/svc' }],
    componentDatabases: [],
  } satisfies TemplateContext);
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

const COMMITTED: Readonly<Record<string, string>> = {
  'pkg/api/api.gen.go': 'package api\n',
  'pkg/api/spec.go': 'package api\n\n// Spec is hand-written.\n',
  'pkg/api/spec.gen.yaml': SPEC,
  'cmd/main.go': 'package main\n',
};

interface Fixture {
  readonly svc: string;
  readonly marker: string;
  readonly tmp: string;
}

/** A product root holding the spec and a Go service at `services/svc`; `codegen` is the `oapi-codegen` body (bash). */
async function fixture(
  codegen: string,
  files: Readonly<Record<string, string>> = COMMITTED,
): Promise<Fixture> {
  const root = await mkdtemp(path.join(scratch, 'case-'));
  const svc = path.join(root, 'product/services/svc');
  await mkdir(path.join(root, 'product/packages/openapi/dist'), { recursive: true });
  await writeFile(path.join(root, 'product/packages/openapi/dist/server.yaml'), SPEC, 'utf8');
  await mkdir(svc, { recursive: true });
  await writeFile(path.join(svc, 'Makefile'), makefile, 'utf8');
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(svc, file)), { recursive: true });
    await writeFile(path.join(svc, file), content, 'utf8');
  }
  const marker = path.join(root, 'codegen-started');
  await writeFile(
    path.join(root, 'codegen.sh'),
    `set -e\nMARKER=${JSON.stringify(marker)}\n${codegen}\n`,
    'utf8',
  );
  // The check's own temp directory, so a test can see the check clean up after itself.
  const tmp = path.join(root, 'tmp');
  await mkdir(tmp);
  return { svc, marker, tmp };
}

function env(fx: Fixture): NodeJS.ProcessEnv {
  return {
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    CODEGEN: path.join(path.dirname(path.dirname(path.dirname(fx.svc))), 'codegen.sh'),
    TMPDIR: fx.tmp,
  };
}

/** Every entry under `dir`, with each file's bytes and mode and each directory's mode. */
async function tree(dir: string, base = dir): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const key = path.relative(base, full);
    const stat = await lstat(full);
    if (entry.isDirectory()) {
      out[`${key}/`] = `dir ${stat.mode.toString(8)}`;
      Object.assign(out, await tree(full, base));
    } else {
      out[key] = `file ${stat.mode.toString(8)} ${(await readFile(full)).toString('base64')}`;
    }
  }
  return out;
}

interface Run {
  readonly code: number | null;
  readonly output: string;
}

async function check(fx: Fixture): Promise<Run> {
  try {
    const { stdout, stderr } = await execFileAsync('make', ['openapi-codegen-check'], {
      cwd: fx.svc,
      env: env(fx),
    });
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof failure.code === 'number' ? failure.code : null,
      output: (failure.stdout ?? '') + (failure.stderr ?? ''),
    };
  }
}

describe('go openapi-codegen-check', () => {
  it('passes on no drift, leaves pkg/api as it was and removes its snapshot', async () => {
    const fx = await fixture(`printf 'package api\\n' > pkg/api/api.gen.go`);
    const before = await tree(fx.svc);

    const run = await check(fx);

    expect(run.output).toContain('generated code is up to date');
    expect(run.code).toBe(0);
    expect(await tree(fx.svc)).toEqual(before);
    expect(await readdir(fx.tmp)).toEqual([]);
  });

  it('fails on drift, names the drifted files, and restores pkg/api', async () => {
    const fx = await fixture(`
      printf 'package api\\n\\nvar Changed = 1\\n' > pkg/api/api.gen.go
      printf 'package api\\n' > pkg/api/extra.gen.go
      rm pkg/api/spec.go
    `);
    const before = await tree(fx.svc);

    const first = await check(fx);

    expect(first.code).not.toBe(0);
    expect(first.output).toContain('generated code is out of date');
    expect(first.output).toContain('api.gen.go');
    expect(first.output).toContain('extra.gen.go');
    expect(first.output).toContain('spec.go');
    expect(await tree(fx.svc)).toEqual(before);
    expect(await readdir(fx.tmp)).toEqual([]);

    // The report's cell: the rerun reads the committed tree again, so it fails again.
    const second = await check(fx);
    expect(second.code).not.toBe(0);
    expect(await tree(fx.svc)).toEqual(before);
  });

  it('removes pkg/api when it was absent and codegen created it', async () => {
    const committed = Object.fromEntries(
      Object.entries(COMMITTED).filter(([file]) => !file.startsWith('pkg/')),
    );
    const fx = await fixture(
      `mkdir -p pkg/api && printf 'package api\\n' > pkg/api/api.gen.go`,
      committed,
    );
    const before = await tree(fx.svc);

    const run = await check(fx);

    expect(run.code).not.toBe(0);
    expect(run.output).toContain('pkg/api was absent');
    // The restore owns `pkg/api` only. A real service always has `pkg/` (its other packages live there), so the
    // empty `pkg/` this fixture's `mkdir -p` leaves is the one entry allowed to differ.
    const { 'pkg/': createdParent, ...after } = await tree(fx.svc);
    expect(createdParent).toBeDefined();
    expect(after).toEqual(before);
  });

  it('restores pkg/api and exits non-zero when codegen fails partway', async () => {
    const fx = await fixture(`
      printf 'package api\\n\\nvar Half' > pkg/api/api.gen.go
      mkdir -p pkg/api/nested && printf 'package nested\\n' > pkg/api/nested/partial.go
      echo started > "$MARKER"
      echo 'oapi-codegen: stand-in failure' >&2
      exit 3
    `);
    const before = await tree(fx.svc);

    const run = await check(fx);

    expect(await readFile(fx.marker, 'utf8')).toBe('started\n');
    expect(run.code).not.toBe(0);
    expect(run.output).toContain('oapi-codegen: stand-in failure');
    expect(run.output).toContain('make openapi-codegen failed');
    expect(await tree(fx.svc)).toEqual(before);
    expect(await readdir(fx.tmp)).toEqual([]);
  });

  it.each([
    { signal: 'SIGINT' as const, as: 'a terminal sends it on Ctrl-C' },
    { signal: 'SIGHUP' as const, as: 'a closed terminal or a dropped ssh session sends it' },
  ])(
    'restores pkg/api and removes its snapshot on a $signal to the process group, as $as',
    async ({ signal }) => {
      const fx = await fixture(`
      printf 'package api\\n\\nvar Changed = 1\\n' > pkg/api/api.gen.go
      printf 'package api\\n' > pkg/api/extra.gen.go
      echo started > "$MARKER"
      sleep 3
      printf 'package api\\n' > pkg/api/late.gen.go
    `);
      const before = await tree(fx.svc);

      const child = spawn('make', ['openapi-codegen-check'], {
        cwd: fx.svc,
        env: env(fx),
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
      const exited = new Promise<number | null>((resolve) =>
        child.on('exit', (code) => resolve(code)),
      );
      const deadline = Date.now() + 20_000;
      for (;;) {
        if (Date.now() > deadline) throw new Error(`the fixture codegen never started:\n${output}`);
        try {
          await readFile(fx.marker, 'utf8');
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      process.kill(-child.pid!, signal);
      const code = await exited;
      // make returns once its recipe shell has run the trap; give anything still alive the time to write.
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(code).not.toBe(0);
      expect(output).toContain('pkg/api is restored');
      expect(await tree(fx.svc)).toEqual(before);
      expect(await readdir(fx.tmp)).toEqual([]);
    },
  );
});
