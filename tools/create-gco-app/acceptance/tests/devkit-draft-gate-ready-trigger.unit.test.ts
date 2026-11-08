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
 * - a file is draft-gated when any scalar of its parsed document reads the draft flag;
 * - a reusable (`workflow_call` in `on`) is draft-gated when it is, or calls one that is;
 * - every file that is draft-gated or calls a draft-gated reusable must deliver
 *   `ready_for_review` on each pull-request trigger it has, alongside the default three.
 *
 * Leaf imports only (`harness/devkit-root.js`, `harness/reusable-contract.js`), never
 * `harness/index.js`: the barrel installs process signal handlers at import time.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { type Document, isMap, isNode, isScalar, isSeq, parseDocument, visit } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import { refFilename } from '../harness/reusable-contract.js';

const WORKFLOWS = path.join(DEVKIT_ROOT, '.github', 'workflows');
const WORKFLOW_TEMPLATES = path.join(
  DEVKIT_ROOT,
  'tools',
  'create-gco-app',
  'templates',
  '.github',
  'workflows',
);

const PR_TRIGGERS = new Set(['pull_request', 'pull_request_target']);
const REQUIRED_TYPES = ['opened', 'synchronize', 'reopened', 'ready_for_review'] as const;

/** One property access, `.name` or `['name']` / `["name"]`. */
const prop = (name: string): string => `\\s*(?:\\.\\s*${name}\\b|\\[\\s*['"]${name}['"]\\s*\\])`;

/**
 * `github.event.pull_request.draft`, case-insensitive as GitHub's context names are, with
 * dot or bracket access at every property.
 */
const DRAFT_READ = new RegExp(
  `\\bgithub${prop('event')}${prop('pull_request')}${prop('draft')}`,
  'i',
);

/** A `uses:` value naming a devkit-qualified or local reusable workflow. */
const WORKFLOW_REF = /^(?:galanov-and-co\/gco-devkit\/|\.\/)\.github\/workflows\//;

/**
 * Parse a workflow, Eta tags neutralised: a whole-line `<% … %>` is dropped and an inline
 * `<%= … %>` becomes a placeholder. Duplicate keys (both branches of an Eta `if`/`else`)
 * stay in the document as separate pairs.
 */
function parseWorkflow(text: string): Document {
  const yamlText = text
    .split('\n')
    .filter((line) => !/^\s*<%[^=]/.test(line))
    .join('\n')
    .replace(/<%=[\s\S]*?%>/g, 'eta');
  return parseDocument(yamlText, { uniqueKeys: false });
}

/**
 * Whether any scalar reads the draft flag, and the workflows any `uses:` pair names, from
 * the parsed document: comments never reach it, and key quoting, flow style and folding
 * are already resolved.
 */
function scan(doc: Document): { selfGated: boolean; calls: string[] } {
  let selfGated = false;
  const calls = new Set<string>();
  visit(doc, {
    Scalar(_, scalar) {
      if (DRAFT_READ.test(String(scalar.value))) selfGated = true;
    },
    Pair(_, pair) {
      if (!isScalar(pair.key) || pair.key.value !== 'uses' || !isScalar(pair.value)) return;
      const ref = String(pair.value.value).trim();
      if (WORKFLOW_REF.test(ref)) calls.add(refFilename(ref));
    },
  });
  return { selfGated, calls: [...calls] };
}

/**
 * Every event of every top-level `on` pair, in each form GitHub accepts (a string, a list,
 * a map), with its configuration. Duplicate keys each yield an entry.
 */
function triggers(doc: Document): { event: string; config: unknown }[] {
  const out: { event: string; config: unknown }[] = [];
  if (!isMap(doc.contents)) return out;
  for (const pair of doc.contents.items) {
    if (!isScalar(pair.key) || pair.key.value !== 'on') continue;
    const value = pair.value;
    if (isScalar(value)) {
      out.push({ event: String(value.value), config: undefined });
    } else if (isSeq(value)) {
      for (const item of value.items) {
        if (isScalar(item)) out.push({ event: String(item.value), config: undefined });
      }
    } else if (isMap(value)) {
      for (const p of value.items) {
        if (!isScalar(p.key)) continue;
        out.push({
          event: String(p.key.value),
          config: isNode(p.value) ? (p.value.toJS(doc) as unknown) : undefined,
        });
      }
    }
  }
  return out;
}

/** Each pull-request trigger whose types omit one of `REQUIRED_TYPES`, as a message. */
function readyProblems(doc: Document): string[] {
  const problems: string[] = [];
  for (const { event, config } of triggers(doc)) {
    if (!PR_TRIGGERS.has(event)) continue;
    const types =
      config && typeof config === 'object'
        ? (config as Record<string, unknown>)['types']
        : undefined;
    const list: unknown[] = typeof types === 'string' ? [types] : Array.isArray(types) ? types : [];
    const missing = REQUIRED_TYPES.filter((t) => !list.includes(t));
    if (missing.length > 0) problems.push(`${event} omits ${missing.join(', ')}`);
  }
  return problems;
}

