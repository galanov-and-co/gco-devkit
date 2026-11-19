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
 * Templates are Eta. A line that is wholly one control tag (up to one `%>`) is dropped. Every
 * output tag is replaced by a placeholder naming its line, and the parsed document, with
 * aliases resolved, refuses a placeholder in any key or any `uses:` value, and a line that is
 * wholly one output tag outside a block scalar of a document that parses cleanly. A tag's
 * rendered text is not checked. The one exception is `release.yml.eta`'s two mark slots,
 * whose render data is a fixed comment line (`src/generated/marks.ts`): each is read as the
 * line it renders. A backstop fails any template whose raw text names a
 * draft-gated reusable but does not parse as calling it.
 *
 * Leaf imports only (`harness/devkit-root.js`, `harness/reusable-contract.js`,
 * `src/generated/marks.js`), never
 * `harness/index.js`: the barrel installs process signal handlers at import time.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  type Document,
  isAlias,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  visit,
} from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import { refFilename } from '../harness/reusable-contract.js';
import { RELEASE_BEGIN_MARK, RELEASE_END_MARK } from '../../src/generated/marks.js';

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
 * A line that is wholly one Eta control tag: `<%`, an optional `-`/`_` trim marker and
 * whitespace, then anything but `=` (output) or `~` (raw output), up to one `%>`.
 */
const CONTROL_LINE = /^\s*<%(?![-_]?\s*[=~])(?:(?!%>)[\s\S])*%>\s*$/;

/** An Eta output tag, `=` (output) or `~` (raw output) after an optional trim marker and whitespace, up to one `%>`. */
const OUTPUT_TAG = /<%[-_]?\s*[=~](?:(?!%>)[\s\S])*%>/g;

/** A line that is wholly one Eta output tag. */
const OUTPUT_LINE = /^\s*<%[-_]?\s*[=~](?:(?!%>)[\s\S])*%>\s*$/;

/**
 * The placeholder prefix; `ZetaL12x` stands for an output tag on source line 12. No YAML
 * escape can take a `Z`, as a letter or as a hex digit.
 */
const PLACEHOLDER_PREFIX = 'ZetaL';
const PLACEHOLDER = new RegExp(`${PLACEHOLDER_PREFIX}(\\d+)x`, 'g');

/** `release.yml.eta`'s mark slots, each with the comment line `workflows.ts` renders into it. */
const MARK_SLOTS = new Map([
  ['<%= it.releaseMarks.begin %>', RELEASE_BEGIN_MARK],
  ['<%= it.releaseMarks.end %>', RELEASE_END_MARK],
]);

/** A node, or the node an alias names. */
const resolved = (doc: Document, node: unknown): unknown =>
  isAlias(node) ? node.resolve(doc) : node;

/** The source lines of every placeholder in a node and everything under it, aliases resolved. */
function placeholderLines(doc: Document, node: unknown, seen = new Set<unknown>()): number[] {
  const target = resolved(doc, node);
  if (seen.has(target)) return [];
  seen.add(target);
  if (isScalar(target)) {
    return [...String(target.value).matchAll(PLACEHOLDER)].map((m) => Number(m[1]));
  }
  if (isPair(target)) {
    return [
      ...placeholderLines(doc, target.key, seen),
      ...placeholderLines(doc, target.value, seen),
    ];
  }
  if (isMap(target) || isSeq(target)) {
    return target.items.flatMap((item: unknown) => placeholderLines(doc, item, seen));
  }
  return [];
}

const isUsesKey = (doc: Document, key: unknown): boolean => {
  const k = resolved(doc, key);
  return isScalar(k) && k.value === 'uses';
};

/**
 * Parse a workflow template into a YAML document, Eta tags handled as the header says.
 * Throws `unsupported Eta tag on line N: <source line>` for the first tag it refuses.
 * Duplicate keys stay as separate pairs under `uniqueKeys: false`.
 */
