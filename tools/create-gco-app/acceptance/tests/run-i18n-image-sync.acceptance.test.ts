/**
 * run — each website and Worker image's `gco-i18n sync` succeeds on its own build context (decisions.md PD-114),
 * without Docker.
 *
 * The image copies the root manifests, `.gco.spec.json`, `i18n/` and its own component, never a sibling's
 * `package.json`, and a plain `sync` there refuses every web or Worker sibling it cannot version-check. Phase 11's
 * first full run found that only by building the 12 images. This file rebuilds each image's context instead: it reads
 * the rendered Dockerfile, copies what its COPY lines name up to the stage that syncs, links the shared scaffold's
 * install in place of the image's, and runs that stage's sync command.
 *
 * - Positive: the image's own sync exits 0 and writes the component's catalogs.
 * - Control: a plain `gco-i18n sync` on the same context is refused, naming an absent sibling, so the context is
 *   the image's and not the whole checkout.
 * - Scope: the run writes nothing outside the component but `i18n/`, the product-level files.
 * - A Worker without `"i18n": true` has no `i18n:sync` script: its image's `--if-present` step is a no-op and writes
 *   nothing.
 */

import { cp, glob, mkdir, readFile, readdir, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  loadSharedScaffolds,
  makeScenarioDir,
  requireTier,
  runCommand,
  Tier,
  type GeneratedScaffold,
} from '../harness/index.js';

const gate = requireTier(Tier.Run);

interface Instruction {
  op: string;
  args: string;
}

/** The instructions of `stage` and every stage it is built `FROM`, in build order, line continuations joined. */
function stageInstructions(dockerfile: string, stage: string): Instruction[] {
  const stages = new Map<string, { from: string; body: Instruction[] }>();
  let current: Instruction[] | undefined;
  for (const line of dockerfile.replace(/\\\n\s*/g, ' ').split('\n')) {
    const match = /^([A-Z]+)\s+(.*)$/.exec(line.trim());
    if (!match || line.trim().startsWith('#')) continue;
    const [, op, args] = match as unknown as [string, string, string];
    if (op === 'FROM') {
      const from = /^(\S+)\s+AS\s+(\S+)$/i.exec(args);
      current = [];
      if (from) stages.set(from[2]!, { from: from[1]!, body: current });
      continue;
    }
    current?.push({ op, args });
  }
  const chain: Instruction[][] = [];
  for (let name: string | undefined = stage; name !== undefined && stages.has(name); ) {
    const found: { from: string; body: Instruction[] } = stages.get(name)!;
    chain.unshift(found.body);
    name = found.from;
  }
  if (chain.length === 0) throw new Error(`no stage ${stage}`);
  return chain.flat();
}

/** Every file under `dir` relative to it, `node_modules` skipped, with its mtime. */
async function snapshot(dir: string, at = ''): Promise<Map<string, number>> {
  const files = new Map<string, number>();
  for (const entry of await readdir(path.join(dir, at), { withFileTypes: true })) {
    const rel = path.join(at, entry.name);
    if (entry.name === 'node_modules') continue;
    if (entry.isDirectory()) for (const [file, time] of await snapshot(dir, rel)) files.set(file, time);
    else if (entry.isFile()) files.set(rel, (await stat(path.join(dir, rel))).mtimeMs);
  }
  return files;
}

interface ImageSync {
  context: string;
  command: string;
  exitCode: number;
  output: string;
  /** Files the sync created or rewrote, relative to the context. */
  written: string[];
}

/**
 * Rebuild `componentPath`'s image context from its Dockerfile and run the first `RUN` that calls sync, or `plain`
 * instead of it, from the `WORKDIR` it would run in.
 */
