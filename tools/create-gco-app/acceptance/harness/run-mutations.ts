/**
 * negative-fixture mutations for the run tier.
 *
 * Every run check whose row carries a deterministic negative fixture has a
 * mutator here. Each mutator takes a FRESH COPY's project root (never the
 * canonical scaffold — `withMutatedCopy` makes the copy) and applies ONE
 * known-violation mutation so that running ONLY that check exits non-zero.
 *
 * Mutators throw if their target scaffold file is missing — a renamed template
 * file then surfaces as a loud failure, never a silently vacuous negative.
 *
 * Checks with NO clean deterministic negative (`performance:lighthouse`,
 * `gco-doctor`, and the VULNERABILITY half of `scan:osv`) have NO mutator here
 * — those are positive+no-op only, or (gco-doctor) tested via the placeholder
 * lifecycle. The LICENCE half of `scan:osv` DOES have one:
 * `mutateCopyleftLockfileEntry` below.
 */

import { randomUUID } from 'node:crypto';
import { appendFile, copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseDocument } from 'yaml';
import {
  buildBudgetBreachingMarkup,
  buildIslandPayloadModule,
  ISLAND_PAYLOAD_MODULE,
} from './perf-budget-breach.js';
import { PACKAGE_ROOT } from './devkit-root.js';
import { projectLockfileRange } from './pnpm-lockfile-document.js';
import { git } from './git.js';
import { isDirectory, isFile } from './build.js';
import { websiteDir, goDir, mobileDir, workerDir } from './run.js';

/** Throw a uniform "scaffold no longer emits X" error for a missing target. */
function missing(target: string): never {
  throw new Error(
    `negative mutation target missing: ${target} — the scaffold no longer ` +
      `emits this file; the negative fixture needs a new target.`,
  );
}

/** Append text to a file, throwing if the file is absent. */
async function appendOrThrow(abs: string, text: string): Promise<void> {
  if (!(await isFile(abs))) missing(abs);
  await appendFile(abs, text, 'utf-8');
}

/** Read-modify-write a file via a string transform, throwing if absent. */
async function patchFile(abs: string, transform: (content: string) => string): Promise<void> {
  if (!(await isFile(abs))) missing(abs);
  const before = await readFile(abs, 'utf-8');
  const after = transform(before);
  if (after === before) {
    throw new Error(
      `negative mutation no-op: transform of ${abs} produced identical ` +
        `content — the scaffold shape changed; update the fixture.`,
    );
  }
  await writeFile(abs, after, 'utf-8');
}

/** Read the generated project's declared default locale. */
export async function projectDefaultLocale(projectDir: string): Promise<string> {
  const manifestPath = path.join(projectDir, '.gco.spec.json');
  if (!(await isFile(manifestPath))) missing(manifestPath);

  const manifest = JSON.parse(await readFile(manifestPath, 'utf-8')) as {
    i18n?: { defaultLocale?: unknown };
  };
  const locale = manifest.i18n?.defaultLocale;
  if (typeof locale !== 'string' || locale.length === 0) {
    throw new Error(
      `negative mutation precondition failed: ${manifestPath} has no valid ` +
        '`i18n.defaultLocale`.',
    );
  }
  return locale;
}

/**
 * Resolve a file of the website's `src/pages/[locale]/` route, which renders every page once per language; a
 * mutation there reaches every language's build of the page.
 */
function localePageFile(projectDir: string, name: string, file: string): string {
  return path.join(projectDir, websiteDir(name), 'src/pages/[locale]', file);
}

// ─── root checks ─────────────────────────────────────────────────────────────

/** The bogus override the negative injects: a name nothing depends on. */
export const STALE_OVERRIDE_NAME = 'this-package-is-not-a-real-dependency';
/** Its version. Arbitrary — the point is that no dependency resolves the name. */
export const STALE_OVERRIDE_VERSION = '99.99.99';

/**
 * `deps:overrides:check` ← an override that reaches nothing, in the one file
 * pnpm actually reads.
 *
 * `pnpm-workspace.yaml` `overrides:` ONLY. This used to write the root
 * `package.json`'s `pnpm.overrides` as well, on the reasoning that covering both
 * locations could only help. Under `check-stale-overrides@3` it does the
 * opposite: that block is itself an error the checker reports —
 *
 *   package.json carries `pnpm.overrides` — pnpm reads dependency-resolution
 *   settings from pnpm-workspace.yaml ONLY and ignores this block, so it
 *   suppresses nothing while reading as active mitigation.
 *
 * — and a run with errors exits **2**, "could not do its job", never reaching
 * the staleness verdict the row exists to provoke. The row's old bare
 * `.not.toBe(0)` was satisfied by that 2, so it graded a check that never ran
 * (gco-devkit#501). Writing only the workspace half keeps the exit code the
 * row pins (1) a statement about the injected defect.
 *
 * Refuses rather than skips when the file is absent: a silent skip hands the
 * row an unmutated copy, which is the same vacuous pass one level up.
 *
 * MERGED THROUGH A YAML DOCUMENT, NOT APPENDED. Appending
 * `\noverrides:\n  name: version\n` is what this used to do, and it is only
 * correct on a file with no `overrides` key. The acceptance fixture always has
 * one — `useLocalDeps` writes a `link:` override per first-party package — so
 * the append produced a SECOND `overrides:` key and pnpm refused the workspace
 * outright: `[ERROR] duplicated mapping key (288:1)`. The check under test
 * never ran, and the old row's bare `.not.toBe(0)` counted pnpm's parse failure
 * as the check catching the injected defect.
 */
export async function mutateStaleOverride(projectDir: string): Promise<void> {
  const wsPath = path.join(projectDir, 'pnpm-workspace.yaml');
  if (!(await isFile(wsPath))) {
    throw new Error(
      `mutateStaleOverride: ${wsPath} does not exist, so the mutation would leave the copy ` +
        'unmutated and the row would grade a healthy scaffold.',
    );
  }
  const doc = parseDocument(await readFile(wsPath, 'utf-8'));
  if (doc.errors.length > 0) {
    throw new Error(
      `mutateStaleOverride: ${wsPath} does not parse as YAML, so the mutation cannot be ` +
        `merged into it: ${doc.errors.map((e) => e.message).join('; ')}`,
    );
  }
  doc.setIn(['overrides', STALE_OVERRIDE_NAME], STALE_OVERRIDE_VERSION);
  await writeFile(wsPath, doc.toString(), 'utf-8');
}

/**
 * `deps:expo-catalog:check` ← move a `catalog:expo` member into `catalog:mobile`.
 *
 * Boundary assertion [1]: `expo-router` is blessed by the pinned SDK's
 * `bundledNativeModules.json`, so the derivation reaches it whatever the manifest
 * says, and declaring it anywhere but `catalog:expo` is the drift the gate
 * exists for. Both halves move — the reference in the mobile manifest and the
 * entry in the workspace catalog — because leaving the catalog entry behind
 * would trip stale-entry assertion [3] instead, and a mutation that fires the
 * wrong assertion proves the wrong thing.
 *
 * EVERY MOBILE MANIFEST MOVES, NOT JUST THE GRADED ONE, AND THE TWO-APP FIXTURE IS WHY.
 * A catalog is workspace-wide: `full-multi-stack` scaffolds two mobile apps, both
 * declaring `expo-router: catalog:expo`. Retargeting only the app under test while
 * deleting the entry left the OTHER app pointing at a catalog key that no longer
 * existed, and pnpm refused the whole workspace before the gate ever ran —
 * `ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC`, exit 1 out of the install precheck.
 * That still reddens a row asserting a bare non-zero, which is exactly the trap this
 * suite's own methodology names: the row would have "passed" on an exit code the gate
 * never produced. It was caught only because the assertion also pins the `[1]` text.
 */
