import { Command } from 'commander';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addBinding,
  addComponent,
  addDatabase,
  addDurableObject,
  addI18n,
  addI18nNotice,
  addSchema,
  ensureDockerIgnoreEntries,
  workerRoutesNotice,
} from '../add.js';
import type { AddBindingResult, AddComponentResult, AddDatabaseResult, AddDurableObjectResult } from '../add.js';
import { describeCatalogChanges, describePostgresMigrateCatalogChange } from '../scaffold/project-files/workspace.js';
import { NEEDED_FLOORS } from '../dependencies/needed-floors.js';
import { ADD_RELEASE_DEPS_PENDING_NOTICE, registerAdd } from './add.js';

vi.mock('../add.js', async (importOriginal) => ({
  assertAddress: (await importOriginal<typeof import('../add.js')>()).assertAddress,
  SMOKE_TEST: (await importOriginal<typeof import('../add.js')>()).SMOKE_TEST,
  ADD_BINDING_USAGE: 'add binding <usage>',
  addBinding: vi.fn(),
  addComponent: vi.fn(),
  addDatabase: vi.fn(),
  addDurableObject: vi.fn(),
  addI18n: vi.fn(() =>
    Promise.resolve({
      projectRoot: '/p',
      component: { type: 'worker', name: 'api', path: 'edge/workers/api' },
      changed: true,
      kept: [],
      catalogChanges: [],
    }),
  ),
  addI18nNotice: vi.fn(() => 'the add i18n notice'),
  addSchema: vi.fn(() =>
    Promise.resolve({
      projectRoot: '/p',
      db: { type: 'postgres', name: 'main', path: 'server/postgres/main', schemas: ['main', 'ledger'] },
      schemaName: 'ledger',
      scaffoldedFiles: [],
      catalogChanges: [],
    }),
  ),
  formatUnboundNotice: vi.fn(() => []),
  workerRoutesNotice: vi.fn(() => 'the worker routes notice'),
  ensureDockerIgnoreEntries: vi.fn(() => Promise.resolve([])),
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
  'This add changed packages/openapi/config.yaml, and its OpenAPI code is not generated yet: run `pnpm install`, ' +
  'then `pnpm openapi:codegen`, before you commit, or the `openapi-codegen-check` hook refuses it.';

/** Run `add <verb> <name>` with `addComponent` resolving to a result that is empty but for `result`; return stderr. */
async function warnedBy(verb: string, name: string, result: Partial<AddComponentResult>): Promise<string> {
  vi.mocked(addComponent).mockResolvedValueOnce({
    projectRoot: '/p',
    component: { type: verb, name, path: `${verb}/${name}` },
    scaffoldedFiles: [],
    workflowFiles: [],
    rebasedFiles: [],
    rewiredFiles: [],
    keptDevProxies: [],
    openapiConfigChanged: false,
    releaseDepsPending: false,
    removedBuildOutput: [],
    removedFiles: [],
    staleAfterRebase: [],
    workerRoutesToAdd: [],
    catalogChanges: [],
    ...result,
  } as unknown as AddComponentResult);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  let warned = '';
  vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => {
    warned += `${parts.join(' ')}\n`;
  });
  const address = verb === 'worker' || verb === 'go' ? ['--area', 'user'] : [];
  const r = await runAdd(verb, name, ...address);
  expect(r.exitCode).toBe(0);
  return warned;
}

// Whether config.yaml changed is `addComponent`'s to say (`add.integration.test.ts`, "openapiConfigChanged"); here
// the CLI prints the notice exactly when it did, whatever the component.
describe('add — the codegen notice on stderr', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('the first Go service in a project with a mobile app: the rewritten files, the review sentence, then codegen', async () => {
    const files = ['mobile/app/src/utils/api-clients.ts', 'mobile/app/tests/api-clients.unit.test.ts'];
    expect(await warnedBy('go', 'server', { rewiredFiles: files, openapiConfigChanged: true })).toBe(
      "\nRe-rendered the files that list the project's public APIs:\n" +
        `  ${files[0]}\n  ${files[1]}\n` +
        'Review those files if you had edited any by hand.\n' +
        `\n${CODEGEN_NOTICE}\n`,
    );
  });

  it('a dev proxy that was edited: named as left alone, with what to do', async () => {
    const keptDevProxies = ['website/main/src/config/dev-proxy.ts'];
    expect(await warnedBy('worker', 'api', { keptDevProxies })).toBe(
      "\nLeft as they are, since you had edited them: add the new API's prefix to each by hand.\n" +
        `  ${keptDevProxies[0]}\n`,
    );
  });

  it('a starter smoke test that was edited: named as left alone, with what to do', async () => {
    expect(await warnedBy('website', 'main', { smokeTest: 'kept' })).toBe(
      '\nLeft as it is, since you had edited it: bring it up to date with the new website by hand.\n' +
        `  e2e/smoke.e2e.test.ts\n\n${brandingNotice('main')}\n`,
    );
  });

  it('a Go service in a project with no mobile app: codegen alone', async () => {
    expect(await warnedBy('go', 'server', { openapiConfigChanged: true })).toBe(`\n${CODEGEN_NOTICE}\n`);
  });

  it('a Worker: codegen too', async () => {
    expect(await warnedBy('worker', 'api', { openapiConfigChanged: true })).toBe(`\n${CODEGEN_NOTICE}\n`);
  });

  it('a mobile app in a project with a Go service: codegen, for the new caller', async () => {
    expect(await warnedBy('mobile', 'app', { openapiConfigChanged: true })).toBe(`\n${CODEGEN_NOTICE}\n`);
  });

  it('a website in a project with a Go service: codegen, for the new caller', async () => {
    expect(await warnedBy('website', 'admin', { openapiConfigChanged: true })).toBe(
      `\n${CODEGEN_NOTICE}\n\n${brandingNotice('admin')}\n`,
    );
  });

  it('a mobile app in a project with no Go service or Worker: nothing', async () => {
    expect(await warnedBy('mobile', 'app', {})).toBe('');
  });
});

/** The notice every new website brings: `gco-doctor` refuses the first push until these are replaced. */
const brandingNotice = (name: string): string =>
  `Replace before the first push, or gco-doctor refuses it:\n` +
  `  website/${name}/public/: the logos (logo.svg, logo.png) and the favicons\n` +
  `  website/${name}/public/site.webmanifest: the colour, __PLACEHOLDER_THEME_COLOR__\n` +
  `  i18n/en.json: the description, seo.home.description, if it is still the placeholder`;

describe('add — what a new website must replace, on stderr', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a website: the logos, the colour and the description, one line each', async () => {
    expect(await warnedBy('website', 'main', {})).toBe(`\n${brandingNotice('main')}\n`);
  });

  it('the messages it added on stdout, and on stderr the languages left to translate with the command', async () => {
    const addedMessages = { keys: ['web.picker.label', 'web.offer.line'], untranslated: ['ar-XB', 'xx', 'yy'] };
    const warned = await warnedBy('website', 'main', { addedMessages });
    expect(warned).toContain('not in these languages yet: ar-XB, xx, yy.');
    expect(warned).toContain(
      '  pnpm exec gco-i18n translate --max-calls 0\n  pnpm exec gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --only xx,yy\n',
    );
    expect(vi.mocked(console.log).mock.calls.flat()).toContain(
      '  i18n/: added the messages the website uses, with the translations it has: web.picker.label, web.offer.line',
    );
  });

  it('a website whose messages the project had: no word on them', async () => {
    const warned = await warnedBy('website', 'main', { addedMessages: { keys: [], untranslated: [] } });
    expect(warned).toBe(`\n${brandingNotice('main')}\n`);
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).not.toContain('i18n/');
  });
});

