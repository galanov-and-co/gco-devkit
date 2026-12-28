import { Command } from 'commander';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as p from '@clack/prompts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createProject, RELEASE_DEPS_PENDING_NOTICE } from '../create.js';
import { DEFAULT_I18N } from '../manifest/read.js';
import {
  installOutsideAnyRepositoryNotice,
  registerCreate,
  resolveAddresses,
  resolveLocalizedWorkers,
  resolveWebsiteDomains,
  resolveMaxTier,
  validateComponentNames,
  withoutAddress,
} from './create.js';

vi.mock('../create.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../create.js')>()),
  createProject: vi.fn(() =>
    Promise.resolve({
      unboundComponents: [],
      openapiCodegenPending: false,
      gitHooksPending: false,
      releaseDepsPending: false,
    }),
  ),
}));

// The command's prompts and spinner print nothing here, and no component is picked: only its parsing is under test.
vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  cancel: vi.fn(),
  isCancel: vi.fn(() => false),
  text: vi.fn(() => Promise.resolve('asked')),
  multiselect: vi.fn(() => Promise.resolve([])),
  spinner: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
  log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

describe('--max-tier', () => {
  it.each(['0', '1', '2', '3'])('resolves %s to that tier, the rest of the block as the default', (value) => {
    expect(resolveMaxTier(value)).toEqual({ ...DEFAULT_I18N, maxTier: Number(value) });
  });

  it('resolves to the default block when the flag is absent', () => {
    expect(resolveMaxTier(undefined)).toEqual(DEFAULT_I18N);
  });

  it('hands out a block of its own, so a caller cannot change the default', () => {
    expect(resolveMaxTier(undefined)).not.toBe(DEFAULT_I18N);
  });

  it.each([
    ['a tier above the highest', '4'],
    ['a negative tier', '-1'],
    ['a word', 'all'],
    ['an empty value', ''],
    ['a fraction', '1.5'],
    ['two digits', '01'],
    ['a padded tier', ' 1'],
  ])('refuses %s, quoting what it was given', (_kind, value) => {
    expect(() => resolveMaxTier(value)).toThrow(
      new Error(`--max-tier must be 0, 1, 2 or 3; got "${value}".`),
    );
  });
});

describe('the interactive name prompt', () => {
  it('takes one Postgres database name', () => {
    expect(validateComponentNames('postgres', ' main ')).toBeUndefined();
  });

  it('refuses two Postgres database names', () => {
    expect(validateComponentNames('postgres', 'main, audit')).toBe(
      'A project has one Postgres database: enter one name, and give each further module a schema in it',
    );
  });

  it('takes several names for every other type', () => {
    expect(validateComponentNames('d1', 'main, audit')).toBeUndefined();
    expect(validateComponentNames('go', 'api, billing')).toBeUndefined();
  });
});

describe('the --no-install --no-git notice', () => {
  // The install it names is typed later, in a shell of its own; a value passed to this process, such as an
  // `http.extraheader` token, must not be printed.
  it('prints none of the config passed to create', async () => {
    const target = await mkdtemp(path.join(tmpdir(), 'cga-notice-'));
    try {
      vi.stubEnv('GIT_CONFIG_PARAMETERS', "'http.extraheader'='AUTHORIZATION: bearer passed-secret'");
      vi.stubEnv('GIT_CONFIG_COUNT', undefined);
      const notice = installOutsideAnyRepositoryNotice(target);
      expect(notice).not.toContain('passed-secret');
      expect(notice).not.toContain('http.extraheader');
      expect(notice).toContain('-u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT GIT_CEILING_DIRECTORIES=');
    } finally {
      vi.unstubAllEnvs();
      await rm(target, { recursive: true, force: true });
    }
  });
});

describe('--i18n', () => {
  it('gives no worker the i18n part when the flag is absent', () => {
    expect(resolveLocalizedWorkers(undefined, ['api', 'edge'])).toEqual([]);
    expect(resolveLocalizedWorkers([], ['api', 'edge'])).toEqual([]);
  });

  it('gives every worker the command names the part when the flag has no value', () => {
    expect(resolveLocalizedWorkers(true, ['api', 'edge'])).toEqual(['api', 'edge']);
  });

  it('gives each named worker the part, once', () => {
    expect(resolveLocalizedWorkers(['edge', 'edge'], ['api', 'edge'])).toEqual(['edge']);
  });

  it('gives a named host the part, and leaves hosts out of the bare flag', () => {
    expect(resolveLocalizedWorkers(['ledger'], ['api'], ['ledger'])).toEqual(['ledger']);
    expect(resolveLocalizedWorkers(['ledger'], [], ['ledger'])).toEqual(['ledger']);
    expect(resolveLocalizedWorkers(true, ['api'], ['ledger'])).toEqual(['api']);
  });

  it('refuses a name that is not a worker this command creates', () => {
    expect(() => resolveLocalizedWorkers(['web'], ['api'])).toThrow(
      new Error('--i18n names "web", which is not a worker this command creates.'),
    );
  });

  it('refuses the flag when the command creates no worker', () => {
    expect(() => resolveLocalizedWorkers(true, [])).toThrow(
      new Error('--i18n gives the i18n part to a worker this command creates, and it creates none.'),
    );
  });
});

