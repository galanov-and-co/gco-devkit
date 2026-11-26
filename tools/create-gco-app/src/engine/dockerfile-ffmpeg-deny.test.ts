/**
 * Every product image denies ffmpeg-static's build before it installs. pnpm installs the
 * workspace root's devDependencies under any `--filter`, so each image's install would
 * otherwise run the postinstall of ffmpeg-static (brought by the root's dev-only
 * capture-animation), which downloads a binary from GitHub releases that no image uses.
 *
 * The deny is conditional: `add` can render these Dockerfiles into a workspace that never
 * mentions ffmpeg-static (one scaffolded before the entry existed, or created by
 * `readOrCreateWorkspaceDoc`), and that build has nothing to deny. Any other mention fails.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { renderTemplate } from './template.js';
import { fixtureContext } from './template-fixture.js';
import type { TemplateContext } from './template.js';

const TEMPLATES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../templates');
const HOST_LINE = '  ffmpeg-static: true';
const DENIED_LINE = '  ffmpeg-static: false';

const DOCKERFILES: readonly [string, TemplateContext][] = [
  ['components/website/Dockerfile.eta', { ...fixtureContext, componentName: 'main', componentPath: 'website/main' }],
  ['components/worker/base/Dockerfile.eta', fixtureContext],
  ['databases/postgres/Dockerfile.eta', { ...fixtureContext, dbName: 'core', dbPath: 'server/postgres/core', schemaName: 'public' }],
  ['databases/d1/Dockerfile.eta', { ...fixtureContext, dbName: 'main', dbPath: 'edge/d1/main', schemaName: 'public' }],
];

/** The Dockerfile's instructions, continuation lines joined. */
function instructions(dockerfile: string): string[] {
  return dockerfile.replace(/\s*\\\n\s*/g, ' ').split('\n').map((line) => line.trim());
}

const isDeny = (line: string): boolean => line.startsWith('RUN ') && line.includes(`grep -qx '${DENIED_LINE}' pnpm-workspace.yaml`);

interface InstallStep {
  stage: string;
  denied: boolean;
}

/** Walk the instructions, carrying "denied" from a stage into each `FROM <stage>` built on it. */
function installSteps(dockerfile: string): InstallStep[] {
  const deniedByStage = new Map<string, boolean>();
  const steps: InstallStep[] = [];
  let stage = '';
  let denied = false;
  let workspaceCopied = false;
  for (const line of instructions(dockerfile)) {
    const from = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    if (from) {
      if (stage) deniedByStage.set(stage, denied);
      denied = deniedByStage.get(from[1]!) ?? false;
      workspaceCopied = denied;
      stage = from[2] ?? from[1]!;
      continue;
    }
    if (/^COPY\b.*\bpnpm-workspace\.yaml\b/.test(line)) workspaceCopied = true;
    if (isDeny(line)) {
      expect(workspaceCopied, `${stage}: the deny runs before pnpm-workspace.yaml is copied`).toBe(true);
      denied = true;
    }
    if (/^RUN\b.*\bpnpm install\b/.test(line)) steps.push({ stage, denied });
  }
  return steps;
}

const renderedWorkspace = (): Promise<string> =>
  renderTemplate(path.join(TEMPLATES_DIR, 'root/pnpm-workspace.yaml.eta'), fixtureContext);

describe('product images deny ffmpeg-static before installing', () => {
  it('renders the exact host line the deny rewrites', async () => {
    expect((await renderedWorkspace()).split('\n')).toContain(HOST_LINE);
  });

  it.each(DOCKERFILES)('%s carries the deny into every install', async (template, context) => {
    const steps = installSteps(await renderTemplate(path.join(TEMPLATES_DIR, template), context));
    expect(steps.length, `${template} has no pnpm install`).toBeGreaterThan(0);
    for (const step of steps) expect(step.denied, `${template}: install in stage ${step.stage}`).toBe(true);
  });
});

describe.each(DOCKERFILES)('the deny step of %s, run against a workspace file', (template, context) => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** Run this Dockerfile's own deny command on `workspace`; report the exit and the file after. */
  async function runDeny(workspace: string): Promise<{ ok: boolean; after: string }> {
    const deny = instructions(await renderTemplate(path.join(TEMPLATES_DIR, template), context)).find(isDeny);
    expect(deny, `${template} has no deny step`).toBeDefined();
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ffmpeg-deny-'));
    dirs.push(dir);
    const file = path.join(dir, 'pnpm-workspace.yaml');
    writeFileSync(file, workspace);
    let ok = true;
    try {
      execFileSync('sh', ['-c', deny!.slice('RUN '.length)], { cwd: dir, stdio: 'pipe' });
    } catch {
      ok = false;
    }
    return { ok, after: readFileSync(file, 'utf-8') };
  }

  it('denies the template entry and changes nothing else', async () => {
    const workspace = await renderedWorkspace();
    const { ok, after } = await runDeny(workspace);
    expect(ok).toBe(true);
    expect(after).toBe(workspace.replace(`\n${HOST_LINE}\n`, `\n${DENIED_LINE}\n`));
  });

  it('leaves a workspace that never mentions ffmpeg-static untouched', async () => {
    const workspace = 'packages:\n  - e2e\n\nallowBuilds:\n  esbuild: true\n';
    expect(await runDeny(workspace)).toEqual({ ok: true, after: workspace });
  });

  it.each([
    ['a 4-space indent', 'allowBuilds:\n    ffmpeg-static: true\n'],
    ['a quoted key', "allowBuilds:\n  'ffmpeg-static': true\n"],
    ['a quoted value', "allowBuilds:\n  ffmpeg-static: 'true'\n"],
    ['the list form', 'onlyBuiltDependencies:\n  - ffmpeg-static\n'],
    ['a versioned key', 'allowBuilds:\n  ffmpeg-static@5.3.0: true\n'],
    ['a flow map', 'allowBuilds: { ffmpeg-static: true }\n'],
    ['a trailing comment', 'allowBuilds:\n  ffmpeg-static: true # capture-animation\n'],
    ['CRLF line endings', 'allowBuilds:\r\n  ffmpeg-static: true\r\n'],
    ['a second mention beside the template line', `allowBuilds:\n${HOST_LINE}\ncatalog:\n  ffmpeg-static: ^5.3.0\n`],
  ])('fails on %s', async (_form, workspace) => {
    expect((await runDeny(workspace)).ok).toBe(false);
  });
});