// Whether the add enrolled a released node package is `addComponent`'s and `addDatabase`'s to say; here the CLI prints
// the notice exactly when it did.
describe('add — the release-deps notice on stderr', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a Worker that changed the OpenAPI config: codegen, then release-deps', async () => {
    expect(await warnedBy('worker', 'api', { openapiConfigChanged: true, releaseDepsPending: true })).toBe(
      `\n${CODEGEN_NOTICE}\n\n${ADD_RELEASE_DEPS_PENDING_NOTICE}\n`,
    );
  });

  it('a Postgres database', async () => {
    vi.mocked(addDatabase).mockResolvedValueOnce({
      projectRoot: '/p',
      db: { type: 'postgres', name: 'main', path: 'server/postgres/main', schemas: ['main'] },
      scaffoldedFiles: [],
      catalogChanges: [],
      releaseDepsPending: true,
    } as unknown as AddDatabaseResult);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let warned = '';
    vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => {
      warned += `${parts.join(' ')}\n`;
    });

    expect((await runAdd('database', 'postgres', 'main')).exitCode).toBe(0);

    expect(warned).toBe(`\n${ADD_RELEASE_DEPS_PENDING_NOTICE}\n`);
  });

  it.each([
    ['a new Durable Object host', true, `\n${ADD_RELEASE_DEPS_PENDING_NOTICE}\n`],
    ['an existing Durable Object host', false, ''],
  ])('%s', async (_name, created, expected) => {
    vi.mocked(addDurableObject).mockResolvedValueOnce({
      projectRoot: '/p',
      host: { type: 'worker', name: 'tenant', path: 'edge/workers/tenant', role: 'durable-object', classes: ['Tenant'] },
      created,
      writtenFiles: [],
      keptFiles: [],
      catalogChanges: [],
      releaseDepsPending: created,
    } as unknown as AddDurableObjectResult);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let warned = '';
    vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => {
      warned += `${parts.join(' ')}\n`;
    });

    expect((await runAdd('durable-object', 'tenant')).exitCode).toBe(0);

    expect(warned).toBe(expected);
  });
});

