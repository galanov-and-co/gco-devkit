/**
 * UNIT — a hosted acceptance job frees the runner's disk before it runs a file that needs more than a stock hosted
 * runner has free.
 *
 * A stock GitHub-hosted runner has 6–9 GB free on `/`. A file that calls `reserveImageFile` refuses to start a Docker
 * build under its need, and `run-mobile-hermes-export` used 5.7 GiB at its peak (run 44104376339), more than 3 GB,
 * half the low end. Either needs the `Free the hosted disk` step, which deletes the preinstalled .NET, Android and GHC
 * SDKs, before the step that runs it, with no key but `name` and `run`. A file is disk-checked when its own source calls `reserveImageFile(`, comments
 * aside, so a new caller needs no edit here. A hosted job is one whose `runs-on` is a literal label: a fleet job's
 * `runs-on` is the `vars.GCO_RUNNER` expression, and the fleet's disk is the runner-class contract's concern.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process signal handlers.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseYamlDocument } from '../harness/continue-on-error.js';
import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';

const WORKFLOWS = ['.github/workflows/devkit-ci.yml', '.github/workflows/devkit-acceptance-nightly.yml'];
const FREE_STEP = 'Free the hosted disk';
const FREE_RUN = [
  'df -h /',
  'sudo rm -rf /usr/share/dotnet /usr/local/lib/android /opt/ghc /usr/local/.ghcup',
  'df -h /',
  '',
].join('\n');
/** Files that need the step by measurement rather than by a `reserveImageFile` call, each with its figure. */
const MEASURED: Readonly<Record<string, string>> = {
  'acceptance/tests/run-mobile-hermes-export.acceptance.test.ts':
    '5.7 GiB peak use on a hosted runner (run 44104376339, job 134112630168)',
};
const FILE_RE = /acceptance\/tests\/[A-Za-z0-9._-]+\.acceptance\.test\.ts/g;
const SUITE_RUN_RE = /test:acceptance:(?:shared|private)\b/;

interface Step {
  name?: unknown;
  run?: unknown;
  if?: unknown;
  'continue-on-error'?: unknown;
}
interface Job {
  'runs-on'?: unknown;
  steps?: Step[];
}

function jobsOf(doc: unknown): Record<string, Job> {
  return (doc as { jobs?: Record<string, Job> }).jobs ?? {};
}