async function imageSync(
  project: string,
  componentPath: string,
  plain?: (app: string) => string,
): Promise<ImageSync> {
  const dockerfile = await readFile(path.join(project, componentPath, 'Dockerfile'), 'utf-8');
  const stage = /^FROM\s+\S+\s+AS\s+(\S+)$/gim;
  const stages = [...dockerfile.matchAll(stage)].map((match) => match[1]!);
  const syncStage = stages.find((name) =>
    stageInstructions(dockerfile, name).some((step) => step.op === 'RUN' && /\bi18n:sync\b|gco-i18n sync/.test(step.args)),
  );
  if (syncStage === undefined) throw new Error(`${componentPath}/Dockerfile runs no sync`);

  // A copy of a scaffold lives in the suite base (gco-devkit#536).
  const context = await makeScenarioDir('image-context');
  const app = path.join(context, 'app');
  await mkdir(app);
  let workdir = app;
  let command: string | undefined;
  for (const { op, args } of stageInstructions(dockerfile, syncStage)) {
    if (op === 'WORKDIR') workdir = path.join(app, path.relative('/app', path.resolve('/app', args)));
    if (op === 'COPY' && !args.startsWith('--from')) {
      const parts = args.split(/\s+/);
      const dest = parts.at(-1)!;
      // A wildcard source copies what it matches, and nothing when it matches nothing, as BuildKit does.
      const sources: string[] = [];
      for (const source of parts.slice(0, -1)) {
        if (!source.includes('*')) sources.push(source);
        else for await (const match of glob(source, { cwd: project })) sources.push(match);
      }
      for (const source of sources) {
        const from = path.join(project, source);
        const isDir = (await stat(from)).isDirectory();
        const to = path.join(workdir, dest, isDir || !dest.endsWith('/') ? '' : path.basename(source));
        await cp(from, to, {
          recursive: true,
          // `node_modules/` is `.dockerignore`d. The compiled catalogs are gitignored, so a CI checkout has none:
          // leaving them out makes the sync build them.
          filter: (file) => !file.split(path.sep).some((part) => part === 'node_modules' || part === '_i18n'),
        });
      }
    }
    if (op === 'RUN' && /\bi18n:sync\b|gco-i18n sync/.test(args)) {
      command = plain?.(app) ?? args.replaceAll('/app', app);
      break;
    }
  }
  // The image's install, in place: the shared scaffold's root and component installs.
  await symlink(path.join(project, 'node_modules'), path.join(app, 'node_modules'));
  await symlink(path.join(project, componentPath, 'node_modules'), path.join(app, componentPath, 'node_modules'));

  const before = await snapshot(app);
  const result = await runCommand('sh', ['-c', command!], { cwd: workdir, timeout: 5 * 60_000 });
  const after = await snapshot(app);
  const written = [...after].filter(([file, time]) => before.get(file) !== time).map(([file]) => file);
  return { context, command: command!, exitCode: result.exitCode, output: result.output, written };
}

describe('run — each image syncs its component alone, on its own build context [run]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = (await loadSharedScaffolds()).fullMultiStack;
  });

  it.skipIf(gate.skip)(`every website and Worker image (${gate.reason})`, async () => {
    const spec = JSON.parse(await readFile(path.join(scaffold.projectDir, '.gco.spec.json'), 'utf-8')) as {
      components: { type: string; name: string; path: string; i18n?: boolean }[];
    };
    const images = spec.components.filter((c) => c.type === 'website' || c.type === 'worker');
    const syncs = (c: (typeof images)[number]): boolean => c.type === 'website' || c.i18n === true;
    // Two websites and a localized Worker: a sibling that syncs is what a plain sync refuses. The other Worker
    // carries no i18n, and its image syncs nothing.
    expect(images.filter((c) => c.type === 'website').length).toBe(2);
    expect(images.filter((c) => c.type === 'worker' && c.i18n === true).length).toBe(1);
    expect(images.filter((c) => c.type === 'worker' && c.i18n !== true).length).toBe(1);

    for (const component of images) {
      const label = `${component.path} image`;
      const run = await imageSync(scaffold.projectDir, component.path);
      if (!syncs(component)) {
        try {
          expect(run.exitCode, `${label}: ${run.command}\n${run.output.slice(-3000)}`).toBe(0);
          expect(run.written, `${label}: a Worker without "i18n": true synced`).toEqual([]);
        } finally {
          await cleanupDir(run.context);
        }
        continue;
      }
      try {
        expect(run.exitCode, `${label}: ${run.command}\n${run.output.slice(-3000)}`).toBe(0);
        const own = run.written.filter((file) => file.startsWith(`${component.path}${path.sep}`));
        expect(own, `${label}: the compiled English catalog`).toContain(
          path.join(component.path, 'public', '_i18n', 'en.json'),
        );
        const outside = run.written.filter((file) => !file.startsWith(`${component.path}${path.sep}`) && !file.startsWith(`i18n${path.sep}`));
        expect(outside, `${label}: wrote outside the component and i18n/`).toEqual([]);
      } finally {
        await cleanupDir(run.context);
      }

      // The control: the same context refuses a plain sync, naming a sibling the image does not hold.
      const control = await imageSync(
        scaffold.projectDir,
        component.path,
        (app) => `pnpm --dir ${path.join(app, component.path)} exec gco-i18n sync --root ${app}`,
      );
      try {
        expect(control.exitCode, `${label}: a plain sync passed:\n${control.output.slice(-3000)}`).toBe(1);
        const siblings = images.filter((c) => syncs(c) && c.path !== component.path);
        expect(
          siblings.some((sibling) => control.output.includes(`${sibling.path}/package.json`)),
          `${label}: the refusal names a syncing sibling:\n${control.output.slice(-3000)}`,
        ).toBe(true);
        expect(control.written, `${label}: a refused sync wrote files`).toEqual([]);
      } finally {
        await cleanupDir(control.context);
      }
    }
  }, 30 * 60_000);
});