describe('add i18n and --i18n', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(addI18n).mockClear();
    vi.mocked(addComponent).mockClear();
  });

  it('add i18n <worker> calls addI18n with the worker', async () => {
    const r = await runAdd('i18n', 'api');
    expect(r.exitCode).toBe(0);
    expect(addI18n).toHaveBeenCalledExactlyOnceWith('api');
    expect(addI18nNotice).toHaveBeenCalledExactlyOnceWith(await vi.mocked(addI18n).mock.results[0]!.value);
    expect(console.log).toHaveBeenCalledWith('\nthe add i18n notice');
  });

  it('refuses add i18n with more than one name, before calling it', async () => {
    const r = await runAdd('i18n', 'api', 'edge');
    expect(r).toEqual({ exitCode: 1, stderr: 'Usage: add i18n <worker>\n' });
    expect(addI18n).not.toHaveBeenCalled();
  });

  it('add worker <name> --i18n adds the worker with the i18n part', async () => {
    vi.mocked(addComponent).mockResolvedValueOnce({
      projectRoot: '/p',
      component: { type: 'worker', name: 'api', path: 'edge/workers/api', i18n: true },
      scaffoldedFiles: [],
      workflowFiles: [],
      rebasedFiles: [],
      rewiredFiles: [],
      keptDevProxies: [],
      openapiConfigChanged: false,
      removedBuildOutput: [],
      removedFiles: [],
      staleAfterRebase: [],
      workerRoutesToAdd: [],
      catalogChanges: [],
    } as unknown as AddComponentResult);
    const r = await runAdd('worker', 'api', '--internal', '--i18n');
    expect(r.exitCode).toBe(0);
    expect(addComponent).toHaveBeenCalledExactlyOnceWith('worker', 'api', { internal: true, i18n: true });
  });

  it('refuses --i18n on any verb but worker, before calling it', async () => {
    const r = await runAdd('website', 'main', '--i18n');
    expect(r).toEqual({
      exitCode: 1,
      stderr: '--i18n applies to add worker alone: only a worker takes it; add i18n <worker> gives it to a worker that exists\n',
    });
    expect(addComponent).not.toHaveBeenCalled();
  });
});

