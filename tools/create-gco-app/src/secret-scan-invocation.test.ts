import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fixtureContext } from './engine/template-fixture.js';
import { renderTemplate } from './engine/template.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const devkitRoot = path.resolve(packageRoot, '../..');
const templatePath = path.join(packageRoot, 'templates/root/package.json.eta');
const gitModes = ['scan:secrets:staged', 'scan:secrets:history'] as const;
const safeDirectoryArguments =
  '-e GIT_CONFIG_COUNT=2 ' +
  '-e GIT_CONFIG_KEY_0=safe.directory ' +
  '-e GIT_CONFIG_VALUE_0=/src ' +
  '-e GIT_CONFIG_KEY_1=safe.directory ' +
  '-e GIT_CONFIG_VALUE_1="$GL_GITDIR"';

/**
 * The host-side resolution of the index the hook was handed, pinned WHOLE.
 *
 * Three separate assignments, and the split between the second and the third is
 * load-bearing rather than stylistic. Collapsed into one
 * (`GL_INDEX="$(cd … && pwd -P)/$(basename …)"`), a missing directory makes the
 * inner `cd` fail while the assignment's exit status is `basename`'s — zero — so
 * the `&&` chain runs on with a truncated `/index.lock`. Measured: collapsed
 * yields `GL_INDEX=[/index.lock] rc=0`, split yields `rc=1` and stops the chain
 * before `docker run`.
 *
 * `${GIT_INDEX_FILE:-…}` treats an EMPTY value as unset on purpose. Forwarded
 * empty, in-container git treats the index as absent and reports every tracked
 * file deleted — a diff with no added lines, and so nothing for the scanner to
 * find. `:-` rather than `-` is what excludes that.
 *
 * Stopping the chain is necessary but not sufficient: `security-scanning.md` §1
 * requires a wrapper that cannot scan to SAY so. A bare `&&` break leaves the
 * caller only `cd: …: No such file or directory` on exit 1 — a shell diagnostic
 * that names no scan. Hence the explicit host-side message.
 */
const indexDirectoryAssertion =
  '|| { echo "scan:secrets:staged: the scan did not run - ' +
  'the index directory does not exist" >&2; exit 1; }';
const indexResolution =
  'GL_INDEX="${GIT_INDEX_FILE:-$(git rev-parse --path-format=absolute --git-dir)/index}" && ' +
  'GL_DIR="$(cd "$(dirname "$GL_INDEX")" && pwd -P)" ' +
  indexDirectoryAssertion +
  ' && GL_INDEX="$GL_DIR/$(basename "$GL_INDEX")"';

/**
 * What the container is told.
 *
 * The forwarded value is `$GL_INDEX` — the canonicalised path — and never
 * `$GIT_INDEX_FILE` raw. Git names the temporary index by `$PWD`, so in a
 * repository entered through a symlink (`/tmp/…` on macOS, `~/Code -> /Volumes/…`
 * anywhere) the raw spelling exists on the host and NOT in the container, whose
 * mount is at the realpath. Measured, forwarding it raw turns a clean
 * `git commit -a` into `the scan did not run` — a false refusal, which
 * `portfolio/rules/devops/security-scanning.md` §1 calls as disqualifying as
 * failing open.
 */
const forwardedIndexArgument = '-e GIT_INDEX_FILE="$GL_INDEX"';

/**
 * The staged state's identity: HEAD's oid, then the index entries, hashed.
 * One command, spelt the same on both sides (gco-devkit#570).
 *
 * Docker Desktop's file share serves a file git has just replaced by
 * lock-and-rename (`.git/index`, `.git/HEAD`, a branch ref) as the OLD inode for
 * about a second: `[ -r ]` succeeds, `open()` gets ENOENT, and the in-container
 * git reads an empty index — gitleaks then scans ~0 bytes and a staged credential
 * lands. The `[ -r ]` guard this replaced was green over that the whole time.
 *
 * - `ls-files -s -z`, not the index bytes: a stat-only rewrite (`git status`) or
 *   `index.skipHash` does not change it, so a clean commit is not refused.
 * - HEAD's oid: a stale branch ref makes HEAD unborn in the container, and
 *   `git diff --cached` would scan against the empty tree. `rev-parse -q
 *   --verify` prints nothing on an unborn HEAD (a root commit), on both sides.
 * - The host pins `GIT_INDEX_FILE="$GL_INDEX"`. An inherited EMPTY value makes
 *   `ls-files` list nothing with exit 0 (host git 2.50.1), and a stale container
 *   view also lists nothing, so the two would MATCH on the defect.
 * - `ls-files` is status-checked on its own first: a pipeline reports only its
 *   last command, and its raw output never goes into a variable (command
 *   substitution drops NULs).
 */
const hostIdentity =
  'GL_STATE_ID="$({ git rev-parse -q --verify HEAD; GIT_INDEX_FILE="$GL_INDEX" git ls-files -s -z; } | ' +
  'git hash-object --no-filters --stdin)"';
