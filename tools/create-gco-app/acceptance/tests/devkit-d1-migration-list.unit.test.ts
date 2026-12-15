/**
 * UNIT — `d1-migrations`, the list a Workers deploy migrates in place of its one `migrations-path` / `database-name`.
 *
 * The action's own check runs here under bash, and the inputs `wrangler-action` gets are its `with:` expressions
 * evaluated with `@actions/expressions`. wrangler itself is not run: wrangler-action runs the lines of `command` in
 * order and stops at the first that fails.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Evaluator, Lexer, Parser, data } from '@actions/expressions';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface Step {
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
}

const load = <T>(rel: string): T =>
  parseYaml(readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8')) as T;
const action = load<{
  inputs: Record<string, { required?: boolean; default?: string }>;
  runs: { steps: Step[] };
}>('.github/actions/apply-d1-migrations/action.yml');
const workflow = load<{
  on: { workflow_call: { inputs: Record<string, unknown> } };
  jobs: Record<string, { if?: string; steps: Step[] }>;
}>('.github/workflows/gco-workers-deploy.yml');

type Context = Record<string, unknown>;

const evaluate = (expression: string, context: Context): string => {
  const tokens = new Lexer(expression).lex().tokens;
  const tree = new Parser(tokens, Object.keys(context), []).parse();
  const values = JSON.parse(JSON.stringify(context), data.reviver) as data.Dictionary;
  return new Evaluator(tree, values).evaluate().coerceString();
};
const render = (text: string, context: Context): string =>
  text.replace(/\$\{\{\s*(.*?)\s*\}\}/gs, (_, expression: string) => evaluate(expression, context));

let root: string;
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'd1-list-'));
  for (const name of ['main', 'audit']) mkdirSync(path.join(root, 'edge/d1', name), { recursive: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Runs the action up to wrangler, and gives what it hands to wrangler-action. */
function run(given: Record<string, string>) {
  const inputs = {
    ...Object.fromEntries(Object.entries(action.inputs).map(([name, i]) => [name, i.default ?? ''])),
    environment: 'staging',
    ...given,
  };
  const check = action.runs.steps.find((s) => s.id === 'list')!;
  const outputs: Record<string, string> = {};
  let status: number | null = 0;
  let log = '';
  if (evaluate(check.if!, { inputs }) === 'true') {
    const file = path.join(root, 'output');
    writeFileSync(file, '');
    const env = Object.fromEntries(
      Object.entries(check.env!).map(([key, value]) => [key, render(value, { inputs })]),
    );
    const result = spawnSync('bash', ['-c', check.run!], {
      cwd: root,
      env: { PATH: process.env['PATH'], GITHUB_WORKSPACE: root, GITHUB_OUTPUT: file, ...env },
      encoding: 'utf-8',
    });
    status = result.status;
    log = result.stdout + result.stderr;
    const text = readFileSync(file, 'utf-8');
    const path1 = /^first-path=(.*)$/m.exec(text)?.[1];
    const commands = /^commands<<(\S+)\n([\s\S]*?)\n\1$/m.exec(text)?.[2];
    if (path1 !== undefined) outputs['first-path'] = path1;
    if (commands !== undefined) outputs['commands'] = commands;
  }
  const wrangler = action.runs.steps.find((s) => s.uses?.startsWith('cloudflare/wrangler-action@'))!;
  const context = { inputs, steps: { list: { outputs } } };
  return {
    status,
    log,
    command: render(wrangler.with!['command']!, context),
    workingDirectory: render(wrangler.with!['workingDirectory']!, context),
  };
}

const entry = (dir: string, name: string) => ({ 'migrations-path': dir, 'database-name': name });

