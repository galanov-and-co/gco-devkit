/**
 * UNIT — a job a reusable skips on a draft PR must get a run once the PR is ready.
 *
 * A reusable job gated on `!github.event.pull_request.draft` reads the CALLER's event.
 * A caller whose `pull_request:` lists no `types:` fires only on `opened`, `synchronize`
 * and `reopened`, never on `ready_for_review`. Under the draft-first flow (review, `gh pr
 * ready`, merge) the gated job then never runs on the PR unless a commit lands after it
 * leaves draft, and a re-run cannot help: it replays the draft payload. Measured on
 * nightale#403, where the Full-Stack E2E was skipped at draft and never started at ready.
 *
 * Both halves are DERIVED, never listed by hand: the draft-gated reusables from devkit's
 * own `.github/workflows/*.yml`, and their callers from devkit's own workflows plus every
 * scaffold template under `templates/.github/workflows/`. A new draft gate, or a new
 * caller of an existing one, is covered the day it lands.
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

const DRAFT_REF = 'github.event.pull_request.draft';
const READY = 'ready_for_review';

/** Every `jobs.<id>` of a reusable whose own `if:`, or a step's, reads the draft flag. */
function draftGatedJobs(doc: unknown): string[] {
  const root = asRecord(doc);
  if (!asRecord(root?.['on'])?.['workflow_call'] && root?.['on'] !== 'workflow_call') return [];
  const gated: string[] = [];
  for (const [id, raw] of Object.entries(asRecord(root?.['jobs']) ?? {})) {
    const job = asRecord(raw);
    const conditions = [
      job?.['if'],
      ...((job?.['steps'] as unknown[]) ?? []).map((s) => asRecord(s)?.['if']),
    ];
    if (conditions.some((c) => typeof c === 'string' && c.includes(DRAFT_REF))) gated.push(id);
  }
  return gated;
}

/**
 * The reusable filenames a caller's text `uses:` at job level, local (`./.github/…`) or
 * devkit-qualified. Read from text, not YAML: an Eta `if`/`else` emits one job key twice.
 */
function calledReusables(text: string): string[] {
  const re =
    /^ {4}uses:\s*['"]?((?:galanov-and-co\/gco-devkit\/|\.\/)\.github\/workflows\/[^\s'"]+)/gm;
  return [...text.matchAll(re)].map((m) => refFilename(m[1]!));
}

/**
 * Parse a caller, Eta tags neutralised: a whole-line `<% … %>` is dropped and an inline
 * `<%= … %>` becomes a placeholder. Duplicate keys (from `if`/`else` branches) are allowed.
 */
function parseCaller(text: string): unknown {
  const yamlText = text
    .split('\n')
    .filter((line) => !/^\s*<%[^=]/.test(line))
    .join('\n')
    .replace(/<%=[\s\S]*?%>/g, 'eta');
  return parseYaml(yamlText, { uniqueKeys: false });
}

/**
 * Whether a caller's `pull_request` trigger delivers `ready_for_review`. A caller with no
 * `pull_request` trigger never meets a draft, so the gate cannot strand it.
 */
function deliversReadyForReview(doc: unknown): boolean {
  const on = asRecord(doc)?.['on'];
  const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on : undefined;
  if (events) return !events.includes('pull_request');
  const record = asRecord(on);
  if (!record || !('pull_request' in record)) return true;
  const types = asRecord(record['pull_request'])?.['types'];
  const list = typeof types === 'string' ? [types] : Array.isArray(types) ? types : [];
  return list.includes(READY);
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

describe('draft-gated reusables — every caller runs them once the PR is ready', () => {
  it('every caller of a draft-gated reusable lists ready_for_review in its pull_request types', async () => {
    const gated = new Map<string, string[]>();
    for (const f of (await readdir(WORKFLOWS)).filter((n) => /\.ya?ml$/.test(n))) {
      const jobs = draftGatedJobs(parseYaml(await readFile(path.join(WORKFLOWS, f), 'utf-8')));
      if (jobs.length > 0) gated.set(f, jobs);
    }
    expect(
      gated.size,
      'no devkit reusable gates a job on the draft flag — this test would be vacuous',
    ).toBeGreaterThan(0);

    const callerFiles = [
      ...(await readdir(WORKFLOWS)).map((f) => path.join(WORKFLOWS, f)),
      ...(await filesRecursively(WORKFLOW_TEMPLATES)),
    ].filter((f) => /\.ya?ml(?:\.eta)?$/.test(f));

    const callers: string[] = [];
    const offenders: string[] = [];
    for (const file of callerFiles) {
      const text = await readFile(file, 'utf-8');
      const hits = [...new Set(calledReusables(text))].filter((r) => gated.has(r));
      if (hits.length === 0) continue;
      const rel = path.relative(DEVKIT_ROOT, file);
      callers.push(rel);
      if (!deliversReadyForReview(parseCaller(text))) {
        for (const r of hits) offenders.push(`${rel} → ${r} (${gated.get(r)!.join(', ')})`);
      }
    }

    expect(
      callers.length,
      'no caller of a draft-gated reusable found — this test would be vacuous',
    ).toBeGreaterThan(0);
    expect(
      offenders,
      `a caller's pull_request trigger omits ${READY}, so these draft-skipped jobs never run once the PR leaves draft`,
    ).toEqual([]);
  });

  it('the predicates reject what they claim to', () => {
    const reusable: unknown = parseYaml(
      'on:\n  workflow_call: {}\njobs:\n  a:\n    if: "!github.event.pull_request.draft"\n  b:\n    steps:\n      - if: github.event.pull_request.draft == false\n  c:\n    runs-on: x\n',
    );
    expect(draftGatedJobs(reusable)).toEqual(['a', 'b']);
    expect(
      draftGatedJobs(
        parseYaml('on: push\njobs:\n  a:\n    if: "!github.event.pull_request.draft"\n'),
      ),
    ).toEqual([]);

    const template = [
      'on:',
      '  pull_request:',
      '    paths:',
      '<% for (const c of it.components) { -%>',
      "      - '<%= c.path %>/**'",
      '<% } -%>',
      'jobs:',
      '  e2e:',
      '    uses: galanov-and-co/gco-devkit/.github/workflows/gco-e2e-ci.yml@v1',
      '  local:',
      '    uses: ./.github/workflows/gco-frontend-ci.yml',
    ].join('\n');
    expect(calledReusables(template)).toEqual(['gco-e2e-ci.yml', 'gco-frontend-ci.yml']);
    expect(deliversReadyForReview(parseCaller(template))).toBe(false);
    expect(
      deliversReadyForReview(
        parseCaller(
          template.replace(
            '  pull_request:\n',
            `  pull_request:\n    types: [opened, synchronize, reopened, ${READY}]\n`,
          ),
        ),
      ),
    ).toBe(true);
    expect(deliversReadyForReview(parseYaml('on: [push, pull_request]'))).toBe(false);
    expect(deliversReadyForReview(parseYaml('on:\n  pull_request:\n'))).toBe(false);
    expect(deliversReadyForReview(parseYaml('on:\n  push: {}\n'))).toBe(true);
  });
});