describe('add worker|go --area and --internal', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(addComponent).mockResolvedValue({
      projectRoot: '/p',
      component: { type: 'worker', name: 'user-api', path: 'edge/workers/user-api', area: 'user' },
      scaffoldedFiles: [],
      workflowFiles: [],
      rebasedFiles: [],
      rewiredFiles: [],
      keptDevProxies: [],
      openapiConfigChanged: false,
      removedBuildOutput: [],
      removedFiles: [],
      staleAfterRebase: [],
      workerRoutesToAdd: [],
      catalogChanges: [],
      keptSpec: 'packages/openapi/user.yaml',
    } as unknown as AddComponentResult);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(addComponent).mockReset();
  });

  it.each([
    [['worker', 'user-api', '--area', 'user/session'], { area: 'user/session' }],
    [['go', 'jobs', '--internal'], { internal: true }],
  ])('%j reaches addComponent', async (args, options) => {
    expect((await runAdd(...args)).exitCode).toBe(0);
    expect(addComponent).toHaveBeenCalledExactlyOnceWith(args[0], args[1], options);
  });

  it.each(['worker', 'go'])('refuses add %s with neither, naming both', async (verb) => {
    const r = await runAdd(verb, 'user-api');
    expect(r).toEqual({
      exitCode: 1,
      stderr:
        `Error: Nothing added: ${verb} "user-api" needs --area <area>, to serve at /api/<area>, or --internal, ` +
        'for no public address.\n',
    });
    expect(addComponent).not.toHaveBeenCalled();
  });

  it.each([
    ['website', 'main', '--area', 'user'],
    ['durable-object', 'tenant', '--internal'],
  ])('refuses add %s %s %s, before calling it', async (...args) => {
    const r = await runAdd(...args);
    expect(r).toEqual({
      exitCode: 1,
      stderr: '--area and --internal apply to add worker and add go alone: only they add an API\n',
    });
    expect(addComponent).not.toHaveBeenCalled();
    expect(addDurableObject).not.toHaveBeenCalled();
  });

  it('says which spec it left as it was, and what is left to do', async () => {
    await runAdd('worker', 'user-api', '--area', 'user');
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('packages/openapi/user.yaml was there already, so it is left as you wrote it.'),
    );
  });
});

describe('add website --domain', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(addComponent).mockClear();
  });

  it('adds the website with its own domain', async () => {
    vi.mocked(addComponent).mockResolvedValueOnce({
      projectRoot: '/p',
      component: { type: 'website', name: 'account', path: 'website/account', domain: 'account.example.org' },
      scaffoldedFiles: [],
      workflowFiles: [],
      rebasedFiles: [],
      rewiredFiles: [],
      keptDevProxies: [],
      openapiConfigChanged: false,
      removedBuildOutput: [],
      removedFiles: [],
      staleAfterRebase: ['e2e/helpers/websites.ts'],
      workerRoutesToAdd: [],
      catalogChanges: [],
    } as unknown as AddComponentResult);
    const r = await runAdd('website', 'account', '--domain', 'account.example.org');
    expect(r.exitCode).toBe(0);
    expect(addComponent).toHaveBeenCalledExactlyOnceWith('website', 'account', { domain: 'account.example.org' });
    // Named with no re-render: the helper reads no domain.
    expect(console.warn).toHaveBeenCalledWith('  e2e/helpers/websites.ts');
  });

  it('names the Worker routes the website’s own host still lacks', async () => {
    const missing = [{ file: 'edge/workers/api/wrangler.toml', staging: 's', production: 'p' }];
    vi.mocked(addComponent).mockResolvedValueOnce({
      projectRoot: '/p',
      component: { type: 'website', name: 'account', path: 'website/account', domain: 'account.example.org' },
      scaffoldedFiles: [],
      workflowFiles: [],
      rebasedFiles: [],
      rewiredFiles: [],
      keptDevProxies: [],
      openapiConfigChanged: false,
      removedBuildOutput: [],
      removedFiles: [],
      staleAfterRebase: [],
      workerRoutesToAdd: missing,
      catalogChanges: [],
    } as unknown as AddComponentResult);
    const r = await runAdd('website', 'account', '--domain', 'account.example.org');
    expect(r.exitCode).toBe(0);
    expect(workerRoutesNotice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'account' }), missing);
    expect(console.warn).toHaveBeenCalledWith('\nthe worker routes notice');
  });

  it('refuses --domain on any verb but website, before calling it', async () => {
    const r = await runAdd('worker', 'api', '--domain', 'api.example.org');
    expect(r).toEqual({
      exitCode: 1,
      stderr: '--domain applies to add website alone: add website <name> --domain <host>\n',
    });
    expect(addComponent).not.toHaveBeenCalled();
  });
});