function parseWorkflow(text: string): Document {
  const source = text.split('\n').map((line) => MARK_SLOTS.get(line) ?? line);
  const refuse = (n: number): never => {
    throw new Error(`unsupported Eta tag on line ${String(n)}: ${(source[n - 1] ?? '').trim()}`);
  };
  const collision = source.findIndex((line) => line.includes(PLACEHOLDER_PREFIX));
  if (collision >= 0) {
    throw new Error(
      `placeholder prefix ${PLACEHOLDER_PREFIX} on line ${String(collision + 1)}: ${source[collision]?.trim() ?? ''}`,
    );
  }
  const wholeLineTags: number[] = [];
  const yamlText = source
    .flatMap((line, i) => {
      const n = i + 1;
      if (CONTROL_LINE.test(line)) return [];
      if (OUTPUT_LINE.test(line)) wholeLineTags.push(n);
      const out = line.replace(OUTPUT_TAG, `${PLACEHOLDER_PREFIX}${String(n)}x`);
      if (out.includes('<%') || out.includes('%>')) refuse(n);
      return [out];
    })
    .join('\n');
  const doc = parseDocument(yamlText, { uniqueKeys: false });

  const refused = new Set<number>();
  const inBlockScalar = new Set<number>();
  visit(doc, {
    Pair(_, pair) {
      for (const n of placeholderLines(doc, pair.key)) refused.add(n);
      if (isUsesKey(doc, pair.key)) {
        for (const n of placeholderLines(doc, pair.value)) refused.add(n);
      }
    },
    Scalar(_, scalar) {
      if (scalar.type !== 'BLOCK_LITERAL' && scalar.type !== 'BLOCK_FOLDED') return;
      for (const n of placeholderLines(doc, scalar)) inBlockScalar.add(n);
    },
  });
  for (const n of wholeLineTags) {
    if (doc.errors.length > 0 || !inBlockScalar.has(n)) refused.add(n);
  }
  if (refused.size > 0) refuse(Math.min(...refused));
  return doc;
}

/**
 * Whether any scalar of the parsed document reads the draft flag, and the reusable
 * workflows its `uses:` pairs name, aliases resolved.
 */
function scan(doc: Document): { selfGated: boolean; calls: string[] } {
  let selfGated = false;
  const calls = new Set<string>();
  visit(doc, {
    Scalar(_, scalar) {
      if (DRAFT_READ.test(String(scalar.value))) selfGated = true;
    },
    Pair(_, pair) {
      const value = resolved(doc, pair.value);
      if (!isUsesKey(doc, pair.key) || !isScalar(value)) return;
      const ref = String(value.value).trim();
      if (WORKFLOW_REF.test(ref)) calls.add(refFilename(ref));
    },
  });
  return { selfGated, calls: [...calls] };
}

/**
 * Every event of every top-level `on` pair, in each form GitHub accepts (a string, a list,
 * a map), with its value node. Duplicate keys each yield an entry.
 */
function triggers(doc: Document): { event: string; node: unknown }[] {
  const out: { event: string; node: unknown }[] = [];
  if (!isMap(doc.contents)) return out;
  for (const pair of doc.contents.items) {
    if (!isScalar(pair.key) || pair.key.value !== 'on') continue;
    const value = pair.value;
    if (isScalar(value)) {
      out.push({ event: String(value.value), node: undefined });
    } else if (isSeq(value)) {
      for (const item of value.items) {
        if (isScalar(item)) out.push({ event: String(item.value), node: undefined });
      }
    } else if (isMap(value)) {
      for (const p of value.items) {
        if (!isScalar(p.key)) continue;
        out.push({ event: String(p.key.value), node: p.value });
      }
    }
  }
  return out;
}

/**
 * Each pull-request trigger, and each `types` pair under it (both branches of an Eta
 * `if`/`else` included), whose types omit one of `REQUIRED_TYPES`, as a message.
 */
