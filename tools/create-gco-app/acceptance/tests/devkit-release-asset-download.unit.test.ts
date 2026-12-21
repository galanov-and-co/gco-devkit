/**
 * UNIT — a release-asset download FAILS CLOSED.
 *
 * WHY THIS FILE EXISTS. `verify-artifact-integrity` fetched the release archive
 * and its `.sha256` with:
 *
 *     curl -L -H "Authorization: token $GITHUB_TOKEN" -o "$FILE" \
 *       "https://github.com/$GITHUB_REPO/releases/download/$TAG/$FILE"
 *
 * Two defects compounded there, and every deploy path in the portfolio went
 * through them (`gco-workers-deploy.yml`, `gco-release-deploy-staging.yml`,
 * `gco-website-deploy-production.yml` all call this action):
 *
 *   1. `github.com/<repo>/releases/download/…` is only served for PUBLIC
 *      repositories. On a private one it answers 404 with the 9-byte body
 *      "Not Found"; the `Authorization:` header does not change that, because
 *      a private repo's assets are only reachable through the API. The product
 *      repositories whose deploys call this action are private.
 *   2. `curl` without `--fail` exits 0 on an HTTP error. So the 404 body was
 *      written over BOTH files, announced as "✅ Downloaded", passed the
 *      non-empty guard (9 bytes is not empty), and only surfaced 20 lines later
 *      at `sha256sum -c` as "❌ Artifact integrity check failed / 🚨 Security
 *      warning: Artifact may have been tampered with".
 *
 * That last part is what makes this worth a standing guard rather than a
 * one-line fix: the gate did stop the deploy, but it reported a TAMPERED
 * ARTIFACT for a download that never happened. Observed on gco-iam run
 * 31656128079 (`cloudflare/workers/iam` v2.0.0 → staging), where the release
 * assets were provably intact — `workers-iam-2.0.0.tar.gz` matches its
 * published `.sha256` byte for byte when fetched with an authenticating client.
 * A gate whose failure text points at the wrong cause costs more than the
 * outage it reports.
 *
 * WHY `.unit.test.ts`. Per `devkit/how-to/update-acceptance-suite.md`, a test
 * that reads only `DEVKIT_ROOT` — devkit's own actions and workflows — is not a
 * structure-tier acceptance test; as a unit test the default `pnpm test` gates it on every
 * PR. `harness/devkit-root.js` is imported DIRECTLY, not via `harness/index.js`,
 * which would install process-level signal handlers at import time.
 *
 * NON-VACUITY. A positive without a negative is the shape this suite exists to
 * catch, so:
 *   - the repo-wide detector is exercised against the PRE-FIX URL (it must flag
 *     it) as well as against the fixed form (it must not);
 *   - the failure MODE itself is proven by RUNNING it against a local one-shot
 *     404 — bare `curl -L -o` exits 0 and leaves the error body on disk, while
 *     the same request with `--fail` exits non-zero. No network egress.
 */

import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

/**
 * The one devkit site that downloads a published release asset. Anything new
 * that fetches one belongs here AND must use `gh release download` — the
 * repo-wide scan below is what keeps this list honest.
 */
const RELEASE_ASSET_DOWNLOAD_SITES = [
  '.github/actions/verify-artifact-integrity/action.yml',
] as const;

/**
 * The pre-fix bug: the browser download URL, which 404s on a private repo. docker/compose is public, so its assets are
 * served there (setup-docker-compose, which also checks a pinned checksum).
 */
const BROWSER_DOWNLOAD_URL_RE =
  /https:\/\/github\.com\/(?!docker\/compose\/)[^\s"']*\/releases\/download\//;

/**
 * Both CI roots, because devkit has two and a scan of one is a scan of half.
 *
 * `.github/` is devkit's own pipeline. `templates/.github/` is the pipeline it
 * SCAFFOLDS INTO EVERY MEMBER REPO — 23 workflow templates whose defects
 * propagate portfolio-wide on the next `create-gco-app` run. They are doubly
 * easy to miss: outside the first root, and named `*.yml.eta`, so an extension
 * filter written for `.yml` rejects them even once the root is right.
 */
const CI_ROOTS = ['.github', 'tools/create-gco-app/templates/.github'] as const;

/** `.yml`, `.yaml`, and the `.eta` template forms of both. */
const YAML_FILE_RE = /\.ya?ml(\.eta)?$/;

async function collectYaml(dir: string, acc: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await collectYaml(full, acc);
    else if (YAML_FILE_RE.test(entry.name)) acc.push(full);
  }
  return acc;
}