export async function mutateExpoCatalogBoundary(projectDir: string, name: string): Promise<void> {
  const mobileRoot = path.join(projectDir, path.dirname(mobileDir(name)));
  let moved = 0;
  for (const instance of await readdir(mobileRoot, { withFileTypes: true })) {
    if (!instance.isDirectory()) continue;
    const manifest = path.join(mobileRoot, instance.name, 'package.json');
    if (!(await isFile(manifest))) continue;
    await patchFile(manifest, (content) => {
      if (!content.includes('"expo-router": "catalog:expo"')) return content;
      moved += 1;
      return content.replace('"expo-router": "catalog:expo"', '"expo-router": "catalog:mobile"');
    });
  }
  // Non-vacuity: the graded app must be one of the ones that moved, or the gate is
  // being asked to grade a manifest this mutation never touched.
  const pkgPath = path.join(projectDir, mobileDir(name), 'package.json');
  const graded = await readFile(pkgPath, 'utf-8');
  if (moved === 0 || !graded.includes('"expo-router": "catalog:mobile"')) {
    throw new Error(
      `mutateExpoCatalogBoundary: ${pkgPath} does not declare expo-router as catalog:expo — ` +
        'the emitted manifest changed and this mutation injects nothing.',
    );
  }
  const wsPath = path.join(projectDir, 'pnpm-workspace.yaml');
  await patchFile(wsPath, (content) => {
    // Quote- and indentation-agnostic, for the same reason as the exemption mutation
    // above: `useLocalDeps` re-serialises this file through the `yaml` package.
    const entry = /^([ \t]+)(['"]?)expo-router\2:[ \t]*(['"]?)[^'"\s]+\3[ \t]*$/m.exec(content);
    if (!entry) {
      throw new Error(
        `mutateExpoCatalogBoundary: ${wsPath} carries no catalogs.expo expo-router entry — ` +
          'the emitted catalog changed shape and this mutation injects nothing.',
      );
    }
    const jest = /^([ \t]+)(['"]?)jest\2:[ \t]*(['"]?)[^'"\s]+\3[ \t]*$/m.exec(content);
    if (!jest) {
      throw new Error(
        `mutateExpoCatalogBoundary: ${wsPath} carries no catalogs.mobile jest entry to move ` +
          'expo-router beside.',
      );
    }
    return content
      .replace(`${entry[0]}\n`, '')
      .replace(jest[0], `${jest[0]}\n${entry[0].trimEnd()}`);
  });
}

/** Project-relative path `mutateSemgrepEval` writes, as `semgrep.json` reports it. */
export const SEMGREP_PROBE_FILE = 'semgrep-negative-probe.js';

/** The `--config auto` rule `mutateSemgrepEval`'s sink trips, at ERROR severity. */
export const SEMGREP_PROBE_RULE =
  'javascript.lang.security.detect-child-process.detect-child-process';

/**
 * `semgrep` ← inject a command-injection sink. The scaffold's `scan:semgrep`
 * only FAILS on ≥1 ERROR-severity finding (its jq filter selects
 * `severity == "ERROR"`); `eval(userInput)` is only WARNING-severity in the
 * `--config auto` ruleset. `child_process.exec` with a concatenated argument
 * is the `detect-child-process` rule, which IS ERROR-severity — a deterministic
 * non-zero exit for `scan:semgrep`.
 */
export async function mutateSemgrepEval(projectDir: string): Promise<void> {
  // A standalone JS file at the repo root — guaranteed inside the scan path.
  // `require('child_process')` (NOT the `node:`-prefixed form, which the rule
  // does not match) + `.exec`/`.execSync` of a concatenated argument is the
  // `detect-child-process` rule — ERROR severity.
  await writeFile(
    path.join(projectDir, SEMGREP_PROBE_FILE),
    [
      '// T3 negative — known semgrep ERROR pattern (command injection).',
      "const cp = require('child_process');",
      'function handleRequest(userInput) {',
      "  cp.exec('ls ' + userInput, (err, out) => out);",
      "  return cp.execSync('cat ' + userInput);",
      '}',
      'module.exports = { handleRequest };',
      '',
    ].join('\n'),
    'utf-8',
  );
}

// ─── secret-scan fixture ───────────────────────────────

/**
 * Worktree-relative path the planted credential is written to.
 *
 * A plain `.txt` at the project root, chosen against BOTH suppression surfaces:
 * the scaffolded `.gitignore` (a gitignored path is never staged, and `scan:secrets`
 * runs in `dir` mode, which respects `.gitignore`) and the scaffolded
 * `.gitleaks.toml`, whose only allowlist covers `*.example` environment templates.
 * A fixture under either would make every proof below pass for the wrong reason.
 */
export const SECRET_PROBE_FILE = 't3-secret-probe.txt';

/**
 * A second planted credential, at a path the scaffold's `.gitleaks.toml` allowlists
 * (`(^|/)\.env\.example$`). Its job is to make the scaffold's config observable: the
 * default ruleset alone would report it, so a scan that reports only
 * {@link SECRET_PROBE_FILE} proves gitleaks read the scaffold's own config.
 */
export const SECRET_ALLOWLISTED_PROBE_FILE = 't3-allowlisted/.env.example';

/** The gitleaks default rule a `ghp_` fixture matches. */
export const SECRET_PROBE_RULE = 'github-pat';

/**
 * Generate the secret-scan fixture: `ghp_` + 36 random alphanumerics, freshly
 * generated on every call.
 *
 * BOTH properties are load-bearing, because the obvious alternative proves
 * the OPPOSITE of what it claims. Measured against
 * `ghcr.io/gitleaks/gitleaks:v8.30.1`:
 *
 * | Fixture                                        | gitleaks |
 * |------------------------------------------------|----------|
 * | `AKIAIOSFODNN7EXAMPLE` + the AWS example secret | exit 0 — ALLOWLISTED by the default ruleset |
 * | randomised `ghp_` + 36 alphanumerics            | exit 1 — detected (`github-pat`) |
 *
 * So a vendor's canonical example key is not a weaker fixture, it is an INVERTED
 * one: a gate that never fires reads as a gate that passed. Randomising also keeps
 * the literal out of the repository, where committing it would put a
 * credential-shaped string into the very history the portfolio scans.
 */
export function generateSecretFixture(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let suffix = '';
  for (let i = 0; i < 36; i++) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `ghp_${suffix}`;
}

/** The file body a planted fixture is written into. */
export function secretProbeContent(secret: string): string {
  return [
    '# T3 negative — a planted credential.',
    '# Randomised at test time; never a vendor example value, which the default',
    '# gitleaks ruleset allowlists.',
    `GITHUB_TOKEN=${secret}`,
    '',
  ].join('\n');
}

/**
 * `scan:secrets:history` ← a credential COMMITTED into the scaffold's history.
 *
 * COMMITTED, not merely written. `scan:secrets:history` runs `gitleaks git`, which
 * traverses the commit graph and never looks at the working tree — a fixture left
 * unstaged would leave the check green and the negative vacuous. It is the same
 * asymmetry, measured in the other direction: on a branch that
 * commits a credential and removes it in the next commit — what a developer does on
 * noticing — `dir` exits 0 and `git` exits 1. History is the gate.
 *
 * Throws unless the target is already a git repo (`initGitHistory`), and again
 * unless the fixture is readable from `HEAD` afterwards. Both are guards against a
 * silently-vacuous negative: an acceptance scaffold is NOT a git repo unless a test
 * makes it one, so without the first check this mutator would happily write a file
 * into a non-repo and the check would then abort on its own pre-flight — failing for
 * the wrong reason, which reads identically to failing for the right one.
 *
 * It also commits a second credential at {@link SECRET_ALLOWLISTED_PROBE_FILE}, which
 * the scaffold's allowlist covers: a report holding only the first file shows the scan
 * read the scaffold's `.gitleaks.toml`, not gitleaks' defaults alone.
 *
 * @returns the planted credential, so the caller can assert it never appears in the
 *   scan's output — the `--redact` half of the contract.
 */
export async function mutateCommittedSecret(projectDir: string): Promise<string> {
  const probe = await git(projectDir, ['rev-parse', '--git-dir']);
  if (probe.exitCode !== 0) {
    throw new Error(
      `negative mutation precondition failed: ${projectDir} is not a git ` +
        `repository, so a committed-credential fixture cannot exist. Call ` +
        `initGitHistory() first — otherwise scan:secrets:history aborts on its ` +
        `own pre-flight and the negative passes for the wrong reason.`,
    );
  }

  const secret = generateSecretFixture();
  await writeFile(path.join(projectDir, SECRET_PROBE_FILE), secretProbeContent(secret), 'utf-8');

  await mkdir(path.join(projectDir, path.dirname(SECRET_ALLOWLISTED_PROBE_FILE)), {
    recursive: true,
  });
  await writeFile(
    path.join(projectDir, SECRET_ALLOWLISTED_PROBE_FILE),
    `GITHUB_TOKEN=${generateSecretFixture()}\n`,
    'utf-8',
  );

  const add = await git(projectDir, ['add', SECRET_PROBE_FILE, SECRET_ALLOWLISTED_PROBE_FILE]);
  if (add.exitCode !== 0) {
    throw new Error(
      `negative mutation failed: git add ${SECRET_PROBE_FILE} ` +
        `${SECRET_ALLOWLISTED_PROBE_FILE} (exit ` +
        `${add.exitCode}):\n${add.output}`,
    );
  }
  // `--no-verify`: the scaffold's own pre-commit `secret-scan` hook would block
  // this commit, which is the hook working correctly — but here the hook is not
  // the subject, the history-mode CI gate is.
  const commit = await git(projectDir, [
    'commit',
    '--no-verify',
    '-m',
    'test: plant a t3 secret-scan fixture',
  ]);
  if (commit.exitCode !== 0) {
    throw new Error(
      `negative mutation failed: git commit (exit ${commit.exitCode}):\n` + commit.output,
    );
  }

  const show = await git(projectDir, ['show', `HEAD:${SECRET_PROBE_FILE}`]);
  if (show.exitCode !== 0 || !show.stdout.includes(secret)) {
    throw new Error(
      `negative mutation no-op: the fixture is not readable from HEAD, so it is ` +
        `not in the history \`gitleaks git\` traverses and the negative would be ` +
        `vacuous (exit ${show.exitCode}):\n${show.output}`,
    );
  }
  return secret;
}

/** Worktree-relative path of the planted fal key pair. */
export const FAL_PAIR_PROBE_FILE = 't3-fal.env';

/** Worktree-relative path of the planted `Authorization: Key` headers, one per line. */
export const HEADER_PROBE_FILE = 't3-header.txt';

/**
 * Worktree-relative path of the clean controls: lines near both custom rules that
 * must not fire.
 */
export const CUSTOM_RULE_CONTROL_FILE = 't3-custom-rule-controls.ts';

/** The scaffold `.gitleaks.toml`'s custom rule ids, as gitleaks reports them. */
export const FAL_KEY_RULE = 'fal-api-key';
export const KEY_HEADER_RULE = 'authorization-key-header';

function randomFrom(alphabet: string, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

const HEX = '0123456789abcdef';
const ALPHANUMERIC = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** A fal key's shape, `<uuid>:<32 hex>`, freshly random on every call. */
export function generateFalKeyFixture(): string {
  return `${randomUUID()}:${randomFrom(HEX, 32)}`;
}

/**
 * Commit `files` (worktree-relative path to content) in one commit, hooks skipped:
 * the scaffold's own pre-commit `secret-scan` hook would block it, and here the
 * history-mode gate is the subject. Throws unless the target is a git repository
 * and every file reads back from `HEAD`.
 */
async function commitFixtures(projectDir: string, files: Record<string, string>, message: string): Promise<void> {
  const probe = await git(projectDir, ['rev-parse', '--git-dir']);
  if (probe.exitCode !== 0) {
    throw new Error(
      `negative mutation precondition failed: ${projectDir} is not a git repository. ` +
        `Call initGitHistory() first.`,
    );
  }
  for (const [file, content] of Object.entries(files)) {
    await writeFile(path.join(projectDir, file), content, 'utf-8');
  }
  const add = await git(projectDir, ['add', ...Object.keys(files)]);
  if (add.exitCode !== 0) throw new Error(`negative mutation failed: git add (exit ${add.exitCode}):\n${add.output}`);
  const commit = await git(projectDir, ['commit', '--no-verify', '-m', message]);
  if (commit.exitCode !== 0) {
    throw new Error(`negative mutation failed: git commit (exit ${commit.exitCode}):\n${commit.output}`);
  }
  for (const [file, content] of Object.entries(files)) {
    const show = await git(projectDir, ['show', `HEAD:${file}`]);
    if (show.exitCode !== 0 || show.stdout !== content) {
      throw new Error(`negative mutation no-op: ${file} does not read back from HEAD (exit ${show.exitCode})`);
    }
  }
}

/** How many lines {@link HEADER_PROBE_FILE} plants, each one header finding. */
export const HEADER_FIXTURE_COUNT = 7;

/**
 * The planted `Authorization: Key` headers, one per line: curl, JSON, object and
 * setter forms, with random hex and alphanumeric values. Random hex is the shape the
 * entropy floor must pass, and one draw could pass by chance, so five lines carry it.
 * No value is a fal pair, so only the header rule can report these lines.
 */
function headerFixtures(): { lines: string[]; values: string[] } {
  const values = [
    randomFrom(ALPHANUMERIC, 40),
    randomFrom(HEX, 40),
    randomFrom(HEX, 40),
    randomFrom(HEX, 32),
    randomFrom(HEX, 32),
    randomFrom(ALPHANUMERIC, 40),
    randomFrom(HEX, 40),
  ];
  const lines = [
    `curl -H 'Authorization: Key ${values[0]}' https://example.invalid`,
    `{"Authorization":"Key ${values[1]}"}`,
    `{"Authorization": "Key ${values[2]}"}`,
    `const h = { Authorization: 'Key ${values[3]}' };`,
    `{"authorization":"Key ${values[4]}"}`,
    `headers.set('Authorization', 'Key ${values[5]}');`,
    `xhr.setRequestHeader("Authorization", "Key ${values[6]}");`,
  ];
  if (lines.length !== HEADER_FIXTURE_COUNT) {
    throw new Error(`negative mutation bug: ${lines.length} header lines, expected ${HEADER_FIXTURE_COUNT}`);
  }
  return { lines, values };
}

/**
 * `scan:secrets:history` ← a fal key pair and several `Authorization: Key` headers,
 * each committed, beside clean controls in the same commit.
 *
 * The upstream ruleset reports neither shape, so a finding under either custom rule
 * id also shows the scan read the scaffold's `.gitleaks.toml`. The controls are the
 * lines the rules must pass: interpolations, a placeholder, word fixtures in header
 * and setter form, a repeated-character filler, prose, a bare UUID, a pair one hex
 * digit short, and the counting-order fixture the fal rule allowlists.
 *
 * @returns the planted credentials, for the `--redact` assertion.
 */
export async function mutateCommittedCustomRuleSecrets(projectDir: string): Promise<string[]> {
  const falKey = generateFalKeyFixture();
  const headers = headerFixtures();
  const controls = [
    'const headers = { Authorization: `Key ${key}`, Accept: "application/json" };',
    'const curl = \'curl -H "Authorization: Key $FAL_KEY" https://example.invalid\';',
    'const placeholder = "Authorization: Key <your-key>";',
    'const word = { authorization: "Key fal-test-key-for-fixtures" };',
    "headers.set('Authorization', 'Key your-fal-key-goes-here-please');",
    'const upper = "Authorization: Key TEST_KEY_FOR_THE_FIXTURES";',
    'const filler = "Authorization: Key xxxxxxxxxxxxxxxxxxxxxxxx";',
    '// Proper authorization, key rotation and storage are covered below.',
    `const id = '${randomUUID()}';`,
    `const short = '${randomUUID()}:${randomFrom(HEX, 31)}';`,
    `const counting = '${randomUUID()}:${HEX}${HEX}';`,
    '',
  ].join('\n');
  await commitFixtures(
    projectDir,
    {
      [FAL_PAIR_PROBE_FILE]: `FAL_KEY=${falKey}\n`,
      [HEADER_PROBE_FILE]: `${headers.lines.join('\n')}\n`,
      [CUSTOM_RULE_CONTROL_FILE]: controls,
    },
    'test: plant the custom-rule secret-scan fixtures',
  );
  return [falKey, ...headers.values];
}

/** Worktree-relative path of the credential a merge commit alone adds. */
export const MERGE_ONLY_PROBE_FILE = 't3-merge-only.txt';

/**
 * `scan:secrets:history` ← a credential added only while resolving a merge.
 *
 * `main` and a side branch each gain a clean commit; the merge of the two then adds
 * {@link MERGE_ONLY_PROBE_FILE}, which no parent holds. `git log -p` prints no diff
 * for a merge commit unless asked (`-m`), so a history scan without a merge pass
 * reads every commit and reports nothing.
 *
 * @returns the planted credential and the merge commit's id.
 */
export async function mutateMergeOnlySecret(projectDir: string): Promise<{ secret: string; merge: string }> {
  await commitFixtures(projectDir, { 't3-main.txt': 'main\n' }, 'test: a main commit');
  await mustGit(projectDir, ['checkout', '-q', '-b', 't3-side', 'HEAD~1']);
  await commitFixtures(projectDir, { 't3-side.txt': 'side\n' }, 'test: a side commit');
  await mustGit(projectDir, ['checkout', '-q', 'main']);
  await mustGit(projectDir, ['merge', '--no-ff', '--no-commit', 't3-side']);
  const secret = generateSecretFixture();
  await commitFixtures(
    projectDir,
    { [MERGE_ONLY_PROBE_FILE]: secretProbeContent(secret) },
    'test: merge t3-side, adding a credential in the merge itself',
  );
  const parents = await mustGit(projectDir, ['rev-list', '--parents', '-n', '1', 'HEAD']);
  const [merge, ...parentIds] = parents.trim().split(' ');
  if (merge === undefined || parentIds.length !== 2) {
    throw new Error(`negative mutation no-op: HEAD is not a two-parent merge: ${parents}`);
  }
  for (const parent of parentIds) {
    const inParent = await git(projectDir, ['cat-file', '-e', `${parent}:${MERGE_ONLY_PROBE_FILE}`]);
    if (inParent.exitCode === 0) {
      throw new Error(`negative mutation no-op: parent ${parent} already holds ${MERGE_ONLY_PROBE_FILE}`);
    }
  }
  return { secret, merge };
}

async function mustGit(projectDir: string, args: string[]): Promise<string> {
  const run = await git(projectDir, args);
  if (run.exitCode !== 0) {
    throw new Error(`negative mutation failed: git ${args.join(' ')} (exit ${run.exitCode}):\n${run.output}`);
  }
  return run.stdout;
}

/**
 * `openapi:manifest:check` ← add a worker route absent from `packages/openapi/
 * config.yaml`. `check-manifest-coverage` walks `edge/workers/*` for any
 * `package.json` carrying an `openapi:codegen` script and asserts each is
 * listed in the config. A fresh worker dir with the right script shape +
 * absent from the config is the negative.
 */
export async function mutateOpenapiManifestMissing(projectDir: string): Promise<void> {
  const probeDir = path.join(projectDir, 'edge', 'workers', 't3-probe');
  await mkdir(probeDir, { recursive: true });
  await writeFile(
    path.join(probeDir, 'package.json'),
    JSON.stringify(
      {
        name: '@worker/t3-probe',
        version: '0.0.0',
        private: true,
        scripts: { 'openapi:codegen': 'echo t3-manifest-probe' },
      },
      null,
      2,
    ) + '\n',
    'utf-8',
  );
}

// ─── website checks ─────────────────────────────────────────────────────────

/**
 * FE `build` ← a build-breaking import. Astro `build` resolves every import; an
 * import of a non-existent module makes Vite fail the build.
 */
export async function mutateWebsiteBuild(projectDir: string, name: string): Promise<void> {
  const seo = path.join(projectDir, websiteDir(name), 'src/utils/seo.ts');
  await appendOrThrow(
    seo,
    '\n// T3 negative — build-breaking import.\n' + "import '../this-module-does-not-exist.js';\n",
  );
}

/**
 * The utility classes the Tailwind scan-boundary fixture plants, one per file
 * the scan must or must not reach.
 *
 * Arbitrary arbitrary-value utilities on purpose: nothing in the starter uses a
 * `13px`/`17px`/`19px`/`23px` top margin, so no selector here can reach the
 * stylesheet by any route except the scan that found the file it was written
 * into.
 */
export const TAILWIND_SCAN_PROBES = {
  /** Written under `scripts/` — build tooling. Must NOT reach the stylesheet. */
  buildTooling: 'mt-[13px]',
  /** Written under `src/` as `.ts` — real page source. MUST reach the stylesheet. */
  pageSource: 'mt-[17px]',
  /** Written under `src/` as `.md` — a content document. MUST reach the stylesheet. */
  pageMarkdown: 'mt-[19px]',
  /** Written under `src/` as `.html` — a raw partial. MUST reach the stylesheet. */
  pageHtml: 'mt-[23px]',
} as const;

/**
 * FE Tailwind scan boundary ← one probe utility in build tooling and one in page
 * source (gco-devkit#217).
 *
 * This is a DIFFERENTIAL fixture, not a one-sided negative. Asserting only that
 * the build-tooling probe is absent passes on a build that emitted nothing at
 * all — a broken stylesheet, a failed build, a stale `dist/` — so the page-source
 * probe is planted in the same copy and the same build, and it must be PRESENT.
 * One selector in, one out, from one build: that pair is what distinguishes "the
 * scan is bounded" from "the scan is dead".
 *
 * The `src/` probes go in plain files rather than pages: they prove the glob
 * covers the extension list it declares, and they need no component to render.
 * There is one per extension whose loss is silent — `.ts` for module source,
 * `.md` for a content document and `.html` for a raw partial. One probe per
 * extension is what makes the row read the glob's LIST rather than its base:
 * a `.ts`-only fixture is satisfied by a glob whose extension list is `ts`
 * alone and says nothing about the `md` and `html` entries, which is exactly
 * how a content collection loses its utilities behind a green build
 * (gco-devkit#217).
 */
export async function mutateWebsiteTailwindScanProbes(
  projectDir: string,
  name: string,
): Promise<void> {
  const root = path.join(projectDir, websiteDir(name));
  const scriptsProbe = path.join(root, 'scripts', 't3-tailwind-scan-probe.ts');
  const sourceProbe = path.join(root, 'src', 't3-tailwind-scan-probe.ts');
  const markdownProbe = path.join(root, 'src', 't3-tailwind-scan-probe.md');
  const htmlProbe = path.join(root, 'src', 't3-tailwind-scan-probe.html');

  // `scripts/` and `src/` both ship in every website scaffold; if either has
  // moved, the fixture is aimed at nothing and must be re-aimed rather than
  // silently creating a new tree.
  if (!(await isDirectory(path.join(root, 'scripts')))) missing(path.join(root, 'scripts'));
  if (!(await isDirectory(path.join(root, 'src')))) missing(path.join(root, 'src'));

  await writeFile(
    scriptsProbe,
    '// T3 fixture — a utility-looking string in BUILD TOOLING.\n' +
      `export const T3_BUILD_TOOLING_PROBE = '${TAILWIND_SCAN_PROBES.buildTooling}';\n`,
    'utf-8',
  );
  await writeFile(
    sourceProbe,
    '// T3 fixture — a utility-looking string in PAGE SOURCE.\n' +
      `export const T3_PAGE_SOURCE_PROBE = '${TAILWIND_SCAN_PROBES.pageSource}';\n`,
    'utf-8',
  );
  await writeFile(
    markdownProbe,
    '<!-- T3 fixture — a utility in a MARKDOWN content document. -->\n' +
      `Probe: <span class="${TAILWIND_SCAN_PROBES.pageMarkdown}">markdown</span>\n`,
    'utf-8',
  );
  await writeFile(
    htmlProbe,
    '<!-- T3 fixture — a utility in a RAW HTML partial. -->\n' +
      `<div class="${TAILWIND_SCAN_PROBES.pageHtml}">html</div>\n`,
    'utf-8',
  );
}

/**
 * The exact refusal workerd emits when a Worker entry module carries a named
 * export that is neither a function nor an `ExportedHandler` (gco-devkit#197).
 *
 * Every named export on the entry is registered as an entrypoint, so a plain
 * constant is a startup error, not a warning. Asserting this sentence — and not
 * merely "the Worker did not start" — is what stops a busy port, a missing
 * `dist/` or any other unrelated breakage standing in for the defect.
 */
export const WORKER_ENTRY_NON_HANDLER_REFUSAL =
  "Incorrect type for map entry 'COMPONENT_ROOT': the provided value is not of type 'function or ExportedHandler'";

/**
 * FE Worker boot ← a named non-handler export put back on the entry module
 * (gco-devkit#197).
 *
 * The fix moved `COMPONENT_ROOT` off `src/locale-router.ts` and into its own
 * module; this mutation puts a constant of that name back on the entry, which
 * is the pre-fix shape exactly. A build, `tsc`, `astro preview` and
 * `quality:local` all stay green on it — only booting the runtime refuses.
 */
export async function mutateWebsiteWorkerEntryNamedExport(
  projectDir: string,
  name: string,
): Promise<void> {
  await appendOrThrow(
    path.join(projectDir, websiteDir(name), 'src/locale-router.ts'),
    `\nexport const COMPONENT_ROOT = '/${name}/';\n`,
  );
}

/**
 * FE `format:check` ← a mis-indented file. `prettier --check` fails on any file
 * whose formatting differs. We badly-indent an existing source file.
 */
export async function mutateWebsiteFormat(projectDir: string, name: string): Promise<void> {
  const seo = path.join(projectDir, websiteDir(name), 'src/utils/seo.ts');
  await appendOrThrow(
    seo,
    '\n          export const __t3FormatProbe        =        ' + "'mis-indented'   ;\n",
  );
}

/**
 * FE `lint:code` ← an eslint rule violation. `lint:code` is now check-only
 * (`eslint . --max-warnings 0`) and fails on ANY violation. We keep a
 * non-auto-fixable unused local (`no-unused-vars`, error-level) so the same
 * fixture also fails `lint:fix` / the pre-commit `eslint --fix` hook — an
 * auto-fixable violation would be silently repaired there.
 */
export async function mutateWebsiteLintCode(projectDir: string, name: string): Promise<void> {
  const seo = path.join(projectDir, websiteDir(name), 'src/utils/seo.ts');
  await appendOrThrow(
    seo,
    '\n// T3 negative — eslint no-unused-vars violation (non-fixable).\n' +
      'export function __t3LintProbe(): number {\n' +
      '  const t3UnusedLocalProbe = 42;\n' +
      '  return 1;\n}\n',
  );
}

/** The one rule {@link mutateWebsiteLintCss}'s payload trips under the shared config. */
export const LINT_CSS_NEGATIVE_RULE = 'declaration-block-single-line-max-declarations';

/**
 * FE `lint:css` ← a stylelint rule violation. We append a one-line rule with two
 * declarations to `global.css`. Under the shared config it trips exactly one
 * rule, {@link LINT_CSS_NEGATIVE_RULE}: the upper-case hex and property name are
 * not reported.
 */
export async function mutateWebsiteLintCss(projectDir: string, name: string): Promise<void> {
  const css = path.join(projectDir, websiteDir(name), 'src/styles/global.css');
  await appendOrThrow(
    css,
    '\n/* T3 negative — stylelint violation */\n' + '.t3-css-probe { color: #FFF ; COLOR: red; }\n',
  );
}

/**
 * The `.astro` file the `lint:css` units negatives write, relative to the
 * website. The template ships no `<style>` block, so the rows bring their own;
 * `src/layouts/` is a directory the template does ship, inside `lint:css`'s
 * `src/**` glob.
 */
export const UNITS_PROBE_ASTRO = 'src/layouts/UnitsProbe.astro';

/** The shared config's px font-size rule (`configs/stylelint/index.js`). */
export const PX_FONT_SIZE_RULE = 'declaration-property-unit-disallowed-list';

/**
 * Write {@link UNITS_PROBE_ASTRO} with one `<style>` declaration block.
 * `.title` is kebab-case, so `selector-class-pattern` stays quiet, and the
 * `src/**\/*.astro` override switches strict-value off: the only rule the block
 * can trip is the one the row names. Refuses when the file already exists or
 * `src/layouts/` is gone, so a template change cannot turn the write into a
 * no-op or an edit of a real layout.
 */
async function writeUnitsProbeAstro(
  projectDir: string,
  name: string,
  declarations: readonly string[],
): Promise<void> {
  const fe = path.join(projectDir, websiteDir(name));
  const layouts = path.join(fe, 'src/layouts');
  if (!(await isDirectory(layouts))) missing(layouts);
  const probe = path.join(fe, UNITS_PROBE_ASTRO);
  if (await isFile(probe)) {
    throw new Error(`negative mutation precondition failed: ${probe} already exists.`);
  }
  await writeFile(
    probe,
    [
      '<p class="title">Units probe</p>',
      '',
      '<style>',
      '  .title {',
      ...declarations.map((d) => `    ${d}`),
      '  }',
      '</style>',
      '',
    ].join('\n'),
    'utf-8',
  );
}

/** Insert `lines` at the top of `global.css`'s single `@theme {` block. */
async function patchThemeBlock(
  projectDir: string,
  name: string,
  lines: readonly string[],
): Promise<void> {
  const css = path.join(projectDir, websiteDir(name), 'src/styles/global.css');
  if (!(await isFile(css))) missing(css);
  await patchFile(css, (content) => {
    const opener = '\n@theme {\n';
    const at = content.indexOf(opener);
    if (at === -1 || content.includes(opener, at + 1)) {
      throw new Error(
        `negative mutation precondition failed: ${css} must hold exactly one ` +
          '`@theme {` block to patch.',
      );
    }
    const end = at + opener.length;
    return content.slice(0, end) + lines.map((l) => `  ${l}\n`).join('') + content.slice(end);
  });
}

/** FE `lint:css` ← a px `font-size` in an `.astro` `<style>` block. */
export async function mutateWebsiteCssPxFontSizeAstro(
  projectDir: string,
  name: string,
): Promise<void> {
  await writeUnitsProbeAstro(projectDir, name, ['font-size: 20px;']);
}

/** FE `lint:css` ← a px `--text-*` token in `global.css`'s `@theme`. */
export async function mutateWebsiteCssPxTextToken(projectDir: string, name: string): Promise<void> {
  await patchThemeBlock(projectDir, name, ['--text-lg: 18px;']);
}

/**
 * FE `lint:css` ← a disable comment with no `-- <reason>` over a px
 * `font-size` (`reportDescriptionlessDisables`). The comment does silence the
 * px rule, so the only problem left is the missing description.
 */
export async function mutateWebsiteCssDescriptionlessDisable(
  projectDir: string,
  name: string,
): Promise<void> {
  await writeUnitsProbeAstro(projectDir, name, [
    `/* stylelint-disable-next-line ${PX_FONT_SIZE_RULE} */`,
    'font-size: 20px;',
  ]);
}

/** The px token the allowed-exception positive adds, and its line. */
export const REASONED_PX_TOKEN = '--text-caption: 13px;';

/**
 * FE `lint:css` positive copy ← the allowed exception: a px `--text-*` token in
 * `@theme` under a disable comment WITH a reason (styling.md §5 Units).
 */
export async function mutateWebsiteCssReasonedPxToken(
  projectDir: string,
  name: string,
): Promise<void> {
  await patchThemeBlock(projectDir, name, [
    `/* stylelint-disable-next-line ${PX_FONT_SIZE_RULE} -- caption size fixed by the print spec */`,
    REASONED_PX_TOKEN,
  ]);
}

/**
 * FE `lint:astro` ← an `astro check` type error inside an `.astro` page. We
 * inject a type-invalid expression into the index page's frontmatter.
 */
export async function mutateWebsiteLintAstro(projectDir: string, name: string): Promise<void> {
  const page = localePageFile(projectDir, name, 'index.astro');
  await patchFile(page, (content) =>
    content.replace('---\n', '---\nconst __t3AstroProbe: number = "not a number";\n'),
  );
}

/**
 * FE `test:unit` ← a failing unit test. We add a `.unit.test.ts` whose
 * assertion is guaranteed false; vitest exits non-zero.
 */
export async function mutateWebsiteTestUnit(projectDir: string, name: string): Promise<void> {
  await writeFile(
    path.join(projectDir, websiteDir(name), 'src', 't3-negative.unit.test.ts'),
    [
      "import { describe, expect, it } from 'vitest';",
      "describe('T3 negative', () => {",
      "  it('is a deliberately failing unit test', () => {",
      '    expect(1).toBe(2);',
      '  });',
      '});',
      '',
    ].join('\n'),
    'utf-8',
  );
}

/**
 * The file the TypeScript coverage-drop mutations write: the website's under
 * `src/utils/`, the worker's under `src/`. Its rows find it in istanbul's report
 * by this name, so the drop is attributed to it.
 */
export const UNCOVERED_TS_FILE = 't3-uncovered.ts';

/** The file `mutateGoCoverageDrop` writes under `modules/health/`. */
export const UNCOVERED_GO_FILE = 't3_uncovered.go';

/**
 * FE `test:unit` coverage-drop ← an uncovered exported function. The website
 * vitest config enforces a 90% istanbul threshold over non-excluded production
 * code. Adding a sizeable exported function that NO test exercises drops
 * coverage below 90% and `vitest run --coverage` exits non-zero.
 *
 * The function lives in `src/utils/` (a covered, non-excluded path) and has
 * many uncovered branches so the threshold breach is unambiguous.
 */
export async function mutateWebsiteCoverageDrop(projectDir: string, name: string): Promise<void> {
  await writeFile(
    path.join(projectDir, websiteDir(name), 'src', 'utils', UNCOVERED_TS_FILE),
    UNCOVERED_TS_MODULE,
    'utf-8',
  );
}

/**
 * FE `test:integration` ← a failing integration test.
 */
export async function mutateWebsiteTestIntegration(
  projectDir: string,
  name: string,
): Promise<void> {
  await writeFile(
    path.join(projectDir, websiteDir(name), 'src', 't3-negative.integration.test.ts'),
    [
      "import { describe, expect, it } from 'vitest';",
      "describe('T3 negative integration', () => {",
      "  it('is a deliberately failing integration test', () => {",
      '    expect(true).toBe(false);',
      '  });',
      '});',
      '',
    ].join('\n'),
    'utf-8',
  );
}

/**
 * FE `a11y` ← an `<img>` without `alt`. The a11y check runs axe against the
 * built `dist/`; an image with no `alt` attribute is an axe violation.
 */
export async function mutateWebsiteA11y(projectDir: string, name: string): Promise<void> {
  const page = localePageFile(projectDir, name, 'index.astro');
  await patchFile(page, (content) =>
    content.replace(
      '<main class="mx-auto max-w-4xl p-8">',
      '<main class="mx-auto max-w-4xl p-8">\n    <img src="/logo.svg" />',
    ),
  );
}

/**
 * FE `a11y` ← three stacked 40px buttons — above axe's own 24px `target-size`
 * minimum, below foundation.md's 44px floor, so only the `.axe.json` `checks`
 * block can fail them.
 *
 * The wrapper is a flex column placed directly in `<main>`: flex children are
 * blockified, so axe evaluates them. A control whose nearest block ancestor
 * holds any other non-empty text (including the `<style>`/`<script>` Astro
 * injects beside an island) is treated as inline and never evaluated. Each
 * button carries text so `button-name` does not fire alongside.
 */
export async function mutateWebsiteA11yTargetSize(projectDir: string, name: string): Promise<void> {
  const page = localePageFile(projectDir, name, 'index.astro');
  const button = (n: number): string =>
    `<button type="button" class="btn" style="min-height:0;height:40px">Option ${n}</button>`;
  await patchFile(page, (content) =>
    content.replace(
      '<main class="mx-auto max-w-4xl p-8">',
      '<main class="mx-auto max-w-4xl p-8">\n    <div class="flex flex-col">' +
        [1, 2, 3].map(button).join('') +
        '</div>',
    ),
  );
}

/**
 * FE `seo:check` ← break a `<title>`. The SEO validator flags a title containing
 * a placeholder pattern (`untitled`).
 *
 * The home page's `_index.meta.ts` has no `title` (it is titled with the site's
 * name alone), so the mutation gives it one, through the `(t) => string` shape
 * `PageMeta` takes; every language's home page then builds the placeholder.
 */
export async function mutateWebsiteSeo(projectDir: string, name: string): Promise<void> {
  const meta = localePageFile(projectDir, name, '_index.meta.ts');
  await patchFile(meta, (content) =>
    content.replace(
      'export const meta = {\n',
      "export const meta = {\n  title: () => 'untitled',\n",
    ),
  );
}

/**
 * FE `build` (its `assert-build.ts` step) ← an emptied compiled catalog. Writes
 * `{}` over one non-default language's `public/_i18n/<tag>.json`, the file
 * `gco-i18n sync` compiles, and returns that tag: the build assert must name it.
 *
 * The caller runs the chain's last step, `tsx scripts/i18n/assert-build.ts`,
 * after a build, not `pnpm build` again: the build starts with `i18n:sync`,
 * which recompiles every catalog and would repair the mutation before the
 * assert read it.
 */
export async function mutateWebsiteEmptyCatalog(projectDir: string, name: string): Promise<string> {
  const catalogs = path.join(projectDir, websiteDir(name), 'public/_i18n');
  if (!(await isDirectory(catalogs))) missing(catalogs);
  const defaultLocale = await projectDefaultLocale(projectDir);
  const tag = (await readdir(catalogs))
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))
    .sort()
    .find((candidate) => candidate !== defaultLocale);
  if (tag === undefined) missing(path.join(catalogs, '<non-default tag>.json'));
  await patchFile(path.join(catalogs, `${tag}.json`), () => '{}\n');
  return tag;
}

/**
 * FE `test:build` (`head.build.test.ts`) ← a head tag without `stripIsolates`.
 * The preview image's alt goes into `og:image:alt` and `twitter:image:alt` as
 * `t('seo.ogImageAlt', { title })` itself, so every page, whose alt
 * interpolates the page title, carries U+2068/U+2069 in its head.
 */
export async function mutateWebsiteHeadIsolates(projectDir: string, name: string): Promise<void> {
  const layout = path.join(projectDir, websiteDir(name), 'src/layouts/BaseLayout.astro');
  await patchFile(layout, (content) =>
    content.replace(
      "stripIsolates(t('seo.ogImageAlt', { title }))",
      "t('seo.ogImageAlt', { title })",
    ),
  );
}

/**
 * FE `test:build` (`language-picker.build.test.ts`) ← one row's own name
 * without its `lang`. The header picker's row for `tag` keeps its link,
 * `hreflang` and the own name's `dir`, so the markup check must name that row.
 */
export async function mutateWebsitePickerRowLang(
  projectDir: string,
  name: string,
  tag: string,
): Promise<void> {
  const picker = path.join(projectDir, websiteDir(name), 'src/components/LanguagePicker.astro');
  await patchFile(picker, (content) =>
    content.replace(
      '<span lang={row.tag} dir={row.dir}>',
      `<span lang={row.tag === '${tag}' ? undefined : row.tag} dir={row.dir}>`,
    ),
  );
}

/**
 * FE `performance:page-weight` ← bloat the HTML document past budget.
 *
 * The checker gates on TRANSFER size (gzip -9 for compressible types), so the
 * payload must be incompressible or the mutation is vacuous — see
 * `perf-budget-breach.ts` for the full account of how the previous
 * repeated-prose fixture stopped breaching anything. `buildBudgetBreachingMarkup`
 * sizes itself against the live `/*` total budget and measures its own gzip -9
 * output, so this breaches the TOTAL budget (and, being all document bytes, the
 * `document` budget many times over) whatever the budgets are re-baselined to.
 *
 * Inlining the payload directly into the page is deliberate: the rendered HTML
 * document is measured unconditionally, whereas an external asset resolves
 * against the Astro `base` and might not be discovered at all.
 */
export async function mutateWebsitePerfBudget(projectDir: string, name: string): Promise<void> {
  const bloat = buildBudgetBreachingMarkup();
  const page = localePageFile(projectDir, name, 'index.astro');
  await patchFile(page, (content) => content.replace('</main>', `  ${bloat}</main>`));
}

/**
 * FE `performance:page-weight` ← bloat the probe `Counter` island's IMPORT GRAPH.
 * The caller installs the island first (`installProbeIsland`): the template
 * ships none.
 *
 * The sibling `mutateWebsitePerfBudget` above breaches through the rendered
 * HTML document, which the checker has measured since long before this tool
 * walked any graph. This one breaches through payload the page reaches ONLY by
 * following `<astro-island component-url>` into an emitted chunk and lexing that
 * chunk's imports: nothing in the markup references the payload module, and the
 * HTML document does not grow at all. It is therefore the only negative that
 * fails if island discovery or the import walk regresses.
 *
 * WHY A DYNAMIC `import()`. A static import of the payload gets INLINED into the
 * island's own entry chunk by Rollup (measured: the entry grows, no new file
 * appears), which proves island-entry discovery but never exercises the walk. A
 * dynamic import forces its own chunk, reachable only by lexing the entry — so
 * the payload lands in `javascript` via `discoveredVia: 'import-dynamic'` and
 * both mechanisms are covered across the two negatives. The
 * checker counts eager and deferred island payload in one number, so a deferred
 * chunk is gated exactly like an eager one.
 *
 * The mutation asserts nothing itself; it is the check that must fail. Both
 * `replace` anchors are load-bearing — `patchFile` throws on a no-op transform,
 * so a template edit that moves either one surfaces loudly instead of leaving a
 * negative that silently stopped breaching.
 */
export async function mutateWebsiteIslandPayload(projectDir: string, name: string): Promise<void> {
  const fe = path.join(projectDir, websiteDir(name));
  const islandDir = path.join(fe, 'src/modules/counter/components');
  await writeFile(
    path.join(islandDir, `${ISLAND_PAYLOAD_MODULE}.ts`),
    buildIslandPayloadModule(),
    'utf-8',
  );
  await patchFile(path.join(islandDir, 'Counter.svelte'), (content) =>
    content.replace(
      '    count += 1;',
      '    count += 1;\n' +
        `    void import('./${ISLAND_PAYLOAD_MODULE}').then((payload) => {\n` +
        '      if (payload.islandPayloadChecksum(count) < 0) count -= 1;\n' +
        '    });',
    ),
  );
}

/**
 * Page path the React-fallback proof's probe page builds to.
 *
 * NOT `/react-probe`. Astro is configured with `base: '/<componentName>'`, and
 * the probe page is written below `src/pages/<defaultLocale>/`, so the checker's
 * `htmlFileToPagePath` yields
 * `/<componentName>/<defaultLocale>/react-probe`. A per-page budget entry keyed
 * `/react-probe` matches nothing and falls through to `/*`. The
 * override has to be keyed on the real path, and the proof exercises
 * both keys to show the difference is real rather than asserted.
 */
export function reactProbePagePath(websiteName: string, defaultLocale: string): string {
  return `/${websiteName}/${defaultLocale}/react-probe`;
}

/**
 * Route key of the probe page: its `_<page>.meta.ts` sibling, and the final URL
 * segment every built locale variant of the page shares (`builtPagePaths`).
 */
export const REACT_PROBE_ROUTE = 'react-probe';

/**
 * FE `performance:page-weight` ← add a sanctioned React fallback island page.
 *
 * The automated evidence for the page-weight policy: island JS lands in `javascript`
 * against a Svelte-sized `script` budget, so a React island page FAILS until an
 * explicit per-page budget entry is added. That policy is the whole reason the
 * budget was not raised to fit React, and a policy with no regression coverage
 * decays — it was once checked by hand only.
 *
 * This writes the page only. The budget override is a separate step
 * (`setPageWeightBudgetOverride`) so one build serves every leg of the proof:
 * the same bytes fail with no entry, still fail with a wrongly-keyed entry, and
 * pass with a correctly-keyed one.
 *
 * The `_<page>.meta.ts` sibling is mandatory, not decorative: the OG endpoint's
 * build-time `assertEveryAstroPageHasMeta` invariant throws for any
 * `src/pages/*.astro` without one, and the build would fail before the gate ran.
 *
 * The page sits in the static `src/pages/<defaultLocale>/` directory beside the
 * `[locale]` route, so it builds once, in the default language: one page, one
 * budget key.
 */
export async function mutateWebsiteReactIsland(projectDir: string, name: string): Promise<void> {
  const fe = path.join(projectDir, websiteDir(name));
  const moduleDir = path.join(fe, 'src/modules/react-probe');
  await mkdir(moduleDir, { recursive: true });
  await writeFile(
    path.join(moduleDir, 'ReactProbe.tsx'),
    [
      "import { useState } from 'react';",
      '',
      'export function ReactProbe({ label = "Count" }: { label?: string }) {',
      '  const [count, setCount] = useState(0);',
      '  return (',
      '    <button type="button" className="btn btn-primary" onClick={() => setCount(count + 1)}>',
      '      {label}: {count}',
      '    </button>',
      '  );',
      '}',
      '',
    ].join('\n'),
    'utf-8',
  );

  const localeRoute = localePageFile(projectDir, name, 'index.astro');
  if (!(await isFile(localeRoute))) missing(localeRoute);
  const pagesDir = path.join(fe, 'src/pages', await projectDefaultLocale(projectDir));
  await mkdir(pagesDir, { recursive: true });
  await writeFile(
    path.join(pagesDir, `_${REACT_PROBE_ROUTE}.meta.ts`),
    [
      "import type { PageMeta } from '@/utils/og-image-options.ts';",
      '',
      'export const meta = {',
      "  title: () => 'react probe',",
      "  description: () => 'T3 React-fallback island probe page.',",
      '} satisfies PageMeta;',
      '',
    ].join('\n'),
    'utf-8',
  );
  await writeFile(
    path.join(pagesDir, `${REACT_PROBE_ROUTE}.astro`),
    [
      '---',
      "import BaseLayout from '@/layouts/BaseLayout.astro';",
      "import { DEFAULT_LOCALE } from '@/i18n/locales.ts';",
      "import { serverT } from '@/i18n/server-t.ts';",
      "import { ReactProbe } from '@/modules/react-probe/ReactProbe.tsx';",
      `import { meta } from './_${REACT_PROBE_ROUTE}.meta.ts';`,
      '',
      'const t = await serverT(DEFAULT_LOCALE);',
      '---',
      '',
      '<BaseLayout locale={DEFAULT_LOCALE} t={t} meta={meta}>',
      '  <main class="mx-auto max-w-4xl p-8">',
      '    <ReactProbe client:load label="Count" />',
      '  </main>',
      '</BaseLayout>',
      '',
    ].join('\n'),
    'utf-8',
  );
}

/**
 * One entry in a `performance-budgets.json` — Lighthouse's budget file format,
 * as both the checker and `.lighthouserc.cjs` read it. Only the keys this
 * mutator writes are modelled; entries it does not touch round-trip through
 * `JSON.parse`/`stringify` untouched.
 */
interface LighthouseBudgetEntry {
  path: string;
  resourceSizes?: { resourceType: string; budget: number }[];
}

/**
 * Add (or replace) a per-page entry in a scaffold's `performance-budgets.json`.
 *
 * The sanctioned escape hatch from the budget — an explicit, reviewable budget
 * entry for a page that legitimately ships more JS. Every budget is supplied by
 * the caller from what the page actually MEASURED, so the control leg never
 * hard-codes a byte count and never has to be re-tuned when the React runtime
 * changes size. That is not hypothetical: the same probe page measures 59 KB of
 * JS on a website-only scaffold and 115 KB on `full-multi-stack`.
 *
 * The caller must cover EVERY budget the page exceeds, not only the category it
 * is nominally about — a page over the `script` budget by enough is usually over
 * `total` as well, and an entry that lifts one but not the other still fails.
 *
 * @param entry - the budget entry's `path` key and its `resourceType` → KB map
 */
export async function setPageWeightBudgetOverride(
  projectDir: string,
  name: string,
  entry: { pagePath: string; budgetsKb: Readonly<Record<string, number>> },
): Promise<void> {
  const budgetsFile = path.join(projectDir, websiteDir(name), 'performance-budgets.json');
  await patchFile(budgetsFile, (content) => {
    const budgets = JSON.parse(content) as LighthouseBudgetEntry[];
    const kept = budgets.filter((b) => b.path !== entry.pagePath);
    kept.push({
      path: entry.pagePath,
      resourceSizes: Object.entries(entry.budgetsKb).map(([resourceType, budget]) => ({
        resourceType,
        budget,
      })),
    });
    return JSON.stringify(kept, null, 2) + '\n';
  });
}

/**
 * The copyleft probe the `scan:osv` licence negative injects.
 *
 * `pm2@5.4.3` is published, permanently resolvable through deps.dev, and
 * carries a definite copyleft SPDX identifier (`AGPL-3.0`) rather than
 * `UNKNOWN`. That distinction is the whole point: an `UNKNOWN` row is what a
 * metadata gap or a half-reachable deps.dev ALSO looks like, so a probe that
 * resolved to `UNKNOWN` could not tell a working gate from a broken lookup.
 * A concrete copyleft identifier can.
 *
 * It is deliberately NOT `ffmpeg-static`, the obvious copyleft candidate: the
 * scaffold's own `osv-scanner.toml` carries a baseline `license.ignore = true`
 * override for it, so injecting it would produce a mutation that detects
 * nothing and reports green — the exact false-confidence shape the no-op rule exists to
 * prevent. Before changing this probe, confirm the replacement is absent from
 * `templates/root/osv-scanner.toml.eta`.
 *
 * A published version's licence metadata does not change, so pinning the
 * version keeps the fixture stable.
 */
export const COPYLEFT_PROBE = {
  name: 'pm2',
  version: '5.4.3',
  /**
   * The identifier deps.dev reported for this exact version. Assertions check
   * the copyleft FAMILY (`/AGPL/`) and reject `UNKNOWN`, deliberately NOT this
   * exact string — deps.dev normalising to `AGPL-3.0-only` must not read as a
   * gate failure.
   */
  license: 'AGPL-3.0',
} as const;

/**
 * `scan:osv` (licence half) ← a copyleft dependency in the LOCKFILE.
 *
 * The predecessor of this mutation wrote a fake GPL package into a component's
 * `node_modules`. That worked against `license-checker-rseidelsohn`, which
 * walked installed packages, and is **completely inert** against OSV-Scanner:
 * osv-scanner reads lockfiles and resolves licences through the deps.dev API,
 * and never looks at `node_modules` at all. Porting the old mechanism verbatim
 * would have degraded the proof from "the gate fails on a bad licence" to "the
 * gate runs".
 *
 * So the injection point is the lockfile. `pnpm-lock.yaml` v9 declares resolved
 * packages in two maps — `packages:` (metadata) and `snapshots:` (the resolved
 * graph) — and osv-scanner reads the `name@version` keys. Adding the probe to
 * both is enough for it to be scanned; no install is required, and the
 * `resolution.integrity` value is never verified by the scanner. Both maps are
 * the PROJECT document's: from pnpm 12 the file opens with an env document
 * that has its own `packages:` (see `pnpm-lockfile-document.ts`).
 *
 * Deliberately NOT `pnpm install --lockfile-only`: the shared scaffolds resolve
 * first-party packages through `link:` overrides in
 * `pnpm-workspace.yaml` (written by `dev use-local-deps`), and `withMutatedCopy` works
 * on a fresh path, so a re-resolve would have to re-establish those links and
 * reach the private registry under its 7-day `minimumReleaseAge` gate. A
 * textual injection needs neither registry auth nor the added runtime.
 *
 * Mutates the ROOT lockfile — `scan:osv` runs `--recursive` from the project
 * root, so one injection covers the whole scan regardless of which components
 * a scenario selected.
 */
export async function mutateCopyleftLockfileEntry(projectDir: string): Promise<void> {
  const lockPath = path.join(projectDir, 'pnpm-lock.yaml');
  if (!(await isFile(lockPath))) missing(lockPath);
  const lock = await readFile(lockPath, 'utf-8');

  const key = `${COPYLEFT_PROBE.name}@${COPYLEFT_PROBE.version}`;
  if (lock.includes(`\n  ${key}:`)) {
    throw new Error(
      `negative mutation is a no-op: ${key} is ALREADY in the scaffold's ` +
        `pnpm-lock.yaml, so injecting it proves nothing. Pick a probe the ` +
        `scaffold does not depend on (see COPYLEFT_PROBE).`,
    );
  }

  // Both maps are top-level keys of the project document. Insert immediately
  // after each header so the mutation does not depend on alphabetical placement.
  const inject = (text: string, section: string, entry: string): string => {
    const { start, end } = projectLockfileRange(text);
    const header = `\n${section}:\n`;
    const at = text.slice(start, end).indexOf(header) + start;
    if (at === start - 1) {
      throw new Error(
        `negative mutation target missing: no \`${section}:\` section in ` +
          `${lockPath}. The pnpm lockfile format changed; the licence ` +
          `negative needs a new injection point.`,
      );
    }
    const after = at + header.length;
    return text.slice(0, after) + entry + text.slice(after);
  };

  let mutated = inject(
    lock,
    'packages',
    `\n  ${key}:\n    resolution: {integrity: sha512-t3CopyleftProbe}\n`,
  );
  mutated = inject(mutated, 'snapshots', `\n  ${key}: {}\n`);

  await writeFile(lockPath, mutated, 'utf-8');
}

// ─── website Svelte-island checks ───────────────────────────────────────────
//
// The template ships no island: these mutate the probe island the caller
// installs into its copy first (`installProbeIsland`). `patchFile` throws when
// the island is absent, so a caller that forgot the install fails loudly.

/** The probe island's `.svelte` source, relative to its website. */
export const SVELTE_ISLAND_FILE = 'src/modules/counter/components/Counter.svelte';

/** Path to the probe island's `.svelte` source in a website. */
function svelteIsland(projectDir: string, name: string): string {
  return path.join(projectDir, websiteDir(name), SVELTE_ISLAND_FILE);
}

/** Path to the probe island's co-located `@testing-library/svelte` unit test. */
function svelteIslandTest(projectDir: string, name: string): string {
  return path.join(
    projectDir,
    websiteDir(name),
    'src/modules/counter/components/Counter.unit.test.ts',
  );
}

/**
 * FE `lint:svelte` ← a `svelte-check` type error inside the probe island.
 * `lint:svelte` runs `svelte-check --tsconfig ./tsconfig.json`, which deep-
 * typechecks the island's `<script lang="ts">`. Annotating `count` as `number`
 * while initializing it from `$state('...')` (a `string`) is a TS2322 that
 * svelte-check reports as an ERROR → non-zero exit. `count` stays referenced
 * (template + `increment`), so the ONLY diagnostic is the initializer mismatch,
 * making the failure attributable to the type gate rather than an incidental
 * unused-symbol error.
 */
export async function mutateWebsiteSvelteLint(projectDir: string, name: string): Promise<void> {
  await patchFile(svelteIsland(projectDir, name), (content) =>
    content.replace(
      'let count = $state(0);',
      "let count: number = $state('T3 negative -- not a number');",
    ),
  );
}

/**
 * FE Svelte unit test ← break the co-located `@testing-library/svelte`
 * assertion. `test:unit` collects `Counter.unit.test.ts` (a `.svelte` island
 * test); flipping the expected button text to an impossible value makes the
 * render assertion fail → vitest exits non-zero. The negative partner to the
 * file-attributed positive: it proves the `.svelte` island test is
 * actually EXECUTED, not merely present in a suite whose other tests pass.
 */
export async function mutateWebsiteSvelteTest(projectDir: string, name: string): Promise<void> {
  await patchFile(svelteIslandTest(projectDir, name), (content) =>
    content.replace('`${label}: 0`', '`${label}: 999`'),
  );
}

/**
 * FE `lint:code` (`local/module-boundary`) ← a deep cross-module import inside a
 * `.svelte` file. The modulith rule forbids reaching past a module barrel;
 * `@/modules/orders/internal` is a deep cross-module path. The rule matches the
 * import SOURCE STRING (not module resolution — mirroring
 * `mutateMobileRestrictedImport`), so it fires deterministically whether or not
 * `orders` exists. This guards a SILENT HOLE: if the
 * `.svelte` ESLint block's parser / `files` glob were mis-scoped, the boundary
 * rule would pass vacuously on zero `.svelte` files. A side-effect import has no
 * binding, so `no-unused-vars` never pre-empts it — the ONLY error is
 * `module-boundary`.
 */
export async function mutateWebsiteSvelteBoundary(projectDir: string, name: string): Promise<void> {
  await patchFile(svelteIsland(projectDir, name), (content) =>
    content.replace(
      "import type { CounterProps } from '../types';",
      "import type { CounterProps } from '../types';\n" +
        '  // T3 negative -- forbidden deep cross-module import (module-boundary).\n' +
        "  import '@/modules/orders/internal';",
    ),
  );
}

/**
 * FE `lint:code` (`svelte/valid-compile`) ← a static a11y violation in a
 * `.svelte` file. eslint-plugin-svelte ships NO a11y rule category, so the
 * ENTIRE static a11y net for `.svelte` is the Svelte compiler's `a11y_*`
 * warnings, promoted to gating errors by `svelte/valid-compile: error` in the
 * `.svelte` ESLint block. An `<img>` with no `alt` triggers
 * `a11y_missing_attribute` → `lint:code` exits non-zero. This is the sole
 * repeatable proof that the `.svelte` static-a11y gate fires.
 */
export async function mutateWebsiteSvelteA11y(projectDir: string, name: string): Promise<void> {
  await patchFile(svelteIsland(projectDir, name), (content) =>
    content.replace(
      '</button>',
      '</button>\n\n' +
        '<!-- T3 negative -- <img> without alt (a11y_missing_attribute). -->\n' +
        '<img src="/logo.svg" />',
    ),
  );
}

/**
 * FE architecture fitness ← a `src/shared/` file that imports from `@/modules/`.
 * The scaffolded `src/architecture.unit.test.ts` shared-isolation check fails
 * when any `src/shared/**` file depends on a domain module (dependency must
 * flow downward only — modules may use shared infrastructure, never the
 * reverse). We write the violation into a `.svelte` file: WITHOUT the scanner's
 * `.svelte` extension it is INVISIBLE (`scanSourceFiles` skips it, `sharedFiles`
 * stays empty, the isolation check returns early and passes vacuously) — so
 * this negative doubles as the load-bearing proof that the scanner covers
 * `.svelte`. The probe is an ORPHAN (no test imports it), so the ONLY
 * `test:unit` failure is the fitness test's shared-isolation `expect.fail`,
 * never an incidental compile/module-resolution error — which keeps the
 * negative attributable to the fitness gate.
 *
 * Throws if the scaffold no longer emits the fitness test itself: without it
 * nothing scans `src/shared/`, and the negative would pass vacuously.
 */
export async function mutateWebsiteArchitectureFitness(
  projectDir: string,
  name: string,
): Promise<void> {
  const fitnessTest = path.join(projectDir, websiteDir(name), 'src', 'architecture.unit.test.ts');
  if (!(await isFile(fitnessTest))) missing(fitnessTest);

  const probe = path.join(
    projectDir,
    websiteDir(name),
    'src',
    'shared',
    'components',
    'T3SharedIslandProbe.svelte',
  );
  await mkdir(path.dirname(probe), { recursive: true });
  await writeFile(
    probe,
    [
      '<!-- T3 negative -- a src/shared/ island reaching into a domain',
      '     module. Shared infrastructure must not depend on modules',
      '     (architecture fitness: shared-infrastructure isolation). Authored as',
      '     .svelte so it also proves the fitness scanner covers .svelte. -->',
      '<script lang="ts">',
      "  import { Counter } from '@/modules/counter';",
      '  const probe = Counter;',
      '</script>',
      '',
      '{probe}',
      '',
    ].join('\n'),
    'utf-8',
  );
}

// ─── worker checks ───────────────────────────────────────────────────────────

/** worker `build` (wrangler dry-run) ← a build-breaking import. */
export async function mutateWorkerBuild(projectDir: string, name: string): Promise<void> {
  const index = path.join(projectDir, workerDir(name), 'src/index.ts');
  await appendOrThrow(
    index,
    '\n// T3 negative — build-breaking import.\n' +
      "import './this-worker-module-does-not-exist.js';\n",
  );
}

/**
 * worker `build` (its `i18n:check` step) ← an English message no other shipped
 * language has: a key added to `i18n/en.json` and never translated. The
 * Worker's own `i18n:sync` accepts the tree and compiles every other language's
 * catalog without the key; `gco-i18n check` is the step that refuses it.
 * Returns the key, which the refusal must name.
 */
export async function mutateUntranslatedMessage(projectDir: string): Promise<string> {
  const key = 'api.t3LanguageGateProbe';
  await patchFile(path.join(projectDir, 'i18n/en.json'), (content) => {
    const catalog = JSON.parse(content) as Record<string, unknown>;
    if (key in catalog) return content;
    catalog[key] = {
      message: 'Goodbye, {name}!',
      context: 'T3 negative: what the API answers when a client signs off; {name} is the caller.',
    };
    return `${JSON.stringify(catalog, null, 2)}\n`;
  });
  return key;
}

/** worker `format:check` ← a mis-indented file. */
export async function mutateWorkerFormat(projectDir: string, name: string): Promise<void> {
  const index = path.join(projectDir, workerDir(name), 'src/index.ts');
  await appendOrThrow(
    index,
    '\n      export const __t3WorkerFormatProbe   =   ' + "'mis-indented'  ;\n",
  );
}

/**
 * worker `lint:code` ← an eslint rule violation. `lint:code` is now check-only
 * (`eslint . --max-warnings 0`) and fails on ANY violation. We keep a
 * non-auto-fixable unused local (`no-unused-vars`, error-level) so the fixture
 * also fails `lint:fix` / the pre-commit `eslint --fix` hook.
 */
export async function mutateWorkerLintCode(projectDir: string, name: string): Promise<void> {
  const index = path.join(projectDir, workerDir(name), 'src/index.ts');
  await appendOrThrow(
    index,
    '\n// T3 negative — eslint no-unused-vars violation (non-fixable).\n' +
      'export function __t3WorkerLintProbe(): number {\n' +
      '  const t3UnusedLocalProbe = 42;\n' +
      '  return 1;\n}\n',
  );
}

/**
 * worker `openapi:codegen:check` ← edit a generated file to force drift.
 * `generate-check.mjs` snapshots `src/generated/orval` + `src/generated/clients`,
 * re-runs codegen, and fails on any diff. We mutate a generated file so the
 * regenerated output differs from the (now-edited) on-disk snapshot.
 */
export async function mutateWorkerCodegenDrift(projectDir: string, name: string): Promise<void> {
  const genDir = path.join(projectDir, workerDir(name), 'src', 'generated', 'orval');
  const files = await listTsRecursive(genDir);
  if (files.length === 0) {
    missing(`${genDir}/*.ts (no generated orval artifacts to drift)`);
  }
  // Append a comment to the first generated file — regeneration overwrites it,
  // so the snapshot taken before regen differs from the regenerated output.
  await appendFile(files[0]!, '\n// T3 negative — manual edit to a generated file.\n', 'utf-8');
}

/**
 * worker `lint:tsc` ← prepend an unused local to a generated file to trigger
 * TS6133 under `noUnusedLocals`. The negative partner of the new lint:tsc
 * post-codegen positive proof — exercises the path a real user hits when a
 * generated file regresses into unused-symbol shape (the failure mode
 * 0f7ab7c + 3e03457 closed for empty / manual-only specs).
 */
export async function mutateWorkerCodegenTsc6133(projectDir: string, name: string): Promise<void> {
  const genDir = path.join(projectDir, workerDir(name), 'src', 'generated', 'orval');
  const files = await listTsRecursive(genDir);
  if (files.length === 0) {
    missing(`${genDir}/*.ts (no generated orval artifacts to inject TS6133)`);
  }
  const target = files[0]!;
  const original = await readFile(target, 'utf-8');
  await writeFile(
    target,
    '// T3 negative — unused local triggers TS6133.\n' +
      'const __t3UnusedConst: number = 1;\n' +
      original,
    'utf-8',
  );
}

/** worker `test:unit` ← a failing unit test. */
export async function mutateWorkerTestUnit(projectDir: string, name: string): Promise<void> {
  await writeFile(
    path.join(projectDir, workerDir(name), 'tests', 't3-negative.unit.test.ts'),
    [
      "import { describe, expect, it } from 'vitest';",
      "describe('T3 negative', () => {",
      "  it('is a deliberately failing worker unit test', () => {",
      '    expect(1).toBe(2);',
      '  });',
      '});',
      '',
    ].join('\n'),
    'utf-8',
  );
}

/**
 * worker `test:unit` coverage-drop ← an uncovered exported function. The worker
 * vitest config enforces a 90% istanbul threshold (excluding `src/index.ts` and
 * `src/generated`). An uncovered exported module under `src/` drops coverage
 * below 90%.
 */
export async function mutateWorkerCoverageDrop(projectDir: string, name: string): Promise<void> {
  await writeFile(
    path.join(projectDir, workerDir(name), 'src', UNCOVERED_TS_FILE),
    UNCOVERED_TS_MODULE,
    'utf-8',
  );
}

/** worker `test:integration` ← a failing integration test. */
export async function mutateWorkerTestIntegration(projectDir: string, name: string): Promise<void> {
  await writeFile(
    path.join(projectDir, workerDir(name), 'tests', 't3-negative.integration.test.ts'),
    [
      "import { describe, expect, it } from 'vitest';",
      "describe('T3 negative integration', () => {",
      "  it('is a deliberately failing worker integration test', () => {",
      '    expect(true).toBe(false);',
      '  });',
      '});',
      '',
    ].join('\n'),
    'utf-8',
  );
}

/**
 * worker `bundle-size:check` ← bloat the bundle past `MAX_BUNDLE_SIZE_KB`
 * (1536 KB). We add a large string constant the worker entrypoint imports, so
 * the wrangler bundle exceeds the limit.
 */
export async function mutateWorkerBundleBloat(projectDir: string, name: string): Promise<void> {
  const wk = path.join(projectDir, workerDir(name));
  // ~1.6 MB of string literal: past the 1536 KB limit on its own.
  const bloat = 'A'.repeat(1_600 * 1024);
  await writeFile(
    path.join(wk, 'src', 't3-bloat.ts'),
    `// T3 negative — oversized worker bundle.\n` + `export const T3_BLOAT = "${bloat}";\n`,
    'utf-8',
  );
  const index = path.join(wk, 'src/index.ts');
  await patchFile(
    index,
    (content) =>
      "import { T3_BLOAT } from './t3-bloat.js';\n" +
      content +
      '\n// Reference the bloat so the bundler keeps it.\n' +
      'export const __t3KeepBloat = T3_BLOAT.length;\n',
  );
}

// ─── mobile checks ─────────────────────────────────────────────────────────

/**
 * mobile `format:check` ← a mis-indented file. `prettier --check .` fails on any
 * file whose formatting differs. We badly-indent an always-present source file
 * (`src/utils/log.ts`).
 */
export async function mutateMobileFormat(projectDir: string, name: string): Promise<void> {
  const log = path.join(projectDir, mobileDir(name), 'src/utils/log.ts');
  await appendOrThrow(
    log,
    '\n        export const __t3MobileFormatProbe   =   ' + "'mis-indented'  ;\n",
  );
}

/**
 * mobile `lint:code` ← an eslint rule violation. `lint:code` is now check-only
 * (`eslint . --max-warnings 0`) and fails on ANY violation. We keep a
 * non-auto-fixable unused local (`@typescript-eslint/no-unused-vars`,
 * error-level) inside an exported function so the fixture also fails `lint:fix`
 * / the pre-commit `eslint --fix` hook. Appended to `src/utils/log.ts` (a
 * linted production source; `src/**` is where the strict TS config + the
 * modulith-boundary rule apply).
 */
export async function mutateMobileLintCode(projectDir: string, name: string): Promise<void> {
  const log = path.join(projectDir, mobileDir(name), 'src/utils/log.ts');
  await appendOrThrow(
    log,
    '\n// T3 negative — eslint no-unused-vars violation (non-fixable).\n' +
      'export function __t3MobileLintProbe(): number {\n' +
      '  const t3UnusedLocalProbe = 42;\n' +
      '  return 1;\n}\n',
  );
}

/**
 * mobile `lint:code` (filename convention) ← a test file that does NOT match the
 * `.(unit|integration|e2e).test.(ts|tsx)` naming convention. Jest discovery is
 * filename-driven (the unit project matches only `.unit.test.ts`/`.unit.test.tsx`
 * files), so a stray `foo.test.ts` would be SILENTLY SKIPPED by the runner — the
 * exact vacuity class the suite exists to catch. The mobile ESLint config's
 * `local/test-filename-pattern` rule (eslint.config.mjs.eta:98 — error-level,
 * applied to test files) is the lint-time backstop that makes a misnamed test
 * file FAIL `lint:code` instead of quietly never running. The file body is
 * otherwise prettier+eslint clean so the ONLY violation is the filename rule.
 */
export async function mutateMobileTestFilename(projectDir: string, name: string): Promise<void> {
  // `src/t3-badname.test.ts` matches the ESLint test-file glob (test files) —
  // firing `local/test-filename-pattern` — but does NOT match Jest's
  // `.unit.test` / `.integration.test` discovery globs, so it is exactly the
  // "silently-skipped test" shape.
  await writeFile(
    path.join(projectDir, mobileDir(name), 'src', 't3-badname.test.ts'),
    'export const probe = 1;\n',
    'utf-8',
  );
}

/**
 * The injected test's identity, shared by `mutateMobileTestUnit` and the row
 * that consumes it so the fixture and its assertion cannot drift apart.
 *
 * `failureHeading` is Jest's default-reporter failure marker for this test
 * (`<suite> › <test>`). It is the DISCRIMINATOR the row asserts on, and the
 * choice of the TEST NAME over the file name is the whole point: when a Jest
 * run dies before executing a test file — a missing preset peer, a broken
 * transform — Jest reports `Test suite failed to run` against the file PATH,
 * because it never learned what tests the file contains. The test name can
 * only reach the output if Jest collected AND executed this test. Pinning the
 * path would match both failure modes; pinning the name separates them.
 */
export const MOBILE_TEST_UNIT_PROBE = {
  suite: 'T3 negative',
  test: 'is a deliberately failing mobile unit test',
  get failureHeading(): string {
    return `${this.suite} › ${this.test}`;
  },
} as const;

/**
 * mobile `test:unit` ← a failing unit test. `test:unit` runs Jest
 * (`jest --config jest.unit.config.js --coverage`) over `*.unit.test.{ts,tsx}`;
 * a deliberately-failing assertion makes the run exit non-zero. Jest globals
 * (`describe`/`it`/`expect`) are ambient under the `jest-expo` preset — NO
 * `import` (unlike the Vitest scaffolds), so the fixture stays runnable.
 */
export async function mutateMobileTestUnit(projectDir: string, name: string): Promise<void> {
  await writeFile(
    path.join(projectDir, mobileDir(name), 'tests', 't3-negative.unit.test.ts'),
    [
      `describe('${MOBILE_TEST_UNIT_PROBE.suite}', () => {`,
      `  it('${MOBILE_TEST_UNIT_PROBE.test}', () => {`,
      '    expect(1).toBe(2);',
      '  });',
      '});',
      '',
    ].join('\n'),
    'utf-8',
  );
}

/**
 * mobile `build` (`expo export`) ← a build-breaking import. `expo export` bundles
 * the app with Metro (babel-preset-expo + the `react-native-worklets/plugin` +
 * Uniwind's Metro transform) into a Hermes bundle; an import of a non-existent
 * module makes Metro fail to resolve and the export exit non-zero. Appended to
 * the always-present home route `src/app/index.tsx` — guaranteed to sit in the
 * `expo-router/entry` module graph, so the broken edge is actually traversed.
 */
export async function mutateMobileBuild(projectDir: string, name: string): Promise<void> {
  const index = path.join(projectDir, mobileDir(name), 'src/app/index.tsx');
  await appendOrThrow(
    index,
    '\n// T3 negative — build-breaking import (unresolvable module).\n' +
      "import './this-module-does-not-exist';\n",
  );
}

/**
 * mobile `build` (`expo export`) ← the Tailwind token entry dropped OUT of the
 * module graph: delete the root layout's `import '../global.css';`.
 *
 * This is the gco-devkit#215 defect, reinstated. `metro.config.js` still
 * declares `withUniwindConfig({ cssEntryFile: './src/global.css' })`, so the
 * export keeps working — it exits 0 and emits a Hermes bundle exactly as
 * before. What changes is the bundle's CONTENTS: no token value from
 * `global.css` reaches it, and `src/uniwind-types.d.ts` is never generated.
 *
 * So the negative that consumes this mutation must NOT assert a non-zero exit.
 * Silence at exit 0 IS the defect; asserting the bundle no longer carries the
 * tokens is the only thing that separates a working styling pipeline from an
 * inert one.
 *
 * `patchFile` throws on a no-op, so this fails loudly if the template ever
 * stops emitting the import rather than silently mutating nothing.
 */
export async function mutateMobileTokenEntryImport(
  projectDir: string,
  name: string,
): Promise<void> {
  const layout = path.join(projectDir, mobileDir(name), 'src/app/_layout.tsx');
  await patchFile(layout, (content) => content.replace("import '../global.css';\n", ''));
}

/**
 * The OS strings {@link mutateMobileNativeKeys} adds: the key's name on its platform, and its English.
 *
 * The Android name carries an apostrophe, which `strings.xml` must escape or quote: unescaped, aapt2
 * refuses the file and the Android build stops, as it would for a translated `L'appli`. So the row
 * that reads it back fails on a writer that stops escaping (gco-devkit#1713). `gco-i18n sync` passes
 * it through to `native-strings/<tag>.json` unchanged.
 */
export const MOBILE_NATIVE_KEYS = {
  ios: { name: 'CFBundleDisplayName', english: 'Acme Rides iOS' },
  android: { name: 'app_name', english: "Acme's Rides Android" },
} as const;

/** The value {@link mutateMobileNativeKeys} writes for `platform` in the language `tag`. */
export function mobileNativeString(platform: keyof typeof MOBILE_NATIVE_KEYS, tag: string): string {
  const { english } = MOBILE_NATIVE_KEYS[platform];
  return tag === 'en' ? english : `${english} (${tag})`;
}

/**
 * mobile `eas-build-pre-install` ← one `native.ios.*` and one `native.android.*`
 * key, in the root catalog and in EVERY user-facing language. Returns those
 * languages' tags.
 *
 * A fresh scaffold has no `native.*` key, so its `expo-locales.json` names no
 * file and prebuild reads none: the order of sync and prebuild is unobservable
 * until the first native key exists (gco-devkit#933).
 *
 * Every language carries the keys because Expo's iOS writer RETURNS at the
 * first language whose `ios` map is empty (`@expo/config-plugins`
 * `build/ios/Locales.js`): with the keys in English alone, `ar` comes first
 * with an empty map and no `InfoPlist.strings` is written for any language,
 * synced or not. Measured on a real scaffold before this was written.
 *
 * The other languages hold `{ message, manual: true }`, the shape `gco-i18n`
 * keeps as a person's own value; a bare string there is refused by `sync` as a
 * hand edit of a file `translate` owns.
 */
export async function mutateMobileNativeKeys(projectDir: string, name: string): Promise<string[]> {
  const catalogFile = (tag: string): string => path.join(projectDir, 'i18n', `${tag}.json`);
  const readCatalog = async (file: string): Promise<Record<string, unknown>> => {
    if (!(await isFile(file))) missing(file);
    return JSON.parse(await readFile(file, 'utf-8')) as Record<string, unknown>;
  };
  const writeCatalog = (file: string, catalog: Record<string, unknown>) =>
    writeFile(file, `${JSON.stringify(catalog, null, 2)}\n`, 'utf-8');

  const expoLocales = path.join(projectDir, mobileDir(name), 'expo-locales.json');
  if (!(await isFile(expoLocales))) missing(expoLocales);
  const { supportedLocales: tags } = JSON.parse(await readFile(expoLocales, 'utf-8')) as {
    supportedLocales: string[];
  };
  if (!tags.includes('en') || tags.length < 2) {
    throw new Error(
      `${expoLocales} lists ${tags.length} language(s): the row needs English ` +
        'and at least one more — the scaffold shape changed; update the fixture.',
    );
  }

  for (const tag of tags) {
    const catalog = await readCatalog(catalogFile(tag));
    for (const platform of ['ios', 'android'] as const) {
      const key = `native.${platform}.${MOBILE_NATIVE_KEYS[platform].name}`;
      const message = mobileNativeString(platform, tag);
      catalog[key] =
        tag === 'en'
          ? { message, context: `The app's name under its icon on ${platform}.` }
          : { message, manual: true };
    }
    await writeCatalog(catalogFile(tag), catalog);
  }
  return tags;
}

/** The script the mobile template emitted before gco-devkit#933, which EAS runs AFTER prebuild. */
export const MOBILE_EAS_POST_INSTALL_SYNC = 'pnpm i18n:sync';

/**
 * mobile `eas-build-pre-install` ← the app's sync moved back to
 * `eas-build-post-install`, the gco-devkit#933 defect reinstated.
 *
 * The negative that consumes this must NOT assert a non-zero exit: prebuild
 * warns about each missing file and exits 0. Silence at exit 0 is the defect.
 *
 * `patchFile` throws on a no-op, so this fails loudly if the template stops
 * emitting the pre-install hook.
 */
export async function mutateMobileEasSyncAfterPrebuild(
  projectDir: string,
  name: string,
): Promise<void> {
  const pkg = path.join(projectDir, mobileDir(name), 'package.json');
  await patchFile(pkg, (content) =>
    content.replace(
      /^(\s*)"eas-build-pre-install": "[^"]*",$/m,
      `$1"eas-build-post-install": "${MOBILE_EAS_POST_INSTALL_SYNC}",`,
    ),
  );
}