const hostUnreadableAssertion =
  '|| { echo "scan:secrets:staged: the scan did not run - ' +
  'the index git handed the hook was not readable on the host" >&2; exit 1; }';
const hostStep =
  '[ -f "$GL_INDEX" ] && [ -r "$GL_INDEX" ] && ' +
  'GIT_INDEX_FILE="$GL_INDEX" git ls-files -s -z >/dev/null && ' +
  hostIdentity +
  ' ' +
  hostUnreadableAssertion;
const forwardedIdentityArgument = '-e GL_STATE_ID="$GL_STATE_ID"';

/**
 * In the container: refuse an identity that never arrived, then wait — 50
 * attempts, 0.1 s apart — until the repository is readable AND a private copy of
 * the forwarded index carries the host's identity. The view heals in about 0.7 s
 * (measured, 7 retries, 4/4). Exhausted, the message names which limb failed.
 *
 * The copy, not the forwarded path, is what the identity is taken from and what
 * gitleaks reads: an index writer (`git status`, an editor's) that renames a new
 * index in after the match re-opens the stale view under gitleaks' own read, and
 * the scan passed a staged credential on 3 of 42 commits measured that way. A
 * copy in the container's own `/tmp` has no second read to go stale.
 */
const emptyIdentityAssertion =
  '[ -n "$GL_STATE_ID" ] || { echo "scan:secrets:staged: the scan did not run - ' +
  'no staged-state identity reached the container" >&2; exit 1; }';
const snapshotStep =
  'GL_IDX="$(mktemp)" || { echo "scan:secrets:staged: the scan did not run - ' +
  'no private copy of the index could be made inside the container" >&2; exit 1; }';
const containerIdentity =
  '"$({ git rev-parse -q --verify HEAD; GIT_INDEX_FILE="$GL_IDX" git ls-files -s -z; } 2>/dev/null | ' +
  'git hash-object --no-filters --stdin)"';
const repositoryUnreadableMessage =
  'echo "scan:secrets:staged: the scan did not run - ' +
  'the repository was not readable inside the container" >&2; exit 1;';
const indexNotSeenMessage =
  'echo "scan:secrets:staged: the scan did not run - ' +
  'the container did not see the index git handed the hook" >&2; exit 1;';
const boundedWait =
  'n=0; until git rev-parse --git-dir >/dev/null 2>&1 && cp "$GIT_INDEX_FILE" "$GL_IDX" 2>/dev/null && [ ' +
  containerIdentity +
  ' = "$GL_STATE_ID" ]; do n=$((n+1)); [ "$n" -le 50 ] || { rm -f "$GL_IDX"; ' +
  'git rev-parse --git-dir >/dev/null 2>&1 || { ' +
  repositoryUnreadableMessage +
  ' }; ' +
  indexNotSeenMessage +
  ' }; sleep 0.1; done';

/**
 * A matching identity makes the index trustworthy, not every later object read:
 * gitleaks v8.30.1 prints `ERR [git] fatal: unable to read …`, `no leaks found`
 * and exits 0 when git fails under it (measured). So its output is captured as
 * `scan:secrets:history` captures it, and any `ERR ` or `fatal:` line refuses,
 * whatever the exit code. Never a scanned-bytes assertion (§4).
 */
const gitReadAssertion =
  'if printf "%s\\n" "$GL_OUT" | grep -qE "(^| )ERR |fatal:"; then ' +
  'echo "scan:secrets:staged: the scan did not run - ' +
  'git could not read the repository inside the container" >&2; exit 1; fi';
const scanOfTheCopy = 'GL_OUT="$(GIT_INDEX_FILE="$GL_IDX" gitleaks git --staged . --redact --no-color --no-banner 2>&1)"';
const scanAndCheck =
  scanOfTheCopy +
  '; GL_EC=$?; rm -f "$GL_IDX"; ' +
  'printf "%s\\n" "$GL_OUT" >&2; ' +
  gitReadAssertion +
  '; exit "$GL_EC"';

/**
 * `scan:secrets:staged`, pinned as ONE whole string rather than a set of
 * substrings. Ordering is part of the contract here: the host identity must be
 * taken BEFORE `docker run`, both `-e` forwards must sit inside its argument
 * list, and in the container the empty-identity refusal comes first, then the
 * private copy, then the bounded wait, then the scan and its error check.
 */
const stagedScript =
  'GL_GITDIR="$(git rev-parse --path-format=absolute --git-common-dir)" && ' +
  indexResolution +
  ' && ' +
  hostStep +
  ' && docker run --rm -v "$PWD":/src -v "$GL_GITDIR":"$GL_GITDIR":ro -w /src ' +
  forwardedIndexArgument +
  ' ' +
  forwardedIdentityArgument +
  ' --user "$(id -u):$(id -g)" ' +
  safeDirectoryArguments +
  ' --entrypoint sh ghcr.io/gitleaks/gitleaks:v8.30.1 -c ' +
  "'" +
  emptyIdentityAssertion +
  '; ' +
  snapshotStep +
  '; ' +
  boundedWait +
  '; ' +
  scanAndCheck +
  "'";

