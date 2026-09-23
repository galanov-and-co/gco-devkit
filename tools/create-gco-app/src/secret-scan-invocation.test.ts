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
 * What the container is told, and the assertion that it can actually read it.
 *
 * The forwarded value is `$GL_INDEX` — the canonicalised path — and never
 * `$GIT_INDEX_FILE` raw. Git names the temporary index by `$PWD`, so in a
 * repository entered through a symlink (`/tmp/…` on macOS, `~/Code -> /Volumes/…`
 * anywhere) the raw spelling exists on the host and NOT in the container, whose
 * mount is at the realpath. Measured, forwarding it raw turns a clean
 * `git commit -a` into `the scan did not run` — a false refusal, which
 * `portfolio/rules/devops/security-scanning.md` §1 calls as disqualifying as
 * failing open.
 *
 * The `-r` test is the fail-closed half: an index genuinely outside both mounts
 * otherwise reproduces the exact defect this change closes — exit 0, nothing
 * scanned, `no leaks found`. The `git rev-parse --git-dir` pre-flight cannot see
 * it, because `rev-parse` never reads an index.
 */
const forwardedIndexArgument = '-e GIT_INDEX_FILE="$GL_INDEX"';
const indexReadableAssertion =
  '[ -r "$GIT_INDEX_FILE" ] || { echo "scan:secrets:staged: the scan did not run - ' +
  'the staged index was not readable inside the container" >&2; exit 1; }';

/**
 * `scan:secrets:staged`, pinned as ONE whole string rather than a set of
 * substrings. Ordering is part of the contract here: `-e GIT_INDEX_FILE` must sit
 * inside the `docker run` argument list, and the readability assertion must sit
 * AFTER the repository pre-flight and BEFORE `exec gitleaks`.
 */
const stagedScript =
  'GL_GITDIR="$(git rev-parse --path-format=absolute --git-common-dir)" && ' +
  indexResolution +
  ' && docker run --rm -v "$PWD":/src -v "$GL_GITDIR":"$GL_GITDIR":ro -w /src ' +
  forwardedIndexArgument +
  ' --user "$(id -u):$(id -g)" ' +
  safeDirectoryArguments +
  ' --entrypoint sh ghcr.io/gitleaks/gitleaks:v8.30.1 -c ' +
  "'git rev-parse --git-dir >/dev/null 2>&1 || { echo \"scan:secrets:staged: the scan did not run - " +
  'the repository was not readable inside the container" >&2; exit 1; }; ' +
  indexReadableAssertion +
  "; exec gitleaks git --staged . --redact --no-color --no-banner'";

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

  it('scans the index git handed the hook, canonicalised, and refuses when it cannot read it', async () => {
    const scripts = await scanScriptsFromTemplate();

    expect(scripts['scan:secrets:staged']).toBe(stagedScript);
  });

  // The whole-value pin above is the contract; this one exists so a future red
  // NAMES the property that broke instead of printing two 974-character strings.
  // Each element is a separate defect if it goes missing:
  it.each([
    ['the empty-safe default for an unset index', '${GIT_INDEX_FILE:-'],
    ['the canonicalisation, in its own assignment', 'GL_DIR="$(cd "$(dirname "$GL_INDEX")" && pwd -P)"'],
    ['the missing-directory refusal, with its message', indexDirectoryAssertion],
    ['the in-container readability assertion', indexReadableAssertion],
    ['the forwarded canonical path', forwardedIndexArgument],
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