/**
 * mobile `lint:code` (thin-route import restriction) ← a route file that imports
 * a FORBIDDEN deep module path. The mobile ESLint config's `no-restricted-imports`
 * block (eslint.config.mjs.eta section 6 — error-level, scoped to "src/app/**")
 * forbids routes from reaching past a module barrel (a deep "@/modules/<m>/<x>"
 * path) or importing the generated API client ("@/generated/..."), turning
 * "routes are a thin composition layer" into a hard gate and closing the
 * coverage inversion.
 *
 * We inject a DEEP module import ("@/modules/orders/internal"), NOT a bare
 * "@/generated/..." one: `full-multi-stack` mobile instances (`rider`/`driver`)
 * declare no `calls:` edge, so `src/generated/` is never produced — a generated
 * import would fail as an UNRESOLVED-import error, not the restricted-imports
 * rule, and vacuously pass the assertion for the WRONG reason.
 * `no-restricted-imports` matches the import SOURCE STRING with gitignore globs,
 * so the deep-module pattern fires deterministically whether or not the module
 * resolves — making `no-restricted-imports` the rule that trips.
 */
export async function mutateMobileRestrictedImport(
  projectDir: string,
  name: string,
): Promise<void> {
  const route = path.join(projectDir, mobileDir(name), 'src', 'app', 'index.tsx');
  await patchFile(
    route,
    (content) =>
      '// T3 negative — forbidden deep module import (no-restricted-imports).\n' +
      "import '@/modules/orders/internal';\n" +
      content,
  );
}

