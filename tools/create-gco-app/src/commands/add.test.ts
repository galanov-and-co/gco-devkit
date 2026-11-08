import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addComponent, addDatabase, addSchema } from '../add.js';
import type { AddComponentResult } from '../add.js';
import { registerAdd } from './add.js';

vi.mock('../add.js', () => ({
  addBinding: vi.fn(),
  addComponent: vi.fn(),
  addDatabase: vi.fn(),
  addSchema: vi.fn(() =>
    Promise.resolve({
      projectRoot: '/p',
      db: { type: 'postgres', name: 'main', path: 'server/postgres/main', schemas: ['main', 'ledger'] },
      schemaName: 'ledger',
      scaffoldedFiles: [],
    }),
  ),
  formatUnboundNotice: vi.fn(() => []),
}));

class Exit extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** Run `create-gco-app add …` in process: the add* calls are mocked, so only the command's own parsing runs. */
async function runAdd(...args: string[]): Promise<{ exitCode: number; stderr: string }> {
  const program = new Command();
  program.exitOverride();
  registerAdd(program);
  let stderr = '';
  vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
    stderr += `${parts.join(' ')}\n`;
  });
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new Exit(typeof code === 'number' ? code : undefined);
  });
  try {
    await program.parseAsync(['add', ...args], { from: 'user' });
    return { exitCode: 0, stderr };
  } catch (err) {
    if (err instanceof Exit) return { exitCode: err.code ?? 0, stderr };
    throw err;
  }
}

describe('add --type', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(addSchema).mockClear();
    vi.mocked(addDatabase).mockClear();
  });

  it.each(['d1', 'postgres'])('passes --type %s through to addSchema', async (type) => {
    const r = await runAdd('schema', 'main', 'ledger', '--type', type);
    expect(r.exitCode).toBe(0);
    expect(addSchema).toHaveBeenCalledExactlyOnceWith('main', 'ledger', { type });
  });

  it('passes no type when --type is absent', async () => {
    const r = await runAdd('schema', 'main', 'ledger');
    expect(r.exitCode).toBe(0);
    expect(addSchema).toHaveBeenCalledExactlyOnceWith('main', 'ledger', {});
  });

  it('takes --type before the positionals too', async () => {
    const r = await runAdd('schema', '--type', 'postgres', 'main', 'ledger');
    expect(r.exitCode).toBe(0);
    expect(addSchema).toHaveBeenCalledExactlyOnceWith('main', 'ledger', { type: 'postgres' });
  });

  it('refuses a --type value other than d1 or postgres, before calling addSchema', async () => {
    const r = await runAdd('schema', 'main', 'ledger', '--type', 'mysql');
    expect(r).toEqual({ exitCode: 1, stderr: '--type takes d1 or postgres, not "mysql"\n' });
    expect(addSchema).not.toHaveBeenCalled();
  });

  it('refuses --type on any verb but schema, before calling it', async () => {
    const r = await runAdd('database', 'postgres', 'more', '--type', 'postgres');
    expect(r).toEqual({
      exitCode: 1,
      stderr: '--type applies to add schema alone: add schema <dbName> <schemaName> [--type d1|postgres]\n',
    });
    expect(addDatabase).not.toHaveBeenCalled();
  });
});

const CODEGEN_NOTICE =
  "The new service's OpenAPI code is not generated yet: run `pnpm install`, then `pnpm openapi:codegen`, " +
  'before you commit, or the `openapi-codegen-check` hook refuses it.';

/** Run `add <verb> <name>` with `addComponent` resolving to a result that re-rendered `rewiredFiles`; return stderr. */
async function warnedBy(verb: string, name: string, rewiredFiles: string[]): Promise<string> {
  vi.mocked(addComponent).mockResolvedValueOnce({
    projectRoot: '/p',
    component: { type: verb, name, path: name },
    scaffoldedFiles: [],
    workflowFiles: [],
    rebasedFiles: [],
    rewiredFiles,
    removedBuildOutput: [],
    removedFiles: [],
    staleAfterRebase: [],
  } as unknown as AddComponentResult);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  let warned = '';
  vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => {
    warned += `${parts.join(' ')}\n`;
  });
  const r = await runAdd(verb, name);
  expect(r.exitCode).toBe(0);
  return warned;
}

describe('add go and add worker — what stderr says', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('the first Go service in a project with a mobile app: the rewritten files, the review sentence, then codegen', async () => {
    const files = ['mobile/app/src/utils/api-clients.ts', 'mobile/app/tests/api-clients.unit.test.ts'];
    expect(await warnedBy('go', 'server', files)).toBe(
      '\nRe-rendered the mobile API clients list:\n' +
        `  ${files[0]}\n  ${files[1]}\n` +
        'Review those files if you had edited any by hand.\n' +
        `\n${CODEGEN_NOTICE}\n`,
    );
  });

  it('a Go service in a project with no mobile app: codegen alone', async () => {
    expect(await warnedBy('go', 'server', [])).toBe(`\n${CODEGEN_NOTICE}\n`);
  });

  it('a Go service in a project that already has a Worker: the same sentence, about the new service only', async () => {
    const files = ['mobile/app/src/utils/api-clients.ts', 'mobile/app/tests/api-clients.unit.test.ts'];
    const warned = await warnedBy('go', 'server', files);
    expect(warned.endsWith(`\n${CODEGEN_NOTICE}\n`)).toBe(true);
    expect(warned).not.toContain('The OpenAPI artifacts are not generated yet');
  });

  it('a Worker: codegen too', async () => {
    expect(await warnedBy('worker', 'api', [])).toBe(`\n${CODEGEN_NOTICE}\n`);
  });

  it('a frontend: no codegen notice', async () => {
    expect(await warnedBy('frontend', 'admin', [])).toBe('');
  });
});
