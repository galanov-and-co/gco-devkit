/**
 * UNIT — a job skipped on a draft PR must get a run once the PR is ready.
 *
 * A job gated on `!github.event.pull_request.draft` reads the triggering event, which for a
 * reusable is the CALLER's. A `pull_request` (or `pull_request_target`) trigger that lists
 * no `types:` fires only on `opened`, `synchronize` and `reopened`, never on
 * `ready_for_review`. Under the draft-first flow (review, `gh pr ready`, merge) the gated job
 * then never runs on the PR unless a commit lands after it leaves draft, and a re-run cannot
 * help: it replays the draft payload. Measured on nightale#403, where the Full-Stack E2E was
 * skipped at draft and never started at ready.
 *
 * Everything is DERIVED, never listed by hand, from devkit's own `.github/workflows/*.yml`
 * plus every scaffold template under `templates/.github/workflows/`:
 * - a file is draft-gated when it reads the draft flag outside a comment;
 * - a reusable (`workflow_call` in `on`) is draft-gated when it is, or calls one that is;
 * - every file that is draft-gated or calls a draft-gated reusable must deliver
 *   `ready_for_review` on each pull-request trigger it has, alongside the default three.
 *
 * Leaf imports only (`harness/devkit-root.js`, `harness/reusable-contract.js`), never
 * `harness/index.js`: the barrel installs process signal handlers at import time.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import { asRecord, refFilename } from '../harness/reusable-contract.js';

const WORKFLOWS = path.join(DEVKIT_ROOT, '.github', 'workflows');
const WORKFLOW_TEMPLATES = path.join(
  DEVKIT_ROOT,
  'tools',
  'create-gco-app',
  'templates',
  '.github',
  'workflows',
);

const PR_TRIGGERS = ['pull_request', 'pull_request_target'] as const;
const REQUIRED_TYPES = ['opened', 'synchronize', 'reopened', 'ready_for_review'] as const;

/**
 * `github.event.pull_request.draft` in any spelling GitHub evaluates: context names are
 * case-insensitive, and each property may be dot or bracket access.
 */
