/**
 * UNIT — R13's one-off retag of vrt-runner's release parts (hub host plan 41.6), EXECUTED against a
 * fake GHCR registry on localhost. A follow-up pull request deletes this file with the script and
 * `devkit-retag-vrt-runner-parts.yml` once the retag has run.
 *
 * WHAT IS PINNED.
 *   - `.github/scripts/ghcr-retag-parts.sh`, run under real bash and curl: each part of an index an
 *     exact tag names is PUT, its own bytes, as `<tag>-<arch>`, or `<tag>-<arch>-attestation`
 *     for a build attestation, and reads back at its own digest; a moving tag names nothing; a target at
 *     another digest refuses the run with nothing written; one already at the same digest is skipped; a
 *     dry run writes nothing and asks for pull scope only; no token is printed.
 *   - The workflow: a dispatch defaulting to a dry run, `packages: write` on its job alone, the run's own
 *     token, a literal hosted runner.
 *
 * WHAT IS NOT. Real GHCR: read by the dispatched dry run before the writing one.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and runs bash in a tmpdir; it generates no scaffold.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const SCRIPT = path.join(DEVKIT_ROOT, '.github/scripts/ghcr-retag-parts.sh');
const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/devkit-retag-vrt-runner-parts.yml');
const ORG = 'galanov-and-co';
const PACKAGE = 'vrt-runner';
const REPO = `${ORG}/${PACKAGE}`;
const TOKEN = 'fixture-run-token';
const BEARER = 'fixture-bearer';
const INDEX = 'application/vnd.oci.image.index.v1+json';
const IMAGE = 'application/vnd.oci.image.manifest.v1+json';

interface Platform {
  architecture: string;
  os: string;
  variant?: string;
}

const sha = (data: Uint8Array): string =>
  `sha256:${createHash('sha256').update(data).digest('hex')}`;
// Not canonical JSON: a re-serialised PUT would change the digest.
const blob = (value: unknown): Buffer => Buffer.from(JSON.stringify(value, null, 3));

class Registry {
  manifests = new Map<string, { type: string; body: Uint8Array }>();
  tags = new Map<string, string>();
  puts: [string, string][] = [];
  scopes: string[] = [];
  /** Store another digest than the one PUT: the read-back must catch it. */
  corruptPut = false;
  /** References answered 200 without a Docker-Content-Digest header. */
  noDigestFor = new Set<string>();

  add(type: string, body: Uint8Array, ...tags: string[]): string {
    const made = sha(body);
    this.manifests.set(made, { type, body });
    for (const tag of tags) this.tags.set(tag, made);
    return made;
  }

  image(seed: string, ...tags: string[]): string {
    return this.add(IMAGE, blob({ schemaVersion: 2, mediaType: IMAGE, seed }), ...tags);
  }

  index(parts: [string, Platform, Record<string, string>?][], ...tags: string[]): string {
    const manifests = parts.map(([digest, platform, annotations]) => ({
      mediaType: IMAGE,
      digest,
      size: this.manifests.get(digest)!.body.length,
      platform,
      ...(annotations ? { annotations } : {}),
    }));
    return this.add(INDEX, blob({ schemaVersion: 2, mediaType: INDEX, manifests }), ...tags);
  }

  /** A release from before R13: amd64 and arm64 images, an attestation of the arm64 one. */
  release(
    tag: string,
    ...more: string[]
  ): { amd64: string; arm64: string; attestation: string; index: string } {
    const amd64 = this.image(`${tag}amd64`);
    const arm64 = this.image(`${tag}arm64`);
    const attestation = this.image(`${tag}attestation`);
    const index = this.index(
      [
        [amd64, { architecture: 'amd64', os: 'linux' }],
        [arm64, { architecture: 'arm64', os: 'linux' }],
        [
          attestation,
          { architecture: 'unknown', os: 'unknown' },
          {
            'vnd.docker.reference.digest': arm64,
            'vnd.docker.reference.type': 'attestation-manifest',
          },
        ],
      ],
      tag,
      ...more,
    );
    return { amd64, arm64, attestation, index };
  }

  handle(req: IncomingMessage, body: Uint8Array, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', 'http://fake');
    const send = (
      status: number,
      data: Uint8Array = Buffer.alloc(0),
      headers: Record<string, string> = {},
    ): void => {
      res.writeHead(status, { ...headers, 'Content-Length': String(data.length) });
      res.end(data);
    };
    if (url.pathname === '/token') {
      if (req.headers.authorization !== `Basic ${Buffer.from(`x:${TOKEN}`).toString('base64')}`)
        return send(401);
      this.scopes.push(url.searchParams.get('scope') ?? '');
      return send(200, Buffer.from(JSON.stringify({ token: BEARER })));
    }
    if (req.headers.authorization !== `Bearer ${BEARER}`) return send(401);
    if (url.pathname === `/v2/${REPO}/tags/list`) {
      return send(
        200,
        Buffer.from(JSON.stringify({ name: PACKAGE, tags: [...this.tags.keys()].sort() })),
      );
    }
    const prefix = `/v2/${REPO}/manifests/`;
    if (!url.pathname.startsWith(prefix)) return send(404);
    const reference = url.pathname.slice(prefix.length);
    if (req.method === 'PUT') {
      const made = sha(body);
      this.puts.push([reference, made]);
      if (!this.manifests.has(made))
        this.manifests.set(made, { type: String(req.headers['content-type']), body });
      this.tags.set(
        reference,
        this.corruptPut ? sha(Buffer.concat([body, Buffer.from(' ')])) : made,
      );
      return send(201, Buffer.alloc(0), { 'Docker-Content-Digest': made });
    }
    const made = this.tags.get(reference) ?? reference;
    const found = this.manifests.get(made);
    if (!found) return send(404, Buffer.from('{"errors":[{"code":"MANIFEST_UNKNOWN"}]}'));
    return send(200, found.body, {
      'Content-Type': found.type,
      ...(this.noDigestFor.has(reference) ? {} : { 'Docker-Content-Digest': made }),
    });
  }
}

