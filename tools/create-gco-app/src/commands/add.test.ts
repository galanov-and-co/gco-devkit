import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDatabase, addSchema } from '../add.js';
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