/**
 * mobile `lint:code` (color-literal ban) ← a component styled with a hardcoded
 * color. The mobile ESLint config's `no-restricted-syntax` block
 * (eslint.config.mjs.eta §7 — error-level, scoped to `src/**`) bans color
 * literals (`#hex`/`rgb(`/`hsl(`) in `style` objects AND Tailwind arbitrary-value
 * color classes (`text-[#...]`/`bg-[rgb(...)]`) in `className` — the RN
 * replacement for the Stylelint token enforcement the platform switch dropped.
 * We inject a `text-[#ff0000]` arbitrary-value class as the
 * FIRST class in the Welcome screen's root `className`; the class string is
 * otherwise lint-clean, so the ONLY violation is the color rule — the failure is
 * attributable to `no-restricted-syntax`, not an incidental error.
 *
 * The anchor is the JSX attribute opener `className="` (never a token name like
 * `bg-background`, which ALSO appears in the file's doc comment — replacing that
 * would inject the class into a COMMENT, where it is not linted and the negative
 * would vacuously pass). `className="` appears only in real JSX (comments use a
 * backtick-quoted `className`), so the mutation always lands in linted code.
 */
export async function mutateMobileColorLiteral(projectDir: string, name: string): Promise<void> {
  const screen = path.join(projectDir, mobileDir(name), 'src', 'app', 'index.tsx');
  await patchFile(screen, (content) =>
    content.replace('className="', 'className="text-[#ff0000] '),
  );
}