describe('create --i18n, as the command parses it', () => {
  // The project is named by a directory that exists: the --no-install notice resolves it, and the mocked
  // createProject makes none.
  let project: string;
  beforeAll(async () => {
    project = await mkdtemp(path.join(tmpdir(), 'cga-create-i18n-'));
  });
  afterAll(async () => {
    await rm(project, { recursive: true, force: true });
  });
  afterEach(() => {
    vi.mocked(createProject).mockClear();
  });

  /** Run `create-gco-app create <project> … --worker api --worker edge <flags>` in process, with `createProject` mocked. */
  async function localizedWorkersFor(...flags: string[]): Promise<string[] | undefined> {
    const program = new Command();
    program.exitOverride();
    registerCreate(program);
    await program.parseAsync(
      [
        ...['create', project, '--org', 'o', '--domain', 'd.dev', '--worker', 'api', '--worker', 'edge'],
        ...['--area', 'api=user', '--internal', 'edge', ...flags],
      ],
      { from: 'user' },
    );
    expect(createProject).toHaveBeenCalledOnce();
    return vi.mocked(createProject).mock.calls[0]?.[0].localizedWorkers;
  }

  it.each([
    ['a bare --i18n before another flag gives every worker the part', ['--i18n', '--no-install'], ['api', 'edge']],
    ['--i18n <worker> gives that worker the part', ['--i18n', 'edge'], ['edge']],
    ['a bare --i18n outranks a name given after it', ['--i18n', '--i18n', 'edge'], ['api', 'edge']],
    ['a bare --i18n outranks a name given before it', ['--i18n', 'edge', '--i18n'], ['api', 'edge']],
  ])('%s', async (_case, flags, expected) => {
    expect(await localizedWorkersFor(...flags)).toEqual(expected);
  });
});

describe('--website-domain', () => {
  it('maps each named website to its host', () => {
    expect(resolveWebsiteDomains([], ['www'])).toEqual({});
    expect(resolveWebsiteDomains(['account=account.example.org', 'console=console.example.com'], ['www', 'account', 'console'])).toEqual({
      account: 'account.example.org',
      console: 'console.example.com',
    });
    // A website may be named as a member every object inherits.
    expect(resolveWebsiteDomains(['constructor=a.example.org'], ['constructor'])).toEqual({ constructor: 'a.example.org' });
  });

  it.each([['account'], ['=account.example.org'], ['account=']])('refuses %j, which is no <website>=<host>', (value) => {
    expect(() => resolveWebsiteDomains([value], ['account'])).toThrow(
      new Error(`--website-domain takes <website>=<host>, such as app=app.example.com; got "${value}".`),
    );
  });

  it('refuses a website the command does not create', () => {
    expect(() => resolveWebsiteDomains(['docs=docs.example.org'], ['www'])).toThrow(
      new Error('--website-domain names "docs", which is not a website this command creates.'),
    );
  });

  it('refuses a website named twice', () => {
    expect(() => resolveWebsiteDomains(['www=a.example.org', 'www=b.example.org'], ['www'])).toThrow(
      new Error('--website-domain names "www" twice.'),
    );
  });
});

