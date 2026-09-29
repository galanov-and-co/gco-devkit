import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const source = dirname(fileURLToPath(import.meta.url));
const files = ['main-ruleset.json', 'org-scope.json', 'required-checks.json'];

async function withCopy(run) {
  const path = await mkdtemp(join(tmpdir(), 'gh-repo-config-test-'));
  try {
    await Promise.all(files.map((file) => copyFile(join(source, file), join(path, file))));
    await run(path);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
}

function validate(path, schemaPath = source) {
  return spawnSync(process.execPath, [join(source, 'validate.mjs'), path, schemaPath], {
    encoding: 'utf8',
  });
}

async function mutate(path, file, change) {
  const name = join(path, file);
  const original = await readFile(name, 'utf8');
  const payload = JSON.parse(original);
  change(payload);
  await writeFile(name, JSON.stringify(payload));
  return async () => writeFile(name, original);
}

test('checks all three real payloads and reports their names', async () => {
  await withCopy(async (path) => {
    const result = validate(path);
    assert.equal(result.status, 0, result.stderr);
    for (const file of files) assert.match(result.stdout, new RegExp(file.replace('.', '\\.')));
    assert.match(result.stdout, /checked 3 of 3 payloads/);
  });
});

for (const file of ['main-ruleset.json', 'required-checks.json']) {
  test(`${file}: null is a controlled schema failure and does not stop the three-file report`, async () => {
    await withCopy(async (path) => {
      const name = join(path, file);
      const original = await readFile(name, 'utf8');
      await writeFile(name, 'null');
      const failed = validate(path);
      assert.equal(failed.status, 1, failed.stderr);
      assert.match(failed.stderr, new RegExp(`${file.replace('.', '\\.')}.*must be object`));
      assert.doesNotMatch(failed.stderr, /TypeError|at file:/);
      for (const checked of files) {
        assert.match(failed.stdout, new RegExp(`checked ${checked.replace('.', '\\.')}`));
      }
      assert.match(failed.stdout, /checked 3 of 3 payloads/);
      await writeFile(name, original);
      const clean = validate(path);
      assert.equal(clean.status, 0, clean.stderr);
    });
  });
}

const rejected = [
  ['main-ruleset.json', 'wrong target', (p) => (p.target = 'tag'), /branch/],
  ['main-ruleset.json', 'disabled enforcement', (p) => (p.enforcement = 'disabled'), /active/],
  [
    'main-ruleset.json',
    'wrong main ref',
    (p) => (p.conditions.ref_name.include = ['refs/heads/develop']),
    /refs\/heads\/main/,
  ],
  [
    'main-ruleset.json',
    'excluded ref',
    (p) => p.conditions.ref_name.exclude.push('refs/heads/release'),
    /exclude/,
  ],
  [
    'main-ruleset.json',
    'bypass actor',
    (p) => p.bypass_actors.push({ actor_id: 1, actor_type: 'Team', bypass_mode: 'always' }),
    /bypass_actors/,
  ],
  [
    'main-ruleset.json',
    'required status checks',
    (p) => p.rules.push({ type: 'required_status_checks' }),
    /required_status_checks/,
  ],
  [
    'main-ruleset.json',
    'missing deletion rule',
    (p) => (p.rules = p.rules.filter((r) => r.type !== 'deletion')),
    /deletion/,
  ],
  [
    'main-ruleset.json',
    'missing non-fast-forward rule',
    (p) => (p.rules = p.rules.filter((r) => r.type !== 'non_fast_forward')),
    /non_fast_forward/,
  ],
  [
    'main-ruleset.json',
    'missing pull request',
    (p) => (p.rules = p.rules.filter((r) => r.type !== 'pull_request')),
    /pull_request/,
  ],
  [
    'main-ruleset.json',
    'duplicate deletion rule',
    (p) => (p.rules[1] = { type: 'deletion' }),
    /deletion/,
  ],
  [
    'main-ruleset.json',
    'approval count',
    (p) => (p.rules[2].parameters.required_approving_review_count = 1),
    /required_approving_review_count/,
  ],
  ['main-ruleset.json', 'unknown top-level field', (p) => (p.unexpected = true), /unexpected/],
  ['org-scope.json', 'wrong name', (p) => (p.name = 'main'), /main \(org default\)/],
  [
    'org-scope.json',
    'narrowed repository scope',
    (p) => (p.repository_name.include = ['gco-devkit']),
    /~ALL/,
  ],
  [
    'org-scope.json',
    'excluded repository',
    (p) => p.repository_name.exclude.push('gco-iam'),
    /exclude/,
  ],
  ['org-scope.json', 'protected only', (p) => (p.repository_name.protected = true), /protected/],
  [
    'org-scope.json',
    'org required check',
    (p) => (p.required_status_checks = ['Build & Test']),
    /required_status_checks/,
  ],
  ['required-checks.json', 'empty map', (p) => (p.repos = {}), /repos/],
  ['required-checks.json', 'missing map', (p) => delete p.repos, /repos/],
  ['required-checks.json', 'empty list', (p) => (p.repos['gco-devkit'] = []), /gco-devkit/],
  [
    'required-checks.json',
    'blank repository',
    (p) => (p.repos[' '] = ['Some Check']),
    /property name/,
  ],
  [
    'required-checks.json',
    'duplicate context',
    (p) => p.repos['gco-devkit'].push(p.repos['gco-devkit'][0]),
    /duplicate.*context/,
  ],
  [
    'required-checks.json',
    'blank context',
    (p) => p.repos['gco-devkit'].push('  '),
    /blank.*context/,
  ],
  ['required-checks.json', 'unknown field', (p) => (p.extra = true), /extra/],
];

for (const [file, label, change, expected] of rejected) {
  test(`${file}: rejects ${label} and passes after restoration`, async () => {
    await withCopy(async (path) => {
      const restore = await mutate(path, file, change);
      const failed = validate(path);
      assert.equal(failed.status, 1, failed.stderr);
      assert.match(failed.stderr, new RegExp(file.replace('.', '\\.')));
      assert.match(failed.stderr, expected);
      await restore();
      const clean = validate(path);
      assert.equal(clean.status, 0, clean.stderr);
      assert.match(clean.stdout, /checked 3 of 3 payloads/);
    });
  });
}

test('malformed JSON, missing payload, and malformed schema have distinct errors', async () => {
  await withCopy(async (path) => {
    await writeFile(join(path, 'main-ruleset.json'), '{');
    let result = validate(path);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /main-ruleset\.json.*parse error/);
  });
  await withCopy(async (path) => {
    await rm(join(path, 'org-scope.json'));
    const result = validate(path);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /org-scope\.json.*read error/);
  });
  await withCopy(async (path) => {
    const schemas = join(path, 'schemas');
    await mkdir(schemas);
    await writeFile(join(schemas, 'schemas.json'), '{');
    const result = validate(path, schemas);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /schema load error/);
  });
});

test('plausible new context names remain accepted without a second roster', async () => {
  await withCopy(async (path) => {
    await mutate(path, 'required-checks.json', (p) =>
      p.repos['gco-devkit'].push('new-check / Plausible Name'),
    );
    const result = validate(path);
    assert.equal(result.status, 0, result.stderr);
  });
});

test('supported comment fields do not change the payload judgment', async () => {
  await withCopy(async (path) => {
    for (const file of files) await mutate(path, file, (p) => (p.$comment = ['A note']));
    const result = validate(path);
    assert.equal(result.status, 0, result.stderr);
  });
});