/** The probe file {@link mutateMobileImportOrderProbe} writes, relative to the app. */
export const MOBILE_IMPORT_ORDER_PROBE = 'src/utils/t3-import-order-probe.ts';

/**
 * mobile `lint:code` (`import-x/order` classification) ← a source file whose
 * `@/` import precedes its `./` import, which is the correct order only while
 * `@/` is classified `internal`. The mobile ESLint config's
 * `import-x/internal-regex: '^@/'` setting is what classifies it; expo's
 * `import/*` resolver settings no longer reach the ordering rule. The file is
 * otherwise lint-clean, so an `import-x/order` finding on it can only be the
 * classification.
 */
export async function mutateMobileImportOrderProbe(
  projectDir: string,
  name: string,
): Promise<void> {
  await writeFile(
    path.join(projectDir, mobileDir(name), MOBILE_IMPORT_ORDER_PROBE),
    '// T3 probe: `@/` (internal) above `./` (sibling) is the configured order.\n' +
      "import { logger } from '@/utils/log';\n" +
      '\n' +
      "import { apiOrigin } from './env';\n" +
      '\n' +
      'export const t3ImportOrderProbe = [logger, apiOrigin];\n',
    'utf-8',
  );
}

/**
 * The control for {@link mutateMobileImportOrderProbe}: delete the mobile ESLint
 * config's `import-x/internal-regex` setting, so `@/` falls back to `unknown`,
 * which the configured groups order after `./`.
 */