describe('add — the catalog lines it wrote', () => {
  const lines = (): string[] => vi.mocked(console.log).mock.calls.map((call) => call.join(' '));
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prints the entries add worker wrote into the catalog on one line, and each raise on its own', async () => {
    vi.mocked(addComponent).mockResolvedValueOnce({
      projectRoot: '/p',
      component: { type: 'worker', name: 'api', path: 'edge/workers/api' },
      scaffoldedFiles: [],
      workflowFiles: [],
      rebasedFiles: [],
      rewiredFiles: [],
      keptDevProxies: [],
      openapiConfigChanged: false,
      removedBuildOutput: [],
      removedFiles: [],
      staleAfterRebase: [],
      workerRoutesToAdd: [],
      catalogChanges: [
        { name: '@cloudflare/vitest-plugin', range: '0.9.1' },
        { name: '@galanov-and-co/openapi-toolkit', range: '^2.2.0', previous: '^2.1.0' },
        { name: 'wrangler', range: '4.1.0' },
      ],
    } as unknown as AddComponentResult);

    expect((await runAdd('worker', 'api', '--area', 'user')).exitCode).toBe(0);

    // Every new entry on one line, and the raise on its own.
    expect(lines().filter((line) => line.includes('catalog'))).toEqual([
      '  Added to the catalog: @cloudflare/vitest-plugin 0.9.1, wrangler 4.1.0. Run `pnpm install`.',
      "  Raised the catalog's @galanov-and-co/openapi-toolkit from ^2.1.0 to ^2.2.0, because this scaffold's " +
        'templates need 2.2.0 or later. Run `pnpm install`.',
    ]);
  });

  it('prints the lines add i18n wrote after its notice', async () => {
    const floor = NEEDED_FLOORS['@galanov-and-co/i18n']!;
    vi.mocked(addI18n).mockResolvedValueOnce({
      projectRoot: '/p',
      component: { type: 'worker', name: 'api', path: 'edge/workers/api', i18n: true },
      changed: true,
      kept: [],
      catalogChanges: [{ name: '@galanov-and-co/i18n', range: floor, previous: `${floor}-rc.1` }],
    });

    expect((await runAdd('i18n', 'api')).exitCode).toBe(0);

    expect(lines()).toEqual([
      '\nthe add i18n notice',
      `  Raised the catalog's @galanov-and-co/i18n from ${floor}-rc.1 to ${floor}, because this scaffold's templates ` +
        `need ${floor} or later. Run \`pnpm install\`.`,
    ]);
  });

  it('prints what add database wrote into the catalog', async () => {
    vi.mocked(addDatabase).mockResolvedValueOnce({
      projectRoot: '/p',
      db: { type: 'd1', name: 'main', path: 'edge/d1/main' },
      scaffoldedFiles: [],
      catalogChanges: [{ name: '@galanov-and-co/d1-migrate', range: '2.1.0' }],
    } as unknown as AddDatabaseResult);

    expect((await runAdd('database', 'd1', 'main')).exitCode).toBe(0);

    expect(lines()).toContain('  Added to the catalog: @galanov-and-co/d1-migrate 2.1.0. Run `pnpm install`.');
  });

  it("prints postgres-migrate's raise from 2.x with what it costs the @postgres/* packages", async () => {
    const change = { range: '^3.2.4', previous: '^2.0.1' };
    vi.mocked(addDatabase).mockResolvedValueOnce({
      projectRoot: '/p',
      db: { type: 'postgres', name: 'main', path: 'server/postgres/main', schemas: ['main'] },
      scaffoldedFiles: [],
      catalogChanges: [{ name: '@galanov-and-co/postgres-migrate', ...change }],
    } as unknown as AddDatabaseResult);

    expect((await runAdd('database', 'postgres', 'main')).exitCode).toBe(0);

    expect(lines()).toContain(`  ${describePostgresMigrateCatalogChange(change)}`);
  });

  it('prints each line add schema wrote into the catalog', async () => {
    const change = { name: '@galanov-and-co/gco-doctor', range: '^7.6.0', previous: '^7.3.0' };
    vi.mocked(addSchema).mockResolvedValueOnce({
      projectRoot: '/p',
      db: { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['main', 'ledger'] },
      schemaName: 'ledger',
      scaffoldedFiles: [],
      tablesStale: false,
      catalogChanges: [change],
    });

    expect((await runAdd('schema', 'main', 'ledger')).exitCode).toBe(0);

    expect(lines()).toContain(`  ${describeCatalogChanges([change])[0]}`);
  });

  it('prints what add binding wrote into the catalog', async () => {
    vi.mocked(addBinding).mockResolvedValueOnce({
      projectRoot: '/p',
      component: { type: 'worker', name: 'api', path: 'edge/workers/api' },
      db: { type: 'd1', name: 'main', path: 'edge/d1/main' },
      catalogChanges: [{ name: 'drizzle-orm', range: '0.45.4' }],
    } as unknown as AddBindingResult);

    expect((await runAdd('binding', 'api', 'd1', 'main')).exitCode).toBe(0);

    expect(lines()).toContain('  Added to the catalog: drizzle-orm 0.45.4. Run `pnpm install`.');
  });

  it("passes a durable-object binding's host and class, and prints what it bound", async () => {
    vi.mocked(addBinding).mockClear();
    vi.mocked(addBinding).mockResolvedValueOnce({
      projectRoot: '/p',
      component: { type: 'worker', name: 'api', path: 'edge/workers/api' },
      bound: 'durable-object/tenant Tenant',
      catalogChanges: [],
    } as unknown as AddBindingResult);

    expect((await runAdd('binding', 'api', 'durable-object', 'tenant', 'Tenant')).exitCode).toBe(0);

    expect(addBinding).toHaveBeenCalledExactlyOnceWith('api', { kind: 'durable-object', to: 'tenant', class: 'Tenant' });
    expect(lines()).toContain('\nBound worker/api → durable-object/tenant Tenant in /p');
  });

  it('refuses a fifth argument with the usage line', async () => {
    const result = await runAdd('binding', 'api', 'durable-object', 'tenant', 'Tenant', 'extra');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Usage: add binding <usage>');
  });
});