describe('apply-d1-migrations', () => {
  it.each([
    ['cloudflare/d1/iam', 'gco-iam-db-production', 'production'],
    ['edge/d1/main', 'DB_PUBLIC', 'stg'],
  ])('without a list hands wrangler the one command it always did: %s', (dir, name, environment) => {
    expect(run({ 'migrations-path': dir, 'database-name': name, environment })).toEqual({
      status: 0,
      log: '',
      command: `d1 migrations apply ${name} --remote --env ${environment}`,
      workingDirectory: dir,
    });
  });

  it('turns a list into one command per entry, in its order', () => {
    const list = [
      entry('edge/d1/main', 'DB_PUBLIC'),
      entry('edge/d1/main', 'DB_BILLING'),
      entry('edge/d1/audit', 'DB_PUBLIC'),
    ];
    const result = run({ 'd1-migrations': JSON.stringify(list, null, 2) });
    expect(result.status, result.log).toBe(0);
    expect(result.workingDirectory).toBe('edge/d1/main');
    expect(result.command.split('\n')).toEqual([
      `d1 migrations apply DB_PUBLIC --remote --env staging --cwd "${root}/edge/d1/main"`,
      `d1 migrations apply DB_BILLING --remote --env staging --cwd "${root}/edge/d1/main"`,
      `d1 migrations apply DB_PUBLIC --remote --env staging --cwd "${root}/edge/d1/audit"`,
    ]);
  });

  it.each([
    [{ 'migrations-path': 'edge/d1/main', 'database-name': 'main-db' }, 'main-db', 'edge/d1/main'],
    [
      { 'd1-migrations': JSON.stringify([entry('edge/d1/main', 'DB_PUBLIC'), entry('edge/d1/audit', 'DB_PUBLIC')]) },
      'DB_PUBLIC, DB_PUBLIC',
      'edge/d1/main, edge/d1/audit',
    ],
  ])('summarizes what %o applied', (given, names, dirs) => {
    const step = action.runs.steps.at(-1)!;
    const inputs = { 'database-name': '', 'migrations-path': '', 'd1-migrations': '', environment: 'stg', ...given };
    const env = Object.fromEntries(
      Object.entries(step.env!).map(([key, value]) => [key, render(value, { inputs })]),
    );
    const file = path.join(root, 'summary');
    writeFileSync(file, '');
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', step.run!], {
      env: { PATH: process.env['PATH'], GITHUB_STEP_SUMMARY: file, ...env },
      encoding: 'utf-8',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(file, 'utf-8')).toBe(
      `## D1 Migration Applied\n**Database:** ${names}\n**Environment:** stg\n**Migrations:** ${dirs}\n`,
    );
  });

  const good = entry('edge/d1/main', 'DB_PUBLIC');
  it.each<[string, unknown, RegExp]>([
    ['malformed JSON', '[{', /is not valid JSON/],
    ['blank text', ' ', /is not a JSON list/],
    ['an object', good, /is not a JSON list/],
    ['two documents', '[] []', /is not a JSON list/],
    ['an empty list', [], /is an empty list/],
    ['an entry without a path', [good, { 'database-name': 'DB' }], /entry 2 must hold/],
    ['an entry without a name', [{ 'migrations-path': 'edge/d1/main' }], /entry 1 must hold/],
    ['a blank name', [entry('edge/d1/main', '')], /entry 1 must hold/],
    ['an unknown key', [{ ...good, environment: 'prod' }], /entry 1 must hold/],
    ['a text entry', ['edge/d1/main'], /entry 1 must hold/],
    ['a name that adds an option', [entry('edge/d1/main', 'DB --local')], /entry 1 must hold/],
    ['a name that adds a command', [entry('edge/d1/main', 'DB\ndeploy')], /entry 1 must hold/],
    ['a name that ends in a newline', [entry('edge/d1/main', 'DB\n')], /entry 1 must hold/],
    ['a path out of the checkout', [entry('../main', 'DB')], /entry 1 must hold/],
    ['a path with shell text', [entry('edge/$(touch pwned)', 'DB')], /entry 1 must hold/],
    ['a path that is not there', [good, entry('edge/d1/gone', 'DB')], /edge\/d1\/gone, which is not a directory/],
    ['the same entry twice', [good, good], /the same migrations-path and database-name twice/],
  ])('refuses %s, before wrangler', (_, list, message) => {
    const result = run({ 'd1-migrations': typeof list === 'string' ? list : JSON.stringify(list) });
    expect(result.status).toBe(1);
    expect(result.log).toMatch(/^::error::.* Nothing was migrated\.$/m);
    expect(result.log).toMatch(message);
  });

  it.each<Record<string, string>>([{ 'migrations-path': 'edge/d1/main' }, { 'database-name': 'DB' }])(
    'refuses a list given with %o',
    (pair) => {
      const result = run({ 'd1-migrations': JSON.stringify([good]), ...pair });
      expect(result.status).toBe(1);
      expect(result.log).toMatch(/not both\. Nothing was migrated/);
    },
  );
});

describe('gco-workers-deploy.yml', () => {
  const job = workflow.jobs['migrate-d1']!;

  it('takes the list as an optional text input and hands it to the action', () => {
    expect(workflow.on.workflow_call.inputs['d1-migrations']).toMatchObject({
      required: false,
      type: 'string',
      default: '',
    });
    const apply = job.steps.find((s) => s.uses?.includes('/apply-d1-migrations@'));
    expect(apply?.with?.['d1-migrations']).toBe('${{ inputs.d1-migrations }}');
  });

  it.each([
    ['neither', '', '', 'skipped', 'false'],
    ['the pair', 'edge/d1/main', '', 'skipped', 'true'],
    ['a list', '', '[]', 'success', 'true'],
    ['a list after a failed scan', '', '[]', 'failure', 'false'],
    ['the pair after a failed scan', 'edge/d1/main', '', 'failure', 'false'],
  ])('given %s, runs the migration job or not', (_, dir, list, scan, expected) => {
    const context = {
      inputs: { 'migrations-path': dir, 'd1-migrations': list },
      needs: { validate: { result: 'success' }, 'pseudo-scan': { result: scan } },
    };
    expect(evaluate(job.if!.replace('!cancelled()', 'true'), context)).toBe(expected);
  });
});