async function scanScriptsFromTemplate(): Promise<Record<string, string>> {
  const rendered = await renderTemplate(templatePath, fixtureContext);
  return (JSON.parse(rendered) as { scripts: Record<string, string> }).scripts;
}

async function scanScriptsFromDevkitRoot(): Promise<Record<string, string>> {
  const source = await readFile(path.join(devkitRoot, 'package.json'), 'utf8');
  return (JSON.parse(source) as { scripts: Record<string, string> }).scripts;
}

describe('Git-mode secret-scan invocation', () => {
  it('trusts only the mounted worktree and common Git directory', async () => {
    const scripts = await scanScriptsFromTemplate();

    for (const name of gitModes) {
      const script = scripts[name];
      expect(script, `${name} must be rendered`).toBeDefined();
      if (script === undefined) {
        throw new Error(`${name} was not rendered`);
      }
      expect(script).toContain('-v "$GL_GITDIR":"$GL_GITDIR":ro');
      expect(script).toContain(safeDirectoryArguments);
      expect(script.match(/GIT_CONFIG_KEY_[0-9]=safe\.directory/g)).toHaveLength(2);
      expect(script.match(/GIT_CONFIG_VALUE_[0-9]=/g)).toHaveLength(2);
      expect(script).not.toMatch(/GIT_CONFIG_VALUE_[0-9]=['"]?\*/);
      expect(script).toContain('git rev-parse --git-dir >/dev/null 2>&1');
    }
  });

  it('scans the staged state git handed the hook, and refuses when the container cannot see it', async () => {
    const scripts = await scanScriptsFromTemplate();

    expect(scripts['scan:secrets:staged']).toBe(stagedScript);
  });

  // The whole-value pin above is the contract; this one exists so a future red
  // NAMES the property that broke instead of printing two long strings.
  // Each element is a separate defect if it goes missing:
  it.each([
    ['the empty-safe default for an unset index', '${GIT_INDEX_FILE:-'],
    ['the canonicalisation, in its own assignment', 'GL_DIR="$(cd "$(dirname "$GL_INDEX")" && pwd -P)"'],
    ['the missing-directory refusal, with its message', indexDirectoryAssertion],
    ['the forwarded canonical path', forwardedIndexArgument],
    ['the host identity, over the index git handed the hook', hostIdentity],
    ['the host-unreadable refusal, with its message', hostUnreadableAssertion],
    ['the forwarded staged-state identity', forwardedIdentityArgument],
    ['the empty-identity refusal, with its message', emptyIdentityAssertion],
    ['the private copy of the index, with its refusal', snapshotStep],
    ['the bounded wait for the container to see the staged state', boundedWait],
    ['the scan of the copy, never of the forwarded path', scanOfTheCopy],
    ['the git-read-error refusal, with its message', gitReadAssertion],
  ])('keeps %s', async (_property, element) => {
    const scripts = await scanScriptsFromTemplate();

    expect(scripts['scan:secrets:staged']).toContain(element);
  });

  it('never forwards the raw GIT_INDEX_FILE spelling, and leaves history mode alone', async () => {
    const scripts = await scanScriptsFromTemplate();
    const staged = scripts['scan:secrets:staged'];
    const history = scripts['scan:secrets:history'];

    // `-e GIT_INDEX_FILE` must carry `$GL_INDEX`. `-e GIT_INDEX_FILE="$GIT_INDEX_FILE"`
    // and the bare passthrough `-e GIT_INDEX_FILE` are the false-refusal defect.
    expect(staged?.match(/-e GIT_INDEX_FILE(=\S*)?/g)).toEqual(['-e GIT_INDEX_FILE="$GL_INDEX"']);

    // History mode scans commits, not an index. Forwarding one there would pin a
    // scan of `main` to whatever index the caller happened to be holding.
    expect(history).toBeDefined();
    expect(history?.includes('GIT_INDEX_FILE')).toBe(false);
    expect(history?.includes('GL_INDEX')).toBe(false);
  });

  // With no `--log-opts`, gitleaks v8.30.1 runs `git log -p -U0 --full-history --all
  // --diff-filter=tuxdb`, which prints no diff for a merge commit: a credential added
  // only while resolving a merge was missed (measured). `-m` diffs each merge against
  // every parent, in the same single pass and the same report.
  it('scans merge-commit diffs in history mode', async () => {
    const scripts = await scanScriptsFromTemplate();
    const history = scripts['scan:secrets:history'];

    expect(history?.match(/gitleaks git [^)]*/g)).toEqual([
      'gitleaks git . --log-opts="--all -m" --redact --no-color --no-banner ' +
        '--report-format json --report-path /src/gitleaks.json 2>&1',
    ]);
  });

  it('keeps the devkit root mirror byte-identical to the rendered template', async () => {
    const [templateScripts, rootScripts] = await Promise.all([
      scanScriptsFromTemplate(),
      scanScriptsFromDevkitRoot(),
    ]);

    for (const name of gitModes) {
      expect(rootScripts[name]).toBe(templateScripts[name]);
    }
  });
});