describe('add — the workflow files it rewrote', () => {
  let root = '';
  const workflow = (name: string): string => path.join(root, '.github/workflows', name);
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'cga-add-workflows-'));
    mkdirSync(path.join(root, '.github/workflows'), { recursive: true });
    writeFileSync(path.join(root, '.gco.spec.json'), '{}');
    for (const name of ['renovate.yml', 'release.yml', 'e2e-ci.yml']) writeFileSync(workflow(name), 'old\n');
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  /** Run `add i18n api`, which writes `files`; return stderr. */
  async function warnedAfterWriting(files: Record<string, string>): Promise<string> {
    vi.mocked(ensureDockerIgnoreEntries).mockImplementationOnce(() => {
      for (const [name, text] of Object.entries(files)) writeFileSync(workflow(name), text);
      return Promise.resolve([]);
    });
    let warned = '';
    vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => {
      warned += `${parts.join(' ')}\n`;
    });
    expect((await runAdd('i18n', 'api')).exitCode).toBe(0);
    return warned;
  }

  it('names each one whose text changed, and no new or unchanged one', async () => {
    const warned = await warnedAfterWriting({ 'renovate.yml': 'new\n', 'e2e-ci.yml': 'new\n', 'release.yml': 'old\n', 'website-ci.yml': 'x\n' });
    expect(warned).toContain('Read their diff');
    expect(warned.split('\n').filter((line) => line.startsWith('  '))).toEqual([
      '  .github/workflows/e2e-ci.yml',
      '  .github/workflows/renovate.yml',
    ]);
  });

  it('says nothing when none changed', async () => {
    expect(await warnedAfterWriting({ 'website-ci.yml': 'x\n' })).toBe('');
  });
});

describe('add — the root .dockerignore entries', () => {
  let logged = '';
  beforeEach(() => {
    logged = '';
    vi.mocked(ensureDockerIgnoreEntries).mockClear();
    vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => {
      logged += `${parts.join(' ')}\n`;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(ensureDockerIgnoreEntries).mockClear();
  });

  it('writes the missing entries into the project the add changed, and prints each', async () => {
    vi.mocked(ensureDockerIgnoreEntries).mockResolvedValueOnce(['**/node_modules/', '**/.wrangler/']);
    const r = await runAdd('i18n', 'api');
    expect(r.exitCode).toBe(0);
    expect(ensureDockerIgnoreEntries).toHaveBeenCalledExactlyOnceWith('/p');
    expect(logged).toContain('  .dockerignore: added **/node_modules/\n  .dockerignore: added **/.wrangler/\n');
  });

  it('prints nothing for a file that has both', async () => {
    const r = await runAdd('schema', 'main', 'ledger');
    expect(r.exitCode).toBe(0);
    expect(ensureDockerIgnoreEntries).toHaveBeenCalledExactlyOnceWith('/p');
    expect(logged).not.toContain('.dockerignore');
  });
});