describe('--area and --internal', () => {
  const backends = [
    { type: 'worker' as const, name: 'user-api' },
    { type: 'go' as const, name: 'jobs' },
  ];

  it('gives each named component its area, and lists the internal ones once', () => {
    expect(resolveAddresses(['user-api=user/session'], ['jobs', 'jobs'], backends)).toEqual({
      areas: { 'user-api': 'user/session' },
      internal: ['jobs'],
    });
  });

  it.each([['user-api'], ['=user'], ['user-api=']])('refuses --area %j, which is no <component>=<area>', (value) => {
    expect(() => resolveAddresses([value], [], backends)).toThrow(
      new Error(`--area takes <component>=<area>, such as api=user; got "${value}".`),
    );
  });

  it('refuses a component the command does not create, and one named twice', () => {
    const kind = 'which is not a Worker or Go service this command creates.';
    expect(() => resolveAddresses(['web=user'], [], backends)).toThrow(new Error(`--area names "web", ${kind}`));
    expect(() => resolveAddresses([], ['web'], backends)).toThrow(new Error(`--internal names "web", ${kind}`));
    expect(() => resolveAddresses(['jobs=a', 'jobs=b'], [], backends)).toThrow(new Error('--area names "jobs" twice.'));
  });

  it('finds the components with neither, naming both flags', () => {
    const left = withoutAddress({ areas: { 'user-api': 'user' }, internal: [] }, backends);
    expect(left).toEqual([
      {
        backend: { type: 'go', name: 'jobs' },
        problem: 'go "jobs" needs --area <area>, to serve at /api/<area>, or --internal, for no public address',
      },
    ]);
  });
});

describe('create, on a scaffold whose release-deps.txt are not written', () => {
  it('warns with the release-deps notice', async () => {
    const project = await mkdtemp(path.join(tmpdir(), 'cga-create-release-deps-'));
    try {
      vi.mocked(createProject).mockResolvedValueOnce({
        unboundComponents: [],
        openapiCodegenPending: false,
        gitHooksPending: false,
        releaseDepsPending: true,
      });
      const program = new Command();
      program.exitOverride();
      registerCreate(program);
      await program.parseAsync(
        ['create', project, '--org', 'o', '--domain', 'd.dev', '--website', 'main', '--no-install', '--no-git'],
        { from: 'user' },
      );
      expect(p.log.warn).toHaveBeenCalledWith(RELEASE_DEPS_PENDING_NOTICE);
    } finally {
      vi.mocked(createProject).mockClear();
      vi.mocked(p.log.warn).mockClear();
      await rm(project, { recursive: true, force: true });
    }
  });
});

describe('create for a project with no component', () => {
  let project: string;
  const terminal = process.stdin.isTTY;
  beforeAll(async () => {
    project = await mkdtemp(path.join(tmpdir(), 'cga-create-empty-'));
  });
  afterEach(() => {
    process.stdin.isTTY = terminal;
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });
  afterAll(async () => {
    await rm(project, { recursive: true, force: true });
  });

  /** Run the command with standard input a terminal or not; its exit is an error naming the code. */
  async function create(isTTY: boolean, ...args: string[]): Promise<void> {
    process.stdin.isTTY = isTTY;
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${String(code)}`);
    });
    const program = new Command();
    program.exitOverride();
    registerCreate(program);
    await program.parseAsync(['create', ...args, '--no-install', '--no-git'], { from: 'user' });
  }

  it('creates it without a terminal, and asks nothing', async () => {
    await create(false, project, '--org', 'o', '--domain', 'd.dev');

    expect(p.multiselect).not.toHaveBeenCalled();
    expect(createProject).toHaveBeenCalledOnce();
    expect(vi.mocked(createProject).mock.calls[0]![0]).toMatchObject({
      projectName: project,
      org: 'o',
      domain: 'd.dev',
      components: { website: undefined, worker: undefined, go: undefined, mobile: undefined },
      databases: { d1: undefined, postgres: undefined },
    });
  });

  it('asks for the components on a terminal', async () => {
    await create(true, project, '--org', 'o', '--domain', 'd.dev');

    expect(p.multiselect).toHaveBeenCalledOnce();
    expect(createProject).toHaveBeenCalledOnce();
  });

  it.each([
    ['the name', [], '<project-name>, --org, --domain'],
    ['the org', ['app', '--domain', 'd.dev'], '--org'],
    ['the domain, with a component', ['app', '--org', 'o', '--website', 'main'], '--domain'],
  ])('without a terminal and without %s, exits 1 naming what is missing', async (_what, args, missing) => {
    await expect(create(false, ...args)).rejects.toThrow('exit 1');

    expect(p.log.error).toHaveBeenCalledWith(expect.stringContaining(`Nothing created: missing ${missing}. `));
    expect(p.text).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
  });

  it('asks for a missing org on a terminal', async () => {
    await create(true, project, '--domain', 'd.dev', '--website', 'main');

    expect(p.text).toHaveBeenCalledOnce();
    expect(vi.mocked(createProject).mock.calls[0]![0].org).toBe('asked');
  });
});
