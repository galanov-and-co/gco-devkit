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
 * `gco-frontend-deploy-production.yml` all call this action):
 *
 *   1. `github.com/<repo>/releases/download/…` is only served for PUBLIC
 *      repositories. On a private one it answers 404 with the 9-byte body
 *      "Not Found"; the `Authorization:` header does not change that, because
 *      a private repo's assets are only reachable through the API. Every repo
 *      this action runs in is private.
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
 * T1 acceptance test; as a unit test the default `pnpm test` gates it on every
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

/** The pre-fix bug: the browser download URL, which 404s on a private repo. */
const BROWSER_DOWNLOAD_URL_RE = /https:\/\/github\.com\/[^\s"']*\/releases\/download\//;

async function collectYaml(dir: string, acc: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await collectYaml(full, acc);
    else if (/\.ya?ml$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

describe('devkit CI — a release-asset download fails closed', () => {
  it('no workflow or action fetches a release asset from the browser download URL', async () => {
    const files = await collectYaml(path.join(DEVKIT_ROOT, '.github'));
    // The scan must have something to scan; an empty sweep would pass vacuously.
    expect(files.length).toBeGreaterThan(0);

    const offending: string[] = [];
    for (const file of files) {
      const text = await readFile(file, 'utf-8');
      text.split('\n').forEach((line, i) => {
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
     * `--max-time` is the second belt: a hang becomes a reported exit code rather
     * than a suite that never finishes.
     */
    async function curlExit(args: string[]): Promise<number> {
      return new Promise((resolve) => {
        execFile('curl', ['--max-time', '10', ...args], { cwd: workdir }, (error) => {
          if (!error) resolve(0);
          else resolve((error as { code?: number }).code ?? -1);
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
      // Same request, only `--fail` added: curl now reports the HTTP error.
      expect(
        await curlExit(['-sSL', '--fail', '-o', out, `${origin}/releases/download/v1/${out}`]),
      ).not.toBe(0);
    });
  });
});