export async function mutateMobileDropInternalRegex(
  projectDir: string,
  name: string,
): Promise<void> {
  await patchFile(path.join(projectDir, mobileDir(name), 'eslint.config.mjs'), (content) =>
    content.replace("    settings: { 'import-x/internal-regex': '^@/' },\n", ''),
  );
}

/**
 * mobile `lint:code` (`_layout.tsx` ordering override) ← two external imports of
 * the root layout swapped out of alphabetical order. The layout's polyfill
 * imports must run in side-effect order, so the mobile ESLint config switches
 * `import-x/order` off for that one file; this swap is what the override hides.
 */
export async function mutateMobileLayoutImportSwap(
  projectDir: string,
  name: string,
): Promise<void> {
  await patchFile(path.join(projectDir, mobileDir(name), 'src', 'app', '_layout.tsx'), (content) =>
    content.replace(
      "import { Stack } from 'expo-router';\nimport { StatusBar } from 'expo-status-bar';\n",
      "import { StatusBar } from 'expo-status-bar';\nimport { Stack } from 'expo-router';\n",
    ),
  );
}

/**
 * The control for {@link mutateMobileLayoutImportSwap}: delete the mobile ESLint
 * config's `src/app/_layout.tsx` override object, whatever rule keys it holds.
 */