/** Every YAML/Eta file across both CI roots. */
async function collectAllCiYaml(): Promise<string[]> {
  const acc: string[] = [];
  for (const root of CI_ROOTS) await collectYaml(path.join(DEVKIT_ROOT, root), acc);
  return acc;
}

/**
 * Drop whole-line comments before scanning for commands. A `#` line inside a
 * `run: |` block is a shell comment, and the action's own comment explains the
 * defect — including the string a naive scan would flag. Stripping them keeps
 * the guard honest without giving prose a carve-out that could hide a real call:
 * only FULL-LINE comments go, never a trailing one on a line that also runs.
 */
function withoutCommentLines(text: string): string[] {
  return text.split('\n').map((line) => (/^\s*#/.test(line) ? '' : line));
}

/**
 * A curl INVOCATION, not the word "curl". Workflow `description:` fields talk
 * about curl in prose ("URLs to curl after a successful deploy"), and scoring
 * those as call sites is how a guard trains people to ignore it.
 *
 * The discriminator is the token immediately after `curl`: a real invocation is
 * followed by a flag, a quote, a variable, or a URL. LIMIT, stated rather than
 * hidden: `curl example.com` — a bare host with no scheme, flag or quote — is
 * not matched. Nothing in either root is written that way, and the alternative
 * (matching the bare word) is a guard that cries wolf on every English sentence.
 */
const CURL_INVOCATION_RE = /(?:^|[;&|(]\s*|\s)curl\s+(?:-|["'$]|https?:)/;

/** `-f` in any short cluster (`-sf`, `-fsSL`) or the long form. */
function hasFailFlag(line: string): boolean {
  return /(^|\s)-[a-zA-Z]*f[a-zA-Z]*(\s|$)/.test(line) || /--fail\b/.test(line);
}

describe('devkit CI — a release-asset download fails closed', () => {
  it('no workflow or action fetches a release asset from the browser download URL', async () => {
    const files = await collectAllCiYaml();
    // The scan must have something to scan; an empty sweep would pass vacuously.
    expect(files.length).toBeGreaterThan(0);

    // Both roots must actually contribute, or a future refactor could quietly
    // narrow the sweep back to devkit's own CI and still report green.
    for (const root of CI_ROOTS) {
      const prefix = path.join(DEVKIT_ROOT, root);
      expect(
        files.some((f) => f.startsWith(prefix)),
        `the scan found no YAML under ${root} — it is no longer covering that root`,
      ).toBe(true);
    }

    const offending: string[] = [];
    for (const file of files) {
      const text = await readFile(file, 'utf-8');
      withoutCommentLines(text).forEach((line, i) => {
        if (BROWSER_DOWNLOAD_URL_RE.test(line)) {
          offending.push(`${path.relative(DEVKIT_ROOT, file)}:${i + 1}: ${line.trim()}`);
        }
      });
    }

    expect(
      offending,
      'a release asset is fetched from https://github.com/<repo>/releases/download/… , ' +
        'which answers 404 "Not Found" on a private repository — use `gh release download`',
    ).toEqual([]);
  });

  /**
   * The URL was only HALF the defect. The other half — `curl` without `--fail`
   * exiting 0 on an HTTP error — is what turned a 404 into an accepted download,
   * and it is endpoint-independent: the same fail-open returns in full if someone
   * fetches the *API* asset endpoint with a bare `curl -o`. Guarding only the URL
   * would leave the mechanism that actually did the damage unguarded.
   */
  it('every curl in either CI root fails on an HTTP error', async () => {
    const files = await collectAllCiYaml();
    const offending: string[] = [];

    for (const file of files) {
      const text = await readFile(file, 'utf-8');
      // Join shell line-continuations first: a multi-line curl legitimately
      // carries its flags on a later line, and scanning line-at-a-time would
      // report it as unguarded.
      const joined = withoutCommentLines(text).join('\n').replace(/\\\n\s*/g, ' ');
      joined.split('\n').forEach((line, i) => {
        if (!CURL_INVOCATION_RE.test(line)) return;
        if (!hasFailFlag(line)) {
          offending.push(`${path.relative(DEVKIT_ROOT, file)}:~${i + 1}: ${line.trim()}`);
        }
      });
    }

    expect(
      offending,
      'a curl invocation carries no -f/--fail, so an HTTP error exits 0 and the error ' +
        'body is written to the output file and accepted as a successful download',
    ).toEqual([]);
  });

  it('every release-asset download site uses `gh release download` with an explicit --repo', async () => {
    for (const site of RELEASE_ASSET_DOWNLOAD_SITES) {
      const text = await readFile(path.join(DEVKIT_ROOT, site), 'utf-8');
      // Match the INVOCATION, not the phrase — the action's own comment explains why
      // `gh release download` replaced curl, and counting bare mentions would score
      // that prose as a call site.
      const downloads = text.match(/gh release download "\$RELEASE_TAG"/g) ?? [];
      // The artifact and its checksum are two separate assets, hence two calls.
      expect(downloads.length, `${site} does not download via \`gh release download\``).toBe(2);
      expect(
        text.includes('--repo "$GITHUB_REPO"'),
        `${site} calls \`gh release download\` without an explicit --repo, so it would ` +
          'resolve the repo from the checkout rather than from the caller input',
      ).toBe(true);
    }
  });

  it('negative — the detector flags the PRE-FIX URL and not the fixed form (guard is not vacuous)', () => {
    expect(
      BROWSER_DOWNLOAD_URL_RE.test(
        '"https://github.com/$GITHUB_REPO/releases/download/$RELEASE_TAG/$ARTIFACT_FILE"',
      ),
    ).toBe(true);
    expect(
      BROWSER_DOWNLOAD_URL_RE.test(
        '"https://github.com/galanov-and-co/gco-iam/releases/download/workers-iam-v2.0.0/a.tar.gz"',
      ),
    ).toBe(true);
    // The fixed call, and an unrelated github.com URL, are not flagged.
    expect(
      BROWSER_DOWNLOAD_URL_RE.test('gh release download "$RELEASE_TAG" --repo "$GITHUB_REPO"'),
    ).toBe(false);
    expect(BROWSER_DOWNLOAD_URL_RE.test('https://github.com/galanov-and-co/gco-devkit')).toBe(
      false,
    );
  });

  it('negative — the --fail detector flags a bare curl and clears the guarded forms', () => {
    // The pre-fix invocation, verbatim, and its plainest form.
    expect(hasFailFlag('curl -L -H "Authorization: token $GITHUB_TOKEN" -o "$F" "$URL"')).toBe(
      false,
    );
    expect(hasFailFlag('curl -o out.tar.gz "$URL"')).toBe(false);
    // Every guarded form devkit actually uses today.
    expect(hasFailFlag('curl -sf "http://localhost:${HOST_PORT}/"')).toBe(true);
    expect(hasFailFlag('curl -fsSL "https://get.maestro.mobile.dev"')).toBe(true);
    expect(hasFailFlag('curl -fsS --retry 5 --retry-delay 5 -o /dev/null "$url"')).toBe(true);
    expect(hasFailFlag('curl --fail -o out "$URL"')).toBe(true);
  });

  it('negative — the invocation detector separates a real curl from prose about curl', () => {
    // Real invocations, including the pre-fix one and every shape in the tree.
    expect(CURL_INVOCATION_RE.test('curl -L -H "Authorization: token $T" -o "$F" "$URL"')).toBe(
      true,
    );
    expect(CURL_INVOCATION_RE.test('          if curl -sf "http://localhost:8080/"; then')).toBe(
      true,
    );
    expect(CURL_INVOCATION_RE.test('curl "$URL" -o out')).toBe(true);
    expect(CURL_INVOCATION_RE.test('curl https://example.com/a.tgz -o a.tgz')).toBe(true);
    // Prose that must NOT be scored as a call site — both of these are real
    // `description:` fields in the deploy reusables.
    expect(
      CURL_INVOCATION_RE.test(
        "        description: 'Newline-separated URLs to curl after a successful deploy.'",
      ),
    ).toBe(false);
    expect(CURL_INVOCATION_RE.test('# we used to curl the browser download URL here')).toBe(false);
  });

  describe('the failure mode: bare `curl -o` accepts an HTTP error body as a download', () => {
    let origin = '';
    let workdir = '';
    let server: ReturnType<typeof createServer>;

    beforeAll(async () => {
      // Stands in for what github.com returns for a private repo's asset.
      server = createServer((_req, res) => {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('Not Found');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      if (typeof addr === 'string' || addr === null) throw new Error('no server address');
      origin = `http://127.0.0.1:${addr.port}`;
      workdir = await mkdtemp(path.join(tmpdir(), 'gco-release-asset-download-'));
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (workdir) await rm(workdir, { recursive: true, force: true });
    });

    /**
     * Run one curl invocation, returning its exit code.
     *
     * MUST be async. The 404 server above runs in THIS process, and vitest runs
     * this file in a single-threaded worker fork — so a synchronous
     * `execFileSync` would block the event loop that the server needs in order to
     * answer, and curl would wait forever on a request that can never be served.
     *
     * `--max-time 3` is the second belt, and the 3 is load-bearing: it must stay
     * BELOW vitest's 5 s default test timeout, or under load vitest kills the test
     * first and the belt never fires — a safety net that only works when it is not
     * needed.
     *
     * A spawn failure (curl absent, ENOENT) is thrown, never folded into the exit
     * code. Mapping it to a number made every `.not.toBe(0)` assertion pass on a
     * machine with no curl at all — a vacuous pass, in a file whose whole subject
     * is checks that report success without testing anything.
     */
    async function curlExit(args: string[]): Promise<number> {
      return new Promise((resolve, reject) => {
        execFile('curl', ['--max-time', '3', ...args], { cwd: workdir }, (error) => {
          if (!error) return resolve(0);
          const code = (error as { code?: number | string }).code;
          if (typeof code === 'number') return resolve(code);
          reject(
            new Error(
              `curl did not run (${String(code)}): this test proves curl's exit-code ` +
                'behaviour and cannot do so without curl. Not a pass, not a skip.',
            ),
          );
        });
      });
    }

    it('exits 0 and writes a non-empty error body, which is why the old form failed open', async () => {
      const out = 'artifact.tar.gz';
      expect(await curlExit(['-sL', '-o', out, `${origin}/releases/download/v1/${out}`])).toBe(0);

      const written = await readFile(path.join(workdir, out), 'utf-8');
      expect(written).toBe('Not Found');

      // The action's own guard is `[[ ! -s "$FILE" ]]`. Nine bytes clears it, so the
      // 404 body reached `sha256sum -c` and was reported as a tampered artifact.
      expect((await stat(path.join(workdir, out))).size).toBeGreaterThan(0);
    });

    it('`gh release download` is preferred over `curl --fail` — but --fail is what the old form lacked', async () => {
      const out = 'artifact-fail.tar.gz';
      // Same request, only `--fail` added. Assert curl's SPECIFIC code for "the HTTP
      // server returned an error": 22. `.not.toBe(0)` would be satisfied by any
      // failure at all — a DNS error, a refused connection, a timeout — none of
      // which demonstrates that `--fail` is what turned the 404 into a failure.
      expect(
        await curlExit(['-sSL', '--fail', '-o', out, `${origin}/releases/download/v1/${out}`]),
      ).toBe(22);
    });
  });
});