const DRAFT_READ =
  /github\s*\.\s*event\s*(?:\.\s*pull_request|\[\s*['"]pull_request['"]\s*\])\s*(?:\.\s*draft\b|\[\s*['"]draft['"]\s*\])/i;

/** Whether a workflow's text reads the draft flag outside a `#` comment. */
function readsDraft(text: string): boolean {
  return text.split('\n').some((line) => DRAFT_READ.test(line.replace(/(^|\s)#.*$/, '$1')));
}

/** The events of `on` in each form GitHub accepts: a string, a list, or a map. */
function onEvents(doc: unknown): Map<string, unknown> {
  const on = asRecord(doc)?.['on'];
  if (typeof on === 'string') return new Map([[on, undefined]]);
  if (Array.isArray(on)) return new Map(on.map((e) => [String(e), undefined]));
  return new Map(Object.entries(asRecord(on) ?? {}));
}

/**
 * The workflow filenames a file `uses:`, devkit-qualified or local (`./.github/…`), at any
 * indent and as a plain, quoted or folded (`>-`, `|`) scalar. Read from text, not YAML: an
 * Eta `if`/`else` emits one job key twice.
 */
function calledWorkflows(text: string): string[] {
  const re =
    /^[ \t]*(?:-[ \t]+)?uses:[ \t]*(?:[>|][-+]?[ \t]*\r?\n[ \t]*)?['"]?((?:galanov-and-co\/gco-devkit\/|\.\/)\.github\/workflows\/[^\s'"]+)/gm;
  return [...text.matchAll(re)].map((m) => refFilename(m[1]!));
}

/**
 * Parse a workflow, Eta tags neutralised: a whole-line `<% … %>` is dropped and an inline
 * `<%= … %>` becomes a placeholder. Duplicate keys (from `if`/`else` branches) are allowed.
 */
function parseWorkflow(text: string): unknown {
  const yamlText = text
    .split('\n')
    .filter((line) => !/^\s*<%[^=]/.test(line))
    .join('\n')
    .replace(/<%=[\s\S]*?%>/g, 'eta');
  return parseYaml(yamlText, { uniqueKeys: false });
}

/** Each pull-request trigger whose types omit one of `REQUIRED_TYPES`, as a message. */
function readyProblems(doc: unknown): string[] {
  const events = onEvents(doc);
  const problems: string[] = [];
  for (const trigger of PR_TRIGGERS) {
    if (!events.has(trigger)) continue;
    const types = asRecord(events.get(trigger))?.['types'];
    const list: unknown[] = typeof types === 'string' ? [types] : Array.isArray(types) ? types : [];
    const missing = REQUIRED_TYPES.filter((t) => !list.includes(t));
    if (missing.length > 0) problems.push(`${trigger} omits ${missing.join(', ')}`);
  }
  return problems;
}

interface Workflow {
  readonly rel: string;
  readonly name: string;
  readonly reusable: boolean;
  readonly selfGated: boolean;
  readonly calls: readonly string[];
  readonly doc: unknown;
}

function analyze(rel: string, text: string): Workflow {
  const doc = parseWorkflow(text);
  return {
    rel,
    name: path.basename(rel).replace(/\.eta$/, ''),
    reusable: onEvents(doc).has('workflow_call'),
    selfGated: readsDraft(text),
    calls: [...new Set(calledWorkflows(text))],
    doc,
  };
}

/** Every file that is draft-gated or calls a draft-gated reusable, and why, if it strands the gate. */
function offenders(workflows: readonly Workflow[]): { gated: Set<string>; offenders: string[] } {
  const gated = new Set(workflows.filter((w) => w.reusable && w.selfGated).map((w) => w.name));
  for (let grew = true; grew;) {
    grew = false;
    for (const w of workflows) {
      if (w.reusable && !gated.has(w.name) && w.calls.some((c) => gated.has(c))) {
        gated.add(w.name);
        grew = true;
      }
    }
  }
  const found: string[] = [];
  for (const w of workflows) {
    const reasons = [
      ...(w.selfGated ? ['its own draft gate'] : []),
      ...w.calls.filter((c) => gated.has(c)),
    ];
    if (reasons.length === 0) continue;
    for (const p of readyProblems(w.doc)) found.push(`${w.rel}: ${p} (${reasons.join(', ')})`);
  }
  return { gated, offenders: found };
}

async function filesRecursively(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((e) =>
      e.isDirectory()
        ? filesRecursively(path.join(dir, e.name))
        : Promise.resolve([path.join(dir, e.name)]),
    ),
  );
  return nested.flat();
}

const CALLER = (on: string, uses: string): string =>
  ['on:', on, 'jobs:', '  e2e:', uses].join('\n');
const GATED_REUSABLE = (on: string, gate: string): Workflow =>
  analyze(
    'gco-r.yml',
    `on: ${on}\njobs:\n  a:\n    if: ${gate}\n    runs-on: x\n    steps: [{ run: x }]\n`,
  );
const DEVKIT_CALL = '    uses: galanov-and-co/gco-devkit/.github/workflows/gco-r.yml@v1';
const ALL_TYPES = `[${REQUIRED_TYPES.join(', ')}]`;

describe('draft gates — every pull-request trigger runs them once the PR is ready', () => {
  it('every draft-gated workflow and every caller of one delivers ready_for_review', async () => {
    const files = [
      ...(await readdir(WORKFLOWS)).map((f) => path.join(WORKFLOWS, f)),
      ...(await filesRecursively(WORKFLOW_TEMPLATES)),
    ].filter((f) => /\.ya?ml(?:\.eta)?$/.test(f));
    const workflows = await Promise.all(
      files.map(async (f) => analyze(path.relative(DEVKIT_ROOT, f), await readFile(f, 'utf-8'))),
    );

    const result = offenders(workflows);
    expect(
      result.gated.size,
      'no devkit reusable reads the draft flag — this test would be vacuous',
    ).toBeGreaterThan(0);
    expect(
      workflows.filter((w) => !w.reusable && w.calls.some((c) => result.gated.has(c))).length,
      'no caller of a draft-gated reusable found — this test would be vacuous',
    ).toBeGreaterThan(0);
    expect(
      result.offenders,
      'a pull-request trigger omits ready_for_review (or a default type), so these draft-skipped jobs never run once the PR leaves draft',
    ).toEqual([]);
  });

  it('finds a draft gate in every spelling and every `on` form, and ignores comments', () => {
    for (const gate of [
      '"!github.event.pull_request.draft"',
      `"!github.event['pull_request']['draft']"`,
      '"!github.event["pull_request"].draft"',
      '"!GitHub.Event.Pull_Request.Draft"',
      '${{ github.event.pull_request.draft == false }}',
    ]) {
      expect(readsDraft(`if: ${gate}`), gate).toBe(true);
    }
    expect(readsDraft('# skipped while github.event.pull_request.draft')).toBe(false);
    expect(readsDraft('if: github.event.pull_request.drafted')).toBe(false);

    for (const on of [
      'workflow_call',
      '[workflow_call]',
      '[workflow_call, workflow_dispatch]',
      '{ workflow_call: {} }',
    ]) {
      expect(GATED_REUSABLE(on, '"!github.event.pull_request.draft"').reusable, on).toBe(true);
    }
  });

  it('finds a caller `uses:` at any indent and as a folded scalar', () => {
    for (const uses of [
      DEVKIT_CALL,
      '      uses: galanov-and-co/gco-devkit/.github/workflows/gco-r.yml@v1',
      "    uses: 'galanov-and-co/gco-devkit/.github/workflows/gco-r.yml@v1'",
      '    uses: >-\n      galanov-and-co/gco-devkit/.github/workflows/gco-r.yml@v1',
      '    uses: ./.github/workflows/gco-r.yml',
    ]) {
      expect(calledWorkflows(CALLER('  pull_request:', uses)), uses).toEqual(['gco-r.yml']);
    }
  });

  it('requires all four types on pull_request and pull_request_target', () => {
    const problems = (on: string): string[] => readyProblems(parseWorkflow(`on:\n${on}\n`));
    expect(problems('  pull_request:\n    paths: [x]')).toEqual([
      'pull_request omits opened, synchronize, reopened, ready_for_review',
    ]);
    expect(problems('  pull_request:\n    types: [ready_for_review]')).toEqual([
      'pull_request omits opened, synchronize, reopened',
    ]);
    expect(problems('  pull_request_target:\n    types: [opened, synchronize, reopened]')).toEqual([
      'pull_request_target omits ready_for_review',
    ]);
    expect(readyProblems(parseWorkflow('on: [push, pull_request_target]'))).toEqual([
      'pull_request_target omits opened, synchronize, reopened, ready_for_review',
    ]);
    expect(readyProblems(parseWorkflow('on: pull_request'))).toHaveLength(1);
    expect(problems(`  pull_request:\n    types: ${ALL_TYPES}`)).toEqual([]);
    expect(problems('  push: {}')).toEqual([]);
  });

  it('flags a stranded caller, a transitive caller and a self-gated workflow, and passes fixed ones', () => {
    const reusable = GATED_REUSABLE('[workflow_call]', `"!github.event['pull_request']['draft']"`);
    const middle = analyze(
      'gco-m.yml',
      'on: { workflow_call: {} }\njobs:\n  m:\n    uses: ./.github/workflows/gco-r.yml\n',
    );
    const eta = [
      'on:',
      '  pull_request:',
      '    paths:',
      '<% for (const c of it.components) { -%>',
      "      - '<%= c.path %>/**'",
      '<% } -%>',
      'jobs:',
      '  e2e:',
      '      uses: >-',
      '        galanov-and-co/gco-devkit/.github/workflows/gco-m.yml@v1',
    ].join('\n');
    const selfGated =
      'on:\n  pull_request_target: {}\njobs:\n  a:\n    if: "!GitHub.Event.Pull_Request.Draft"\n';
    const comment =
      'on: pull_request\njobs:\n  a:\n    # not gated on github.event.pull_request.draft\n    runs-on: x\n';

    const stranded = offenders([
      reusable,
      middle,
      analyze('templates/x/ci.yml.eta', eta),
      analyze('templates/x/own.yml', selfGated),
      analyze('templates/x/comment.yml', comment),
    ]);
    expect([...stranded.gated].sort()).toEqual(['gco-m.yml', 'gco-r.yml']);
    expect(stranded.offenders).toEqual([
      'templates/x/ci.yml.eta: pull_request omits opened, synchronize, reopened, ready_for_review (gco-m.yml)',
      'templates/x/own.yml: pull_request_target omits opened, synchronize, reopened, ready_for_review (its own draft gate)',
    ]);

    const fixed = offenders([
      reusable,
      middle,
      analyze(
        'templates/x/ci.yml.eta',
        eta.replace('    paths:', `    types: ${ALL_TYPES}\n    paths:`),
      ),
      analyze('templates/x/own.yml', selfGated.replace('{}', `{ types: ${ALL_TYPES} }`)),
    ]);
    expect(fixed.offenders).toEqual([]);
  });
});