export async function mutateMobileDropLayoutOverride(
  projectDir: string,
  name: string,
): Promise<void> {
  await patchFile(path.join(projectDir, mobileDir(name), 'eslint.config.mjs'), (content) =>
    content.replace(
      /\n {2}\{\n {4}files: \['src\/app\/_layout\.tsx'\],\n {4}rules: \{[^}]*\},\n {2}\},\n/,
      '\n',
    ),
  );
}

/**
 * The scaffolded test each type mutation must redden, and the test inside it,
 * as Jest's JSON report names them. Shared with the rows so the fixture and the
 * assertion cannot drift apart.
 */
export const MOBILE_TYPE_PROBES = {
  lineHeightFloor: {
    file: 'tests/line-height-floor.unit.test.ts',
    test: 'sets no line height below 1.5, nor one it cannot judge',
    /** The rule {@link mutateMobileLeadingBelowFloor} makes Tailwind emit, as the test reports it. */
    finding: '.leading-display { line-height: var(--leading-display) } -> 1.02',
  },
  fontCoverage: {
    file: 'tests/font-coverage.unit.test.ts',
    test:
      'finds every character a shipped language prints in each face ' + 'bundled for its script',
    /** The first face {@link mutateMobileFaceWithoutNnbsp} writes, relative to the app. */
    face: 'assets/fonts/t3-latin-without-nnbsp.ttf',
    /**
     * The second face {@link mutateMobileFaceWithoutNnbsp} writes, the one
     * `FALLBACK_ALLOWED` lets leave U+202F to the platform.
     */
    allowedFace: 'assets/fonts/t3-latin-without-nnbsp-allowed.ttf',
  },
} as const;