function readyProblems(doc: Document): string[] {
  const problems: string[] = [];
  for (const { event, node } of triggers(doc)) {
    if (!PR_TRIGGERS.has(event)) continue;
    const typesPairs = isMap(node)
      ? node.items.filter((p) => isScalar(p.key) && p.key.value === 'types')
      : [];
    const lists = typesPairs.map((p): unknown => (isNode(p.value) ? p.value.toJS(doc) : undefined));
    for (const types of lists.length > 0 ? lists : [undefined]) {
      const list: unknown[] =
        typeof types === 'string' ? [types] : Array.isArray(types) ? types : [];
      const missing = REQUIRED_TYPES.filter((t) => !list.includes(t));
      if (missing.length > 0) problems.push(`${event} omits ${missing.join(', ')}`);
    }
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
  readonly text: string;
}

function analyze(rel: string, text: string): Workflow {
  const doc = parseWorkflow(text);
  return {
    rel,
    name: path.basename(rel).replace(/\.eta$/, ''),
    reusable: triggers(doc).some((t) => t.event === 'workflow_call'),
    ...scan(doc),
    doc,
    text,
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

/**
 * Each file, other than a gated reusable itself, whose raw text names a draft-gated
 * reusable that its parsed `uses:` pairs do not call, as a message.
 */
function hiddenCallers(workflows: readonly Workflow[], gated: ReadonlySet<string>): string[] {
  const found: string[] = [];
  for (const w of workflows) {
    for (const g of gated) {
      const named = new RegExp(`(?<![\\w.-])${g.replaceAll('.', '\\.')}(?![\\w.-])`);
      if (w.name !== g && named.test(w.text) && !w.calls.includes(g)) {
        found.push(`${w.rel}: names ${g} but the parse finds no call to it`);
      }
    }
  }
  return found;
}

const gates = (text: string): boolean => scan(parseWorkflow(text)).selfGated;
const calls = (text: string): string[] => scan(parseWorkflow(text)).calls;
const GATED_REUSABLE = (on: string, gate: string): Workflow =>
  analyze(
    'gco-r.yml',
    `on: ${on}\njobs:\n  a:\n    if: ${gate}\n    runs-on: x\n    steps: [{ run: x }]\n`,
  );
const DIR = 'galanov-and-co/gco-devkit/.github/workflows/';
const REF = `${DIR}gco-r.yml@v1`;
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

    expect(
      workflows.flatMap((w) => w.doc.errors.map((e) => `${w.rel}: ${e.code} ${e.message}`)),
      'a workflow or template does not parse cleanly, so this test would read a partial document',
    ).toEqual([]);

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
      hiddenCallers(workflows, result.gated),
      'a file names a draft-gated reusable the parse does not find it calling, so an Eta tag may hide the caller',
    ).toEqual([]);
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
      `x: &r ${REF}\njobs:\n  e2e:\n    uses: *r`,
      `x: &u uses\njobs:\n  e2e:\n    *u : ${REF}`,
      `x: &j\n  uses: ${REF}\njobs:\n  e2e:\n    <<: *j`,
    ]) {
      expect(calls(`on: pull_request\n${jobs}\n`), jobs).toEqual(['gco-r.yml']);
    }
    expect(calls(`jobs:\n  e2e:\n    runs-on: x\n    # uses: ${REF}\n`)).toEqual([]);
  });

  it('counts only `uses:` values that name a devkit or local reusable workflow', () => {
    for (const ref of [
      'actions/checkout@v4',
      'galanov-and-co/gco-devkit/.github/actions/build-frontend@v1',
      'other-org/repo/.github/workflows/gco-r.yml@v1',
    ]) {
      expect(calls(`jobs:\n  e2e:\n    uses: ${ref}\n`), ref).toEqual([]);
    }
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

    // Both branches of an Eta if/else inside one pull_request: every types pair counts,
    // whichever branch is bad.
    const nested = (first: string, last: string): string[] =>
      readyProblems(
        parseWorkflow(
          [
            'on:',
            '  pull_request:',
            '<% if (it.a) { -%>',
            `    types: ${first}`,
            '<% } else { -%>',
            `    types: ${last}`,
            '<% } -%>',
          ].join('\n'),
        ),
      );
    const bad = 'pull_request omits synchronize, reopened, ready_for_review';
    expect(nested('[opened]', ALL_TYPES)).toEqual([bad]);
    expect(nested(ALL_TYPES, '[opened]')).toEqual([bad]);
    expect(nested(ALL_TYPES, ALL_TYPES)).toEqual([]);
  });

  it('keeps duplicate keys as separate pairs, and checks each', () => {
    for (const [name, text] of [
      [
        'pull_request first bad',
        `on:\n  pull_request: {}\n  pull_request:\n    types: ${ALL_TYPES}\n`,
      ],
      [
        'pull_request last bad',
        `on:\n  pull_request:\n    types: ${ALL_TYPES}\n  pull_request: {}\n`,
      ],
      [
        'two on keys, first bad',
        `on:\n  pull_request: {}\non:\n  pull_request:\n    types: ${ALL_TYPES}\n`,
      ],
      [
        'two on keys, last bad',
        `on:\n  pull_request:\n    types: ${ALL_TYPES}\non: [pull_request]\n`,
      ],
    ] as const) {
      const doc = parseWorkflow(text);
      expect(
        doc.errors.map((e) => e.code),
        name,
      ).toEqual([]);
      expect(readyProblems(doc), name).toEqual([
        'pull_request omits opened, synchronize, reopened, ready_for_review',
      ]);
    }
  });

  it('drops whole-line control tags, replaces trim-marked output tags in values, refuses whole-line output tags and inline or multi-line control tags, and names the source line', () => {
    expect(calls(`jobs:\n  e2e:\n<% if (it.a) { -%>\n    uses: ${REF}\n<% } -%>\n`)).toEqual([
      'gco-r.yml',
    ]);
    expect(calls(`jobs:\n  e2e:\n  <%_ if (it.a) { _%>  \n    uses: ${REF}\n`)).toEqual([
      'gco-r.yml',
    ]);

    const inline = readyProblems(
      parseWorkflow(
        `on:\n  pull_request:\n    types: ${ALL_TYPES}\n    paths: ['<% = it.p %>/**', '<%_= it.q %>/**', '<%-= it.r -%>/**']\n`,
      ),
    );
    expect(inline).toEqual([]);
    for (const text of [
      'on:\n  pull_request: {}\n<% = it.types %>\n',
      `jobs:\n  e2e:\n<% if (it.a) { %>    uses: ${REF}\n<% } %>\n`,
      `<% const x = [\n  'a',\n] -%>\njobs:\n  e2e:\n    uses: ${REF}\n`,
      'jobs:\n  e2e:\n<%~ it.usesLine %>\n',
      'jobs:\n  e2e:\n<%-~ it.usesLine %>\n',
      'jobs:\n  e2e:\n<% ~ it.usesLine %>\n',
    ]) {
      expect(() => parseWorkflow(text), text).toThrow(/unsupported Eta tag/);
    }

    expect(() =>
      parseWorkflow('<% if (it.a) { -%>\n<% } -%>\njobs:\n<%~ it.usesLine %>\n'),
    ).toThrow('unsupported Eta tag on line 4: <%~ it.usesLine %>');
  });

  it('every caller of a draft-gated reusable fires on ready_for_review: Eta output tag cases', () => {
    for (const [text, line] of [
      ['jobs:\n  e2e:\n    <%= it.usesLine %>\n', '    <%= it.usesLine %>'],
      [`jobs:\n  e2e:\n    <%= 'uses' %>: ${REF}\n`, `    <%= 'uses' %>: ${REF}`],
      [
        `jobs:\n  e2e:\n    if: >-\n      a &&\n      (<%= it.gate %>)\n    <%= 'uses' %>: ${REF}\n`,
        `    <%= 'uses' %>: ${REF}`,
      ],
      [`jobs:\n  e2e: {<%= 'uses' %>: ${REF}}\n`, `  e2e: {<%= 'uses' %>: ${REF}}`],
      [`jobs:\n  "e #2": {<%= 'uses' %>: ${REF}}\n`, `  "e #2": {<%= 'uses' %>: ${REF}}`],
      [
        `jobs:\n  e2e:\n    steps:\n      - run: |\n          echo\n        <%= 'uses' %>: ${REF}\n`,
        `        <%= 'uses' %>: ${REF}`,
      ],
      [`jobs:\n  e2e: {<%= 'uses' %> : ${REF}}\n`, `  e2e: {<%= 'uses' %> : ${REF}}`],
      [
        `jobs:\n  e2e:\n    steps:\n      - <%= 'uses' %> : ${REF}\n`,
        `      - <%= 'uses' %> : ${REF}`,
      ],
      ['jobs:\n  e2e:\n    uses: <%= it.ref %>\n', '    uses: <%= it.ref %>'],
      [`jobs:\n  e2e:\n    uses: ${DIR}<%= it.wf %>@v1\n`, `    uses: ${DIR}<%= it.wf %>@v1`],
      [
        `jobs:\n  e2e:\n    uses: ${DIR}gco-<%= it.kind %>-ci.yml@v1\n`,
        `    uses: ${DIR}gco-<%= it.kind %>-ci.yml@v1`,
      ],
      ['jobs:\n  e2e: {uses: <%= it.ref %>}\n', '  e2e: {uses: <%= it.ref %>}'],
      ['jobs:\n  e2e:\n    uses: >-\n      <%= it.ref %>\n', '      <%= it.ref %>'],
      ['env:\n  R: &r <%= it.ref %>\njobs:\n  e2e:\n    uses: *r\n', '  R: &r <%= it.ref %>'],
      [
        `env:\n  R: &r ${DIR}<%= it.wf %>@v1\njobs:\n  e2e:\n    uses: *r\n`,
        `  R: &r ${DIR}<%= it.wf %>@v1`,
      ],
      ['x: &u uses\njobs:\n  e2e: {*u : <%= it.ref %>}\n', '  e2e: {*u : <%= it.ref %>}'],
      [
        'env:\n  R: &r <%= it.ref %>\nx: &j\n  uses: *r\njobs:\n  e2e:\n    <<: *j\n',
        '  R: &r <%= it.ref %>',
      ],
      [
        'jobs:\n  e2e:\n    steps: [uses: <%= it.action %>]\n',
        '    steps: [uses: <%= it.action %>]',
      ],
      ['jobs:\n  e2e:\n    uses: "\\<%= it.ref %>"\n', '    uses: "\\<%= it.ref %>"'],
      ['jobs:\n  e2e:\n    uses: "\\x4<%= it.ref %>"\n', '    uses: "\\x4<%= it.ref %>"'],
      [
        'jobs:\n  e2e:\n    steps:\n      - run: |\n          <%= it.s %>\n    x: [\n',
        '          <%= it.s %>',
      ],
    ] as const) {
      expect(() => parseWorkflow(text), text).toThrow(
        `unsupported Eta tag on line ${String(text.split('\n').indexOf(line) + 1)}: ${line.trim()}`,
      );
    }

    expect(
      calls(
        `jobs:\n  e2e:\n    name: <%= it.name %>\n    uses: ${REF}\n    with:\n      - <%~ it.x %>\n`,
      ),
    ).toEqual(['gco-r.yml']);
    expect(
      calls(
        `# www.<%= it.domain %> redirects\njobs:\n  e2e:  # <%= it.note %>\n    uses: ${REF}\n`,
      ),
    ).toEqual(['gco-r.yml']);
    for (const indicator of ['>-', '|', '|2-', '>+']) {
      expect(
        calls(
          `jobs:\n  e2e:\n    if: ${indicator}\n      a &&\n\n      (<%= it.gate %>)\n    uses: ${REF}\n`,
        ),
        indicator,
      ).toEqual(['gco-r.yml']);
    }
    expect(calls(`jobs:\n  e2e:\n    uses: ${REF} # <%= it.note %>\n`)).toEqual(['gco-r.yml']);
    expect(calls(`# the caller uses: <%= it.ref %>\njobs:\n  e2e:\n    uses: ${REF}\n`)).toEqual([
      'gco-r.yml',
    ]);
    expect(() =>
      parseWorkflow('jobs:\n  e2e:\n    steps:\n      - run: echo uses: <%= it.x %>\n'),
    ).not.toThrow();
    for (const text of [
      'jobs:\n  e2e:\n    container:\n      image: <%= it.repo %>:latest\n',
      'jobs:\n  e2e:\n    steps:\n      - run: |\n          echo\n          <%= it.script %>\n',
    ]) {
      expect(parseWorkflow(text).errors, text).toEqual([]);
    }

    expect(() => parseWorkflow(`# ZetaL9x\njobs:\n  e2e:\n    uses: ${REF}\n`)).toThrow(
      'placeholder prefix ZetaL on line 1: # ZetaL9x',
    );
  });

  it('flags a file that names a draft-gated reusable the parse does not find it calling', () => {
    const reusable = GATED_REUSABLE('workflow_call', '"!github.event.pull_request.draft"');
    const gated = new Set(['gco-r.yml']);
    // A value-position tag that renders a whole `uses:` line; the raw text still names the
    // reusable.
    const hidden = analyze(
      'templates/x/hidden.yml.eta',
      `jobs:\n  e2e:\n    x: <%= "\\n    uses: ./.github/workflows/gco-r.yml" %>\n`,
    );
    const caller = analyze('templates/x/caller.yml', `jobs:\n  e2e:\n    uses: ${REF}\n`);
    const other = analyze(
      'templates/x/other.yml',
      'jobs:\n  a:\n    uses: ./.github/workflows/xgco-r.yml\n',
    );
    // The reusable's own text names itself and is not flagged.
    const self = analyze(
      'gco-r.yml',
      'on: workflow_call\n# gco-r.yml runs the gated job\njobs:\n  a:\n    runs-on: x\n',
    );
    expect(self.text).toContain('gco-r.yml');
    expect(hiddenCallers([reusable, self, hidden, caller, other], gated)).toEqual([
      'templates/x/hidden.yml.eta: names gco-r.yml but the parse finds no call to it',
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