interface Workflow {
  readonly rel: string;
  readonly name: string;
  readonly reusable: boolean;
  readonly selfGated: boolean;
  readonly calls: readonly string[];
  readonly doc: Document;
}

function analyze(rel: string, text: string): Workflow {
  const doc = parseWorkflow(text);
  return {
    rel,
    name: path.basename(rel).replace(/\.eta$/, ''),
    reusable: triggers(doc).some((t) => t.event === 'workflow_call'),
    ...scan(doc),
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

const gates = (text: string): boolean => scan(parseWorkflow(text)).selfGated;
const calls = (text: string): string[] => scan(parseWorkflow(text)).calls;
const GATED_REUSABLE = (on: string, gate: string): Workflow =>
  analyze(
    'gco-r.yml',
    `on: ${on}\njobs:\n  a:\n    if: ${gate}\n    runs-on: x\n    steps: [{ run: x }]\n`,
  );
const REF = 'galanov-and-co/gco-devkit/.github/workflows/gco-r.yml@v1';
const ALL_TYPES = `[${REQUIRED_TYPES.join(', ')}]`;

describe('draft gates — every pull-request trigger runs them once the PR is ready', () => {
  it('every draft-gated workflow and every caller of one delivers ready_for_review', async () => {
    const files = [
      ...(await readdir(WORKFLOWS)).map((f) => path.join(WORKFLOWS, f)),
      ...(await readdir(WORKFLOW_TEMPLATES, { recursive: true })).map((f) =>
        path.join(WORKFLOW_TEMPLATES, f),
      ),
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
      `"!github['event']['pull_request']['draft']"`,
      `"!github['event'].pull_request['draft']"`,
      `'!github.event["pull_request"].draft'`,
      '"!GitHub.Event.Pull_Request.Draft"',
      '${{ github.event.pull_request.draft == false }}',
      '>-\n  !github.event\n  .pull_request.draft',
    ]) {
      expect(gates(`if: ${gate}`), gate).toBe(true);
    }
    expect(gates('if: always() # github.event.pull_request.draft')).toBe(false);
    expect(gates('# skipped while github.event.pull_request.draft\nif: always()')).toBe(false);
    expect(gates('if: github.event.pull_request.drafted')).toBe(false);
    expect(gates(`if: "github.head_ref != 'a #b' && !github.event.pull_request.draft"`)).toBe(true);

    for (const on of [
      'workflow_call',
      '[workflow_call]',
      '[workflow_call, workflow_dispatch]',
      '{ workflow_call: {} }',
    ]) {
      expect(GATED_REUSABLE(on, '"!github.event.pull_request.draft"').reusable, on).toBe(true);
    }
  });

  it('finds a caller `uses:` in every form the parsed document resolves', () => {
    for (const jobs of [
      `jobs:\n  e2e:\n    uses: ${REF}`,
      `jobs:\n  e2e:\n          uses: ${REF}`,
      `jobs:\n  e2e:\n    uses: '${REF}'`,
      `jobs:\n  e2e:\n    "uses": ${REF}`,
      `jobs:\n  e2e:\n    uses: >-\n      ${REF}`,
      `jobs:\n  e2e:\n    uses: >- # a comment\n      ${REF}`,
      `jobs: { e2e: { uses: ${REF} } }`,
      'jobs:\n  e2e:\n    uses: ./.github/workflows/gco-r.yml',
    ]) {
      expect(calls(`on: pull_request\n${jobs}\n`), jobs).toEqual(['gco-r.yml']);
    }
    expect(calls(`jobs:\n  e2e:\n    runs-on: x\n    # uses: ${REF}\n`)).toEqual([]);
    expect(calls('jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v4\n')).toEqual([]);
  });

  it('requires all four types on every pull_request and pull_request_target key', () => {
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

    // Both branches of an Eta if/else: the first lacks the types, the last has them.
    const branches = [
      'on:',
      '<% if (it.a) { -%>',
      '  pull_request:',
      '    paths: [a]',
      '<% } else { -%>',
      '  pull_request:',
      `    types: ${ALL_TYPES}`,
      '<% } -%>',
    ].join('\n');
    expect(readyProblems(parseWorkflow(branches))).toEqual([
      'pull_request omits opened, synchronize, reopened, ready_for_review',
    ]);
  });

  it('flags a stranded caller, a transitive caller and a self-gated workflow, and passes fixed ones', () => {
    const reusable = GATED_REUSABLE(
      '[workflow_call]',
      `"!github['event']['pull_request']['draft']"`,
    );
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
      '    "uses": >- # the middle reusable',
      '      galanov-and-co/gco-devkit/.github/workflows/gco-m.yml@v1',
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
