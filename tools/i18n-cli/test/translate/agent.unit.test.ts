/**
 * The loader of `@galanov-and-co/agent` and of its harness packages, the tool's optional peers: each package as the
 * workspace installs it, the reading of an import that failed, and the refusal a project without the agent, or without
 * the harness package of a provider it runs on, gets. No test here starts a run.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { agentAbsent, HARNESS_PACKAGE, harnessesReady, loadAgent, loadHarness, peerRange, ready } from '../../src/translate/agent.js';

/** What Node throws for `import(name)` where no package of that name is installed: a module in a temporary directory, run once. */
function absentImport(name = '@galanov-and-co/agent'): { code: unknown; message: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-no-agent-'));
  try {
    const probe = path.join(dir, 'probe.mjs');
    writeFileSync(probe, `import('${name}')` + ".catch((e) => process.stdout.write(JSON.stringify({ code: e.code, message: e.message })));\n");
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

describe('loadHarness', () => {
  it('names one harness package per provider', () => {
    expect(HARNESS_PACKAGE).toEqual({ claude: '@galanov-and-co/agent-claude', codex: '@galanov-and-co/agent-codex' });
  });

  it.each(['claude', 'codex'] as const)("gives %s's factory from the package the workspace installs, which builds the harness on the subscription login", async (provider) => {
    const built = (await loadHarness(provider))({ auth: 'subscription' });
    expect(built).toMatchObject({ id: provider, build: 'server', auth: 'subscription' });
    expect(Object.keys(built).sort()).toEqual(['adapter', 'auth', 'build', 'id']);
  });

  it('builds what the installed agent takes under the provider\'s name', async () => {
    const agentModule = await loadAgent();
    const harnesses = { claude: (await loadHarness('claude'))({ auth: 'subscription' }), codex: (await loadHarness('codex'))({ auth: 'subscription' }) };
    expect(agentModule.createAgent({ harnesses })).toHaveProperty('run', expect.any(Function));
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

  it('reads a harness package by its own name: the agent absent is not a harness absent, nor one harness the other', () => {
    for (const name of Object.values(HARNESS_PACKAGE)) {
      const error = absentImport(name);
      expect(error.code).toBe('ERR_MODULE_NOT_FOUND');
      expect(agentAbsent(error, name), name).toBe(true);
      expect(agentAbsent(error), name).toBe(false);
      expect(agentAbsent(absentImport(), name), name).toBe(false);
    }
    expect(agentAbsent(absentImport(HARNESS_PACKAGE.claude), HARNESS_PACKAGE.codex)).toBe(false);
  });
});

describe('ready: what a project that does not install the agent is told', () => {
  const OWN = new URL('../../package.json', import.meta.url);
  const peers = (JSON.parse(readFileSync(OWN, 'utf8')) as { peerDependencies: Record<string, string> }).peerDependencies;
  const declared = peers['@galanov-and-co/agent']!;
  const HARNESS_RANGE = '^1.0.0';
  const refusal = (range: string, harness = HARNESS_RANGE) =>
    'gco-i18n: translate needs @galanov-and-co/agent and the harness package of each provider it runs on, which this project does not install. ' +
    `Run \`pnpm add -D -w '@galanov-and-co/agent@${range}' '@galanov-and-co/agent-claude@${harness}' '@galanov-and-co/agent-codex@${harness}'\` at the workspace root, ` +
    'leaving out the harness package of a provider the project does not run on; nothing was changed';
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
    for (const name of Object.values(HARNESS_PACKAGE)) {
      expect(peers[name], name).toBe(`workspace:${HARNESS_RANGE}`);
      expect(peerRange(undefined, name), name).toBe(HARNESS_RANGE);
    }
    const text = await ready(absent());
    expect(text).toBe(refusal(declared.slice('workspace:'.length)));
    expect(text).not.toContain('\n');
  });

  it('prints a widened range whole, read from the manifest when the refusal is made', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-manifest-'));
    try {
      const manifest = path.join(dir, 'package.json');
      const harnesses = (range: string) => ({ '@galanov-and-co/agent-claude': range, '@galanov-and-co/agent-codex': range });
      writeFileSync(manifest, JSON.stringify({ peerDependencies: { '@galanov-and-co/agent': 'workspace:^0.3.0 || ^0.4.0', ...harnesses('workspace:^1.0.0') } }));
      expect(peerRange(manifest)).toBe('^0.3.0 || ^0.4.0');
      expect(await ready(absent(), manifest)).toBe(refusal('^0.3.0 || ^0.4.0'));
      writeFileSync(manifest, JSON.stringify({ peerDependencies: { '@galanov-and-co/agent': '^0.5.0', ...harnesses('^1.0.0 || ^2.0.0') } }));
      expect(await ready(absent(), manifest)).toBe(refusal('^0.5.0', '^1.0.0 || ^2.0.0'));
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

describe('harnessesReady: what a project without the harness package of a provider it runs on is told', () => {
  const refusal = (providers: string, packages: string, command: string, around = '') =>
    `gco-i18n: translate runs on ${providers} through ${packages}, which this project does not install. Run \`pnpm add -D -w ${command}\` at the workspace root${around}; nothing was changed`;
  /** A loader that finds the packages of `installed` and fails for any other as Node does where it is not installed. */
  const only =
    (...installed: string[]) =>
    (provider: 'claude' | 'codex') => {
      if (installed.includes(provider)) return Promise.resolve(() => ({}));
      const { code, message } = absentImport(HARNESS_PACKAGE[provider]);
      return Promise.reject(Object.assign(new Error(message), { code }));
    };

  it('passes where the workspace installs both, and for no provider at all', async () => {
    expect(await harnessesReady(['claude', 'codex'])).toBeUndefined();
    expect(await harnessesReady([], { load: only() })).toBeUndefined();
  });

  it('does not ask for the package of a provider the run is not on', async () => {
    expect(await harnessesReady(['claude'], { load: only('claude') })).toBeUndefined();
    expect(await harnessesReady(['codex'], { load: only('codex') })).toBeUndefined();
  });

  it("refuses in one line with the command for the one package absent, on the range of the tool's own manifest", async () => {
    const text = await harnessesReady(['claude', 'codex'], { load: only('claude') });
    expect(text).toBe(refusal('codex', '@galanov-and-co/agent-codex', "'@galanov-and-co/agent-codex@^1.0.0'", ', or run on claude alone with `--providers claude`'));
    expect(text).not.toContain('\n');
    expect(await harnessesReady(['claude', 'codex'], { load: only('codex') })).toBe(
      refusal('claude', '@galanov-and-co/agent-claude', "'@galanov-and-co/agent-claude@^1.0.0'", ', or run on codex alone with `--providers codex`'),
    );
  });

  it('names --providers with the providers whose package loads only where the row lets one run alone, and not for a run on the absent one alone', async () => {
    const codex = refusal('codex', '@galanov-and-co/agent-codex', "'@galanov-and-co/agent-codex@^1.0.0'");
    expect(await harnessesReady(['claude', 'codex'], { load: only('claude'), alone: true })).toBe(
      refusal('codex', '@galanov-and-co/agent-codex', "'@galanov-and-co/agent-codex@^1.0.0'", ', or run on claude alone with `--providers claude`'),
    );
    expect(await harnessesReady(['claude', 'codex'], { load: only('claude'), alone: false })).toBe(codex);
    expect(await harnessesReady(['codex'], { load: only('claude') })).toBe(codex);
  });

  it('names both where both are absent', async () => {
    expect(await harnessesReady(['claude', 'codex'], { load: only() })).toBe(
      refusal('claude and codex', '@galanov-and-co/agent-claude and @galanov-and-co/agent-codex', "'@galanov-and-co/agent-claude@^1.0.0' '@galanov-and-co/agent-codex@^1.0.0'"),
    );
  });

  it("rethrows a missing dependency of a harness package, and any other failure, as itself", async () => {
    const broken = notFound("Cannot find package '@openai/codex' imported from /product/node_modules/@galanov-and-co/agent-codex/dist/index.js");
    await expect(harnessesReady(['codex'], { load: () => Promise.reject(broken) })).rejects.toBe(broken);
    const other = new SyntaxError('Unexpected token');
    await expect(harnessesReady(['claude'], { load: () => Promise.reject(other) })).rejects.toBe(other);
  });
});