/**
 * mobile `test:unit` (no line height below 1.5) ← a display leading
 * token below the floor, `--leading-display: 1.02` in the app's `@theme`, worn
 * by the home screen's text. That text would have Thai marks and the acute of a
 * capital "É" cut on iOS, and `tests/line-height-floor.unit.test.ts` must refuse
 * the rule Tailwind compiles for it. The class is used as well as declared:
 * Tailwind emits a theme token only for a class the source names.
 */
export async function mutateMobileLeadingBelowFloor(
  projectDir: string,
  name: string,
): Promise<void> {
  const app = path.join(projectDir, mobileDir(name));
  await patchFile(path.join(app, 'src', 'global.css'), (content) =>
    content.replace('@theme {\n', '@theme {\n  --leading-display: 1.02;\n'),
  );
  await patchFile(path.join(app, 'src', 'app', 'index.tsx'), (content) =>
    content.replace('className="text-primary"', 'className="text-primary leading-display"'),
  );
}

/**
 * The committed face {@link mutateMobileFaceWithoutNnbsp} bundles: a cmap-only
 * font covering ASCII and U+00A0–U+024F, so it lacks U+202F and has "É".
 */
export const LATIN_WITHOUT_NNBSP_FIXTURE = path.join(
  PACKAGE_ROOT,
  'acceptance',
  'fixtures',
  'latin-without-nnbsp',
  'latin-without-nnbsp.ttf',
);

/**
 * mobile `test:unit` (font coverage) ← two bundled Latin faces without U+202F,
 * the character French puts in every number `Intl` prints, of which
 * `FALLBACK_ALLOWED` lets only the second, `allowedFace`, leave it to the
 * platform. Both are {@link LATIN_WITHOUT_NNBSP_FIXTURE}, listed for `Latn` in
 * `BUNDLED_FACES`. `tests/font-coverage.unit.test.ts` must name French's U+202F
 * against `face`, and not against `allowedFace`: an allowance keyed by script
 * would hide `face` too, and one the test ignores would name `allowedFace`.
 */
export async function mutateMobileFaceWithoutNnbsp(
  projectDir: string,
  name: string,
): Promise<void> {
  const app = path.join(projectDir, mobileDir(name));
  const { face, allowedFace } = MOBILE_TYPE_PROBES.fontCoverage;
  for (const file of [face, allowedFace]) {
    await mkdir(path.dirname(path.join(app, file)), { recursive: true });
    await copyFile(LATIN_WITHOUT_NNBSP_FIXTURE, path.join(app, file));
  }
  const faces = 'export const BUNDLED_FACES: Readonly<Record<string, readonly string[]>> = {};';
  const allowed =
    'export const FALLBACK_ALLOWED: Readonly<Record<string, readonly string[]>> = {};';
  await patchFile(path.join(app, 'src', 'utils', 'i18n', 'bundled-faces.ts'), (content) => {
    if (!content.includes(faces) || !content.includes(allowed)) return content;
    return content
      .replace(faces, faces.replace('{}', `{ Latn: ['${face}', '${allowedFace}'] }`))
      .replace(allowed, allowed.replace('{}', `{ '${allowedFace}': ['\\u202F'] }`));
  });
}

// ─── Go checks ───────────────────────────────────────────────────────────────

/** Go `fmt-check` ← an unformatted `.go` file (bad indentation gofmt rejects). */
export async function mutateGoFmt(projectDir: string, name: string): Promise<void> {
  const target = path.join(projectDir, goDir(name), 'modules', 'health', 'types.go');
  await appendOrThrow(
    target,
    '\n// T3 negative — gofmt violation (bad indentation).\n' +
      'func   __t3FmtProbe( )    {\n\t\t\t_  =  1\n}\n',
  );
}

/**
 * Go `lint` (golangci-lint) ← an unchecked-error / govet violation. We add a
 * function with an explicitly ignored error return (`errcheck`) — a default
 * golangci-lint linter flags it.
 */
export async function mutateGoLint(projectDir: string, name: string): Promise<void> {
  const target = path.join(projectDir, goDir(name), 'modules', 'health', 'types.go');
  await appendOrThrow(
    target,
    [
      '',
      '// T3 negative — unchecked error / govet violation.',
      'func __t3LintProbe() string {',
      '\tvar s = fmt.Sprintf("%d", "not an int") // govet: wrong Sprintf verb',
      '\treturn s',
      '}',
      '',
    ].join('\n'),
  );
  // `fmt` must be importable — append the import if not present.
  await patchFile(target, (content) => {
    if (content.includes('"fmt"')) return content + '';
    // types.go starts with `package health`; insert an import block after it.
    return content.replace(/package health\n/, 'package health\n\nimport "fmt"\n');
  });
}

/**
 * Go `openapi-codegen-check` ← a stale `pkg/api`. The make target re-runs
 * codegen and diffs `pkg/api`. Editing a generated `pkg/api` file makes the
 * regenerated output differ.
 */
export async function mutateGoCodegenStale(projectDir: string, name: string): Promise<void> {
  const apiGen = path.join(projectDir, goDir(name), 'pkg', 'api', 'api.gen.go');
  await appendOrThrow(apiGen, '\n// T3 negative — manual edit to a generated file.\n');
}

/**
 * Go `test-cover` ← a failing test. We add a `_test.go` whose assertion fails;
 * `go test` exits non-zero, failing `make test-cover` before the 90% gate.
 */
export async function mutateGoTestFail(projectDir: string, name: string): Promise<void> {
  await writeFile(
    path.join(projectDir, goDir(name), 'modules', 'health', 't3_negative_test.go'),
    [
      'package health_test',
      '',
      'import "testing"',
      '',
      'func TestT3NegativeFailure(t *testing.T) {',
      '\tt.Fatal("T3 negative — deliberately failing Go test")',
      '}',
      '',
    ].join('\n'),
    'utf-8',
  );
}

/**
 * Go `test-cover` coverage-drop ← a large uncovered exported surface. `make
 * test-cover` enforces a 90% TOTAL-coverage gate. A fresh Go scaffold sits
 * near ~98%, so the fixture must add enough uncovered statements to a covered
 * package (`modules/health`) to pull the total below 90% — a handful of lines
 * is not enough. This emits many exported functions, each with several
 * uncovered statements, so the breach is unambiguous.
 */
export async function mutateGoCoverageDrop(projectDir: string, name: string): Promise<void> {
  const fns: string[] = [
    'package health',
    '',
    '// T3 coverage-drop fixture — a large exported surface NO test',
    '// exercises; its many uncovered statements pull `make test-cover` total',
    '// coverage below the 90% gate.',
    '',
  ];
  for (let i = 0; i < 24; i++) {
    fns.push(
      `func T3UncoveredProbe${i}(n int) string {`,
      '\tif n < -100 {',
      `\t\treturn "p${i}-huge-negative"`,
      '\t}',
      '\tif n < 0 {',
      `\t\treturn "p${i}-negative"`,
      '\t}',
      '\tif n == 0 {',
      `\t\treturn "p${i}-zero"`,
      '\t}',
      '\tif n < 10 {',
      `\t\treturn "p${i}-small"`,
      '\t}',
      '\tif n < 100 {',
      `\t\treturn "p${i}-medium"`,
      '\t}',
      '\tif n%2 == 0 {',
      `\t\treturn "p${i}-even"`,
      '\t}',
      `\treturn "p${i}-odd"`,
      '}',
      '',
    );
  }
  await writeFile(
    path.join(projectDir, goDir(name), 'modules', 'health', UNCOVERED_GO_FILE),
    fns.join('\n'),
    'utf-8',
  );
}

/**
 * FE `vrt:check` ← change a styled component. `vrt:check` compares rendered
 * screenshots against committed baselines; any visible DOM change produces
 * a pixel diff and `vrt:check` exits non-zero.
 *
 * Inject a large inline-styled block directly into the home page. We DON'T
 * route through `global.css` because Tailwind 4's JIT pipeline processes
 * appended top-level selectors unreliably; an inline `style=` on a DOM node
 * survives every CSS layer and occupies a guaranteed-large pixel region the
 * screenshot diff can't miss on any viewport.
 */
export async function mutateWebsiteVrtStyle(projectDir: string, name: string): Promise<void> {
  const page = localePageFile(projectDir, name, 'index.astro');
  await patchFile(page, (content) =>
    content.replace(
      '<main class="mx-auto max-w-4xl p-8">',
      '<main class="mx-auto max-w-4xl p-8">\n    ' +
        '<div style="background:#ff00ff;color:#00ff00;height:400px;' +
        'width:100%;font-size:96px;padding:40px;">' +
        'T3 VRT NEGATIVE PROBE' +
        '</div>',
    ),
  );
}

// ─── e2e checks ──────────────────────────────────────────────────────────────

/**
 * e2e `test:e2e` ← break a probed health endpoint. The full-stack scaffold's
 * smoke test (`smoke.e2e.test.ts`) probes `GET /edge/<name>/health` and asserts
 * `200 + body.status === 'healthy'`. Renaming the worker's `/health` route to
 * `/health-DISABLED` makes the probe return 404 and the smoke run exits
 * non-zero — without breaking the container build (the worker still compiles
 * and starts).
 */
export async function mutateWorkerHealthBroken(projectDir: string, name: string): Promise<void> {
  const index = path.join(projectDir, workerDir(name), 'src/index.ts');
  await patchFile(index, (content) =>
    content.replace("app.get('/health'", "app.get('/health-DISABLED-FOR-T3-NEGATIVE'"),
  );
}

/**
 * e2e `format:check` ← a mis-indented file (prettier).
 */
export async function mutateE2eFormat(projectDir: string): Promise<void> {
  const helper = path.join(projectDir, 'e2e', 'helpers', 'e2e-helpers.ts');
  await appendOrThrow(
    helper,
    '\n        export const __t3E2eFormatProbe    =     ' + "'mis-indented'   ;\n",
  );
}

/**
 * e2e `lint:code` ← an eslint rule violation. `lint:code` is now check-only
 * (`eslint . --max-warnings 0`) and fails on ANY violation. A non-auto-fixable
 * unused local (`no-unused-vars`, error-level) is robust for both `lint:code`
 * and `lint:fix`.
 */
export async function mutateE2eLintCode(projectDir: string): Promise<void> {
  const helper = path.join(projectDir, 'e2e', 'helpers', 'e2e-helpers.ts');
  await appendOrThrow(
    helper,
    '\n// T3 negative — eslint no-unused-vars violation (non-fixable).\n' +
      'export function __t3E2eLintProbe(): number {\n' +
      '  const t3UnusedLocalProbe = 42;\n' +
      '  return 1;\n}\n',
  );
}

// ─── Shared fixtures ─────────────────────────────────────────────────────────

/**
 * An exported TS module with many uncovered branches and NO accompanying test —
 * the coverage-drop fixture for both the website and the worker. Big enough
 * that, added to a small scaffold's coverage denominator, it pushes the
 * function/branch/line/statement ratios below the 90% istanbul threshold.
 */
const UNCOVERED_TS_MODULE = [
  '/**',
  ' * T3 coverage-drop fixture — an exported module NO test exercises.',
  ' * Its many uncovered branches drop istanbul coverage below the 90% gate.',
  ' */',
  '',
  'export function t3UncoveredClassify(n: number): string {',
  '  if (n < -100) return "huge-negative";',
  '  if (n < 0) return "negative";',
  '  if (n === 0) return "zero";',
  '  if (n < 10) return "small";',
  '  if (n < 100) return "medium";',
  '  if (n < 1000) return "large";',
  '  if (n % 2 === 0) return "huge-even";',
  '  return "huge-odd";',
  '}',
  '',
  'export function t3UncoveredFormat(label: string, value: number): string {',
  '  if (label.length === 0) return String(value);',
  '  if (value < 0) return `${label}: (${String(-value)})`;',
  '  if (value === 0) return `${label}: none`;',
  '  return `${label}: ${String(value)}`;',
  '}',
  '',
  'export function t3UncoveredReduce(values: number[]): number {',
  '  let total = 0;',
  '  for (const v of values) {',
  '    if (v > 0) {',
  '      total += v;',
  '    } else if (v < 0) {',
  '      total -= v;',
  '    } else {',
  '      total += 1;',
  '    }',
  '  }',
  '  return total;',
  '}',
  '',
].join('\n');

/** List `.ts` files recursively under a dir (absolute paths, sorted). */
async function listTsRecursive(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) await walk(abs);
      else if (e.name.endsWith('.ts')) out.push(abs);
    }
  }
  await walk(dir);
  return out.sort();
}
