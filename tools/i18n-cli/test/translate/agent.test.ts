/**
 * The loader of `@galanov-and-co/agent`, the tool's optional peer: the package as the workspace installs it, and the
 * reading of an import that failed. No test here starts a run.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { agentAbsent, loadAgent } from '../../src/translate/agent.js';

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