let registry: Registry;
let server: Server;

beforeEach(async () => {
  registry = new Registry();
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => registry.handle(req, Buffer.concat(chunks), res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

// Async: the fake registry answers on this process's event loop, which spawnSync would block.
function retag(apply: boolean): Promise<{ code: number | null; out: string }> {
  const port = (server.address() as AddressInfo).port;
  const args = [SCRIPT, ORG, PACKAGE, ...(apply ? ['--apply'] : [])];
  return new Promise((resolve, reject) => {
    const child = spawn('bash', args, {
      env: { ...process.env, GHCR_TOKEN: TOKEN, REGISTRY: `http://127.0.0.1:${port}` },
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      expect(out).not.toContain(TOKEN);
      expect(out).not.toContain(BEARER);
      resolve({ code, out });
    });
  });
}

describe('ghcr-retag-parts.sh', () => {
  it('tags each part from the exact tag, with its own bytes, and no part from a moving tag', async () => {
    const v2 = registry.release('v2.1.0', 'v2');
    const amd64 = registry.image('0.1.0amd64');
    const arm64 = registry.image('0.1.0arm64');
    registry.index(
      [
        [amd64, { architecture: 'amd64', os: 'linux' }],
        [arm64, { architecture: 'arm64', os: 'linux' }],
      ],
      '0.1.0',
    );
    const { code, out } = await retag(true);
    expect(code, out).toBe(0);
    const expected: [string, string][] = [
      ['0.1.0-amd64', amd64],
      ['0.1.0-arm64', arm64],
      ['v2.1.0-amd64', v2.amd64],
      ['v2.1.0-arm64', v2.arm64],
      ['v2.1.0-arm64-attestation', v2.attestation],
    ];
    expect([...registry.puts].sort()).toEqual(expected);
    for (const [tag, made] of expected) {
      expect(registry.tags.get(tag)).toBe(made);
      expect(out).toContain(`tagged ${REPO}:${tag} ${made}`);
    }
    expect(registry.scopes).toEqual([`repository:${REPO}:pull,push`]);
  });

  it('refuses a target at another digest, writing nothing', async () => {
    registry.release('v2.0.1');
    registry.release('v2.1.0');
    registry.tags.set('v2.1.0-arm64', registry.image("someone else's"));
    const { code, out } = await retag(true);
    expect(code, out).toBe(1);
    expect(registry.puts).toEqual([]);
    expect(out).toMatch(
      new RegExp(`refusing: ${REPO}:v2\\.1\\.0-arm64 exists at sha256:\\w+, not at the part`),
    );
  });

  it('skips a target already at the same digest', async () => {
    const v2 = registry.release('v2.1.0');
    registry.tags.set('v2.1.0-amd64', v2.amd64);
    const { code, out } = await retag(true);
    expect(code, out).toBe(0);
    expect(registry.puts.map(([tag]) => tag).sort()).toEqual([
      'v2.1.0-arm64',
      'v2.1.0-arm64-attestation',
    ]);
    expect(out).toContain(`already ${REPO}:v2.1.0-amd64 ${v2.amd64}`);
  });

  it('writes nothing on a dry run and asks for pull scope only', async () => {
    const v2 = registry.release('v2.1.0');
    const before = new Map(registry.tags);
    const { code, out } = await retag(false);
    expect(code, out).toBe(0);
    expect(registry.puts).toEqual([]);
    expect(registry.tags).toEqual(before);
    expect(registry.scopes).toEqual([`repository:${REPO}:pull`]);
    expect(out).toContain(`would tag ${REPO}:v2.1.0-arm64-attestation ${v2.attestation}`);
    expect(out).toContain('3 tag(s) would be written, nothing was');
  });

  it('refuses a platform variant, naming the tag and the digest', async () => {
    registry.release('v2.1.0');
    const arm64 = registry.image('0.4.0arm64v8');
    registry.index([[arm64, { architecture: 'arm64', os: 'linux', variant: 'v8' }]], '0.4.0');
    const { code, out } = await retag(true);
    expect(code, out).toBe(1);
    expect(registry.puts).toEqual([]);
    expect(out).toContain(`refusing: 0.4.0: part ${arm64} is arm64/v8`);
    expect(out).not.toContain('arm64v8');
  });

  it('stops when a tag answers 200 with no Docker-Content-Digest', async () => {
    const v2 = registry.release('v2.1.0');
    registry.tags.set('v2.1.0-amd64', v2.amd64);
    registry.noDigestFor.add('v2.1.0-amd64');
    const { code, out } = await retag(true);
    expect(code, out).toBe(1);
    expect(registry.puts).toEqual([]);
    expect(out).toContain(`${REPO}:v2.1.0-amd64 answered 200 with no Docker-Content-Digest`);
  });

  it('fails when a written tag reads back at another digest', async () => {
    registry.release('v2.1.0');
    registry.corruptPut = true;
    const { code, out } = await retag(true);
    expect(code, out).toBe(1);
    expect(out).toContain('after the PUT, not');
  });
});

describe('devkit-retag-vrt-runner-parts.yml', () => {
  const text = readFileSync(WORKFLOW, 'utf-8');
  const doc = parseYaml(text) as {
    on: Record<string, { inputs: Record<string, { default: unknown }> }>;
    permissions: unknown;
    jobs: Record<
      string,
      {
        'runs-on': string;
        permissions: unknown;
        steps: { run?: string; env?: Record<string, string> }[];
      }
    >;
  };
  const job = doc.jobs['retag']!;

  it('is a one-off dispatch that defaults to a dry run', () => {
    expect(Object.keys(doc.on)).toEqual(['workflow_dispatch']);
    expect(doc.on['workflow_dispatch']!.inputs['dry-run']!.default).toBe(true);
    const step = job.steps.find((s) => s.run?.includes('ghcr-retag-parts.sh'))!;
    expect(step.env?.['DRY_RUN']).toBe('${{ inputs.dry-run }}');
    expect(step.run).toContain('if [ "$DRY_RUN" = false ]');
    expect(step.run).toContain(PACKAGE);
    expect(text.toLowerCase()).toContain('one-off');
  });

  it('gives packages: write to its job alone, with the run’s own token, on a hosted runner', () => {
    expect(doc.permissions).toEqual({});
    expect(job.permissions).toEqual({ contents: 'read', packages: 'write' });
    expect([...new Set([...text.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]))]).toEqual([
      'GITHUB_TOKEN',
    ]);
    expect(job['runs-on']).toBe('ubuntu-latest');
  });
});