/** True when `source` calls `reserveImageFile(` outside a comment. */
export function callsReserveImageFile(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  return /\breserveImageFile\s*\(/.test(code);
}

/** The acceptance files a job's steps name, each with the index of the first step that names it. */
function filesRun(job: Job): Map<string, number> {
  const files = new Map<string, number>();
  (job.steps ?? []).forEach((step, i) => {
    if (typeof step.run !== 'string') return;
    for (const m of step.run.matchAll(FILE_RE)) if (!files.has(m[0])) files.set(m[0], i);
  });
  return files;
}

/**
 * Every hosted acceptance job in `doc` that runs a disk-checked or measured file without the pinned free step before
 * it, or runs suite files it does not name. `sourceOf` returns a file's source, relative to create-gco-app.
 */
export function hostedDiskProblems(
  workflow: string,
  doc: unknown,
  sourceOf: (file: string) => string,
): string[] {
  const problems: string[] = [];
  for (const [id, job] of Object.entries(jobsOf(doc))) {
    const runsOn = job['runs-on'];
    if (typeof runsOn !== 'string' || runsOn.includes('${{') || runsOn.includes('self-hosted')) continue;
    const steps = job.steps ?? [];
    const files = filesRun(job);
    steps.forEach((step, i) => {
      if (typeof step.run === 'string' && SUITE_RUN_RE.test(step.run) && ![...files.values()].includes(i))
        problems.push(`${workflow}#${id} step ${i} runs acceptance files it does not name`);
    });
    for (const [file, at] of files) {
      const need = MEASURED[file] ?? (callsReserveImageFile(sourceOf(file)) ? 'it calls reserveImageFile' : undefined);
      if (need === undefined) continue;
      const free = steps.findIndex((s) => s.name === FREE_STEP);
      if (free === -1) problems.push(`${workflow}#${id} runs ${file} (${need}) with no "${FREE_STEP}" step`);
      else if (free > at) problems.push(`${workflow}#${id} frees the disk after the step that runs ${file}`);
      else if (steps[free]!.run !== FREE_RUN)
        problems.push(`${workflow}#${id} step "${FREE_STEP}" does not run the pinned commands`);
      else {
        // `if: false` or `continue-on-error: true` would switch the step off with the contract green.
        const extra = Object.keys(steps[free]!).filter((k) => k !== 'name' && k !== 'run');
        if (extra.length > 0) problems.push(`${workflow}#${id} step "${FREE_STEP}" sets ${extra.join(', ')}`);
      }
    }
  }
  return problems;
}

async function sources(docs: unknown[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const doc of docs)
    for (const job of Object.values(jobsOf(doc)))
      for (const file of filesRun(job).keys())
        if (!map.has(file)) map.set(file, await readFile(path.join(PACKAGE_ROOT, file), 'utf8'));
  return map;
}

describe('hosted acceptance jobs free the disk before a disk-checked file', () => {
  it('the real workflows free it wherever a hosted job needs it', async () => {
    const docs = await Promise.all(
      WORKFLOWS.map(async (w) => parseYamlDocument(await readFile(path.join(DEVKIT_ROOT, w), 'utf8'))),
    );
    const src = await sources(docs);
    // The workflows run the measured file, so the pin is not vacuous.
    expect([...src.keys()]).toEqual(expect.arrayContaining(Object.keys(MEASURED)));
    const problems = WORKFLOWS.flatMap((w, i) => hostedDiskProblems(w, docs[i], (f) => src.get(f)!));
    expect(problems).toEqual([]);

    // The visual file is found by its own source, not by a list.
    const visual = 'acceptance/tests/run-frontend-visual.acceptance.test.ts';
    expect(callsReserveImageFile(src.get(visual)!)).toBe(true);

    // Negative controls on the real jobs: without its free step, each hosted job is named in each workflow.
    const hermes = Object.keys(MEASURED)[0]!;
    const cases = [
      ['acceptance-visual', `runs ${visual} (it calls reserveImageFile)`],
      ['acceptance-hermes', `runs ${hermes} (${MEASURED[hermes]})`],
    ] as const;
    WORKFLOWS.forEach((w, i) => {
      for (const [id, what] of cases) {
        const doc = structuredClone(docs[i]) as { jobs: Record<string, Job> };
        const job = doc.jobs[id]!;
        job.steps = job.steps!.filter((s) => s.name !== FREE_STEP);
        expect(hostedDiskProblems(w, doc, (f) => src.get(f)!)).toEqual([
          `${w}#${id} ${what} with no "${FREE_STEP}" step`,
        ]);
        // The review's M6: the step kept but switched off.
        const off = structuredClone(docs[i]) as { jobs: Record<string, Job> };
        off.jobs[id]!.steps!.find((s) => s.name === FREE_STEP)!.if = false;
        expect(hostedDiskProblems(w, off, (f) => src.get(f)!)).toEqual([`${w}#${id} step "${FREE_STEP}" sets if`]);
      }
    });
  });

  it('reads the call from source: the fleet callers are found, a comment is not a call', async () => {
    const e2e = await readFile(path.join(PACKAGE_ROOT, 'acceptance/tests/run-e2e-checks.acceptance.test.ts'), 'utf8');
    expect(callsReserveImageFile(e2e)).toBe(true);
    expect(callsReserveImageFile('// reserveImageFile();\n/* reserveImageFile() */\n')).toBe(false);
    expect(callsReserveImageFile('const u = "http://x"; await reserveImageFile({ needGb: 8 });')).toBe(true);
    expect(callsReserveImageFile("import { reserveImageFile } from '../harness/index.js';")).toBe(false);
  });

  it('negative controls: each break is named', () => {
    const run = (file: string) => ({ name: 'Run', run: `pnpm -C tools/create-gco-app test:acceptance:shared ${file}` });
    const free = { name: FREE_STEP, run: FREE_RUN };
    const checked = 'acceptance/tests/run-disk.acceptance.test.ts';
    const plain = 'acceptance/tests/run-plain.acceptance.test.ts';
    const hermes = Object.keys(MEASURED)[0]!;
    const src = (f: string) => (f === checked ? 'await reserveImageFile({ needGb: 8 });' : '// reserveImageFile()');
    const wf = (steps: Step[], runsOn: unknown = 'ubuntu-latest') => ({ jobs: { j: { 'runs-on': runsOn, steps } } });
    const p = (steps: Step[], runsOn?: unknown) => hostedDiskProblems('w.yml', wf(steps, runsOn), src);

    expect(p([free, run(checked)])).toEqual([]);
    expect(p([run(plain)])).toEqual([]);
    expect(p([run(checked)], "${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}")).toEqual([]);
    expect(p([run(checked)])).toEqual([
      `w.yml#j runs ${checked} (it calls reserveImageFile) with no "${FREE_STEP}" step`,
    ]);
    expect(p([run(hermes)])).toEqual([`w.yml#j runs ${hermes} (${MEASURED[hermes]}) with no "${FREE_STEP}" step`]);
    expect(p([run(checked), free])).toEqual([`w.yml#j frees the disk after the step that runs ${checked}`]);
    expect(p([{ name: FREE_STEP, run: 'df -h /\n' }, run(checked)])).toEqual([
      `w.yml#j step "${FREE_STEP}" does not run the pinned commands`,
    ]);
    expect(p([{ ...free, if: 'false' }, run(checked)])).toEqual([`w.yml#j step "${FREE_STEP}" sets if`]);
    expect(p([{ ...free, 'continue-on-error': true }, run(checked)])).toEqual([
      `w.yml#j step "${FREE_STEP}" sets continue-on-error`,
    ]);
    expect(p([free, { name: 'Run', run: 'pnpm -C tools/create-gco-app test:acceptance:shared "${files[@]}"' }])).toEqual(
      ['w.yml#j step 1 runs acceptance files it does not name'],
    );
  });
});
