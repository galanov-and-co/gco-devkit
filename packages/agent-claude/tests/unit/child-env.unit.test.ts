// The vendor child's environment (D15, D29): the common allowlist, the declaration's own variables when set, and
// from `spec.childEnv` only the declaration's own names.
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionSpec } from '../../../agent/src/contracts.js';
import { claude } from '../../../agent/src/declarations/claude.js';
import { childEnv, COMMON_ENV, pick } from '../../../agent/src/harnesses/child-env.js';
import { createClaudeHarness } from '../../src/adapter.js';
import { replayQuery } from '../contract/replay/claude.js';

const CREDENTIALS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CODEX_ACCESS_TOKEN',
  'OPENAI_API_KEY',
  'FAL_KEY',
  'OPENROUTER_API_KEY',
];

/** 30 variables: the allowlist, two `LC_*`, the credentials and decoys, two homes, and some noise. */
const input: Record<string, string> = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/u',
  USER: 'u',
  LOGNAME: 'u',
  SHELL: '/bin/zsh',
  TMPDIR: '/tmp/',
  LANG: 'en_US.UTF-8',
  LC_ALL: 'C',
  LC_CTYPE: 'UTF-8',
  TERM: 'xterm',
  HTTP_PROXY: 'http://proxy:1',
  HTTPS_PROXY: 'http://proxy:2',
  NO_PROXY: 'localhost',
  SSL_CERT_FILE: '/etc/ssl/cert.pem',
  NODE_EXTRA_CA_CERTS: '/etc/ssl/extra.pem',
  ...Object.fromEntries(CREDENTIALS.map((name) => [name, `decoy-${name}`])),
  CLAUDE_CONFIG_DIR: '/home/u/.claude-alt',
  CODEX_HOME: '/home/u/.codex-alt',
  NODE_OPTIONS: '--inspect',
  EDITOR: 'vim',
  PWD: '/work',
  AGENT_LIVE: '1',
  XLC_ALL: 'not a locale',
  ANTHROPIC_BASE_URL: 'https://example.invalid',
};

const allowlisted = [...COMMON_ENV, 'LC_ALL', 'LC_CTYPE'].sort();

describe('childEnv (D15)', () => {
  it('passes exactly the common allowlist, LC_* by prefix, from an input of 30 variables', () => {
    expect(Object.keys(input)).toHaveLength(30);
    const out = childEnv(input, []);
    expect(Object.keys(out).sort()).toEqual(allowlisted);
    for (const key of Object.keys(out)) expect(out[key]).toBe(input[key]);
    for (const name of CREDENTIALS) expect(out).not.toHaveProperty(name);
  });

  it("adds Claude's CLAUDE_CONFIG_DIR, never CODEX_HOME", () => {
    const out = childEnv(input, claude.env);
    expect(Object.keys(out).sort()).toEqual([...allowlisted, 'CLAUDE_CONFIG_DIR'].sort());
    expect(out['CLAUDE_CONFIG_DIR']).toBe('/home/u/.claude-alt');
    expect(out).not.toHaveProperty('CODEX_HOME');
  });

  it('adds a declared or allowlisted variable only when it is set', () => {
    expect(childEnv({ PATH: '/bin', HOME: undefined }, claude.env)).toEqual({ PATH: '/bin' });
  });
});

describe('pick (D29)', () => {
  it("keeps only the declaration's own names from spec.childEnv", () => {
    expect(pick({ CLAUDE_CONFIG_DIR: '/b', ANTHROPIC_API_KEY: 'x' }, claude.env)).toEqual({
      CLAUDE_CONFIG_DIR: '/b',
    });
    expect(pick(undefined, claude.env)).toEqual({});
  });
});

describe("the env Claude's query() gets (D15, D29)", () => {
  afterEach(() => vi.unstubAllEnvs());

  const recordedEnv = async (childEnvEntries?: Record<string, string>) => {
    const replay = replayQuery([]);
    const spec: SessionSpec = {
      model: 'haiku',
      access: { kind: 'subscription' },
      tooling: 'none',
      builtin: null,
      tools: { specs: [], call: () => Promise.resolve({ ok: true, text: '' }) },
      workspace: false,
      mcp: {},
      keepTranscript: true,
      ...(childEnvEntries ? { childEnv: childEnvEntries } : {}),
    };
    const session = createClaudeHarness({ query: replay.query })({ runId: 'r' }).start(spec, 'x');
    await session.close();
    return replay.options[0]!.env!;
  };

  it('takes the declaration’s own names from spec.childEnv over the host’s, and no credential', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/a');
    vi.stubEnv('ANTHROPIC_API_KEY', 'decoy-host');
    const env = await recordedEnv({ CLAUDE_CONFIG_DIR: '/b', ANTHROPIC_API_KEY: 'x' });
    expect(env['CLAUDE_CONFIG_DIR']).toBe('/b');
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect((await recordedEnv())['CLAUDE_CONFIG_DIR']).toBe('/a');
  });
});
