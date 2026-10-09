/**
 * The loader of `@galanov-and-co/agent`, the tool's optional peer: the package as the workspace installs it, the
 * reading of an import that failed, and the refusal a project without the agent gets. No test here starts a run.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { agentAbsent, loadAgent, peerRange, ready } from '../../src/translate/agent.js';

/** What Node throws for `import('@galanov-and-co/agent')` where no package of that name is installed: a module in a temporary directory, run once. */
function absentImport(): { code: unknown; message: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-no-agent-'));
  try {
    const probe = path.join(dir, 'probe.mjs');
    writeFileSync(probe, "import('@galanov-and-co/agent').catch((e) => process.stdout.write(JSON.stringify({ code: e.code, message: e.message })));\n");
    return JSON.parse(execFileSync(process.execPath, [probe], { encoding: 'utf8' })) as { code: unknown; message: string };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const notFound = (message: string): Error => Object.assign(new Error(message), { code: 'ERR_MODULE_NOT_FOUND' });
/** The real message of an agent installed without one of its own dependencies. */
const BROKEN_AGENT = "Cannot find package '@earendil-works/pi-ai' imported from /product/node_modules/@galanov-and-co/agent/dist/harnesses/pi/provider.js";

describe('loadAgent', () => {
  it('gives the package the workspace installs: createAgent, and models with the rows translate runs on', async () => {
    const agent = await loadAgent();
    expect(typeof agent.createAgent).toBe('function');
    expect(Object.keys(agent.models(['high', 'max']))).toEqual(['high', 'max']);
  });
});

describe('agentAbsent', () => {
  it('reads what Node throws for an import of the agent where none is installed', () => {
    const error = absentImport();
    expect(error.code).toBe('ERR_MODULE_NOT_FOUND');
    expect(error.message).toMatch(/^Cannot find package '@galanov-and-co\/agent' imported from /);
    expect(agentAbsent(error)).toBe(true);
  });

  it('does not read a missing dependency of the agent as the missing agent, though its message names the agent', () => {
    expect(agentAbsent(notFound(BROKEN_AGENT))).toBe(false);
  });

  it('does not read any other failure as absence: another code, another package, no error at all', () => {
    const { message } = absentImport();
    expect(agentAbsent(new Error(message))).toBe(false);
    expect(agentAbsent(Object.assign(new Error(message), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }))).toBe(false);
    expect(agentAbsent(notFound("Cannot find package '@galanov-and-co/agent-extras' imported from /product/x.js"))).toBe(false);
    expect(agentAbsent(new SyntaxError('Unexpected token'))).toBe(false);
    expect(agentAbsent(undefined)).toBe(false);
  });
});

describe('ready: what a project that does not install the agent is told', () => {
  const OWN = new URL('../../package.json', import.meta.url);
  const declared = (JSON.parse(readFileSync(OWN, 'utf8')) as { peerDependencies: Record<string, string> }).peerDependencies['@galanov-and-co/agent'] as string;
  const refusal = (range: string) =>
    `gco-i18n: translate needs @galanov-and-co/agent, which this project does not install. Run \`pnpm add -D -w '@galanov-and-co/agent@${range}'\` at the workspace root; ` +
    'the one pnpm setting it needs first is in "The model layer" of node_modules/@galanov-and-co/i18n-cli/README.md; nothing was changed';
  /** A loader that fails as Node does where the agent is not installed. */
  const absent = () => {
    const { code, message } = absentImport();
    return () => Promise.reject(Object.assign(new Error(message), { code }));
  };

  it('passes where the agent is installed', async () => {
    expect(await ready()).toBeUndefined();
  });

  it("refuses in one line, with the install command on the range of the tool's own manifest", async () => {
    expect(declared.startsWith('workspace:^')).toBe(true);
    expect(peerRange()).toBe(declared.slice('workspace:'.length));
    const text = await ready(absent());
    expect(text).toBe(refusal(declared.slice('workspace:'.length)));
    expect(text).not.toContain('\n');
  });

  it('prints a widened range whole, read from the manifest when the refusal is made', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-manifest-'));
    try {
      const manifest = path.join(dir, 'package.json');
      writeFileSync(manifest, JSON.stringify({ peerDependencies: { '@galanov-and-co/agent': 'workspace:^0.3.0 || ^0.4.0' } }));
      expect(peerRange(manifest)).toBe('^0.3.0 || ^0.4.0');
      expect(await ready(absent(), manifest)).toBe(refusal('^0.3.0 || ^0.4.0'));
      writeFileSync(manifest, JSON.stringify({ peerDependencies: { '@galanov-and-co/agent': '^0.5.0' } }));
      expect(await ready(absent(), manifest)).toBe(refusal('^0.5.0'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rethrows a missing dependency of the agent as itself, with no install message', async () => {
    const broken = notFound(BROKEN_AGENT);
    await expect(ready(() => Promise.reject(broken))).rejects.toBe(broken);
  });

  it('rethrows any other failure of the import as itself', async () => {
    const other = new SyntaxError('Unexpected token');
    await expect(ready(() => Promise.reject(other))).rejects.toBe(other);
  });
});
