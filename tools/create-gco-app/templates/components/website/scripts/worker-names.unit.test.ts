import { describe, expect, it } from 'vitest';

import {
  decidePreflight,
  diffVarKeys,
  diffWorkerNames,
  formatLostVars,
  formatCurrentRejected,
  formatCurrentRejectedOverwrite,
  formatNextRejected,
  formatReaderFault,
  formatReaderUnavailable,
  formatRetargetNotice,
  formatRetargetRefusal,
  formatWorkerNamesUnchanged,
  parseSwitchArgs,
  SwitchRefusedError,
  type ComparisonResult,
  type WorkerNames,
} from './worker-names.ts';

const PINNED: WorkerNames = {
  topLevel: 'acme-web',
  env: { staging: 'acme-web-staging', production: 'acme-web-production' },
};
const DERIVED: WorkerNames = {
  topLevel: 'main',
  env: { staging: 'main-staging', production: 'main' },
};

describe('parseSwitchArgs', () => {
  it.each([
    [['static'], { mode: 'static', retargetWorkers: false }],
    [['ssr'], { mode: 'ssr', retargetWorkers: false }],
    [['ssr', '--retarget-workers'], { mode: 'ssr', retargetWorkers: true }],
    [['--retarget-workers', 'static'], { mode: 'static', retargetWorkers: true }],
    // `pnpm mode:ssr -- --retarget-workers`: pnpm passes the separator through.
    [['ssr', '--', '--retarget-workers'], { mode: 'ssr', retargetWorkers: true }],
    [['--', 'static'], { mode: 'static', retargetWorkers: false }],
  ])('parses %j', (argv, expected) => {
    expect(parseSwitchArgs(argv)).toEqual(expected);
  });

  it.each([[[]], [['dynamic']], [['--retarget-workers']]])(
    'keeps the existing usage error for a missing or invalid mode: %j',
    (argv) => {
      const mode = argv.find((arg) => !arg.startsWith('--'));
      expect(() => parseSwitchArgs(argv)).toThrow(
        new Error(
          `Invalid mode: ${String(mode)}. Expected 'static' or 'ssr'.\n` +
            'Usage: tsx scripts/switch-frontend-mode.ts <static|ssr>',
        ),
      );
    },
  );

  it.each([
    [['ssr', '--force'], '--force'],
    [['ssr', 'static'], 'static'],
    [['static', '--retarget-workers', '--retarget'], '--retarget'],
  ])('refuses an unknown argument in %j', (argv, unknown) => {
    expect(() => parseSwitchArgs(argv)).toThrow(
      new Error(
        `Unknown argument: ${unknown}\n` +
          'Usage: tsx scripts/switch-frontend-mode.ts <static|ssr> [--retarget-workers]',
      ),
    );
  });
});

describe('diffWorkerNames', () => {
  it('is empty when every name is unchanged', () => {
    expect(diffWorkerNames(DERIVED, DERIVED)).toEqual([]);
  });

  it('lists the top level and every env whose name changes, in the current order', () => {
    expect(diffWorkerNames(PINNED, DERIVED)).toEqual([
      { target: 'top-level', current: 'acme-web', next: 'main' },
      { target: '[env.staging]', current: 'acme-web-staging', next: 'main-staging' },
      { target: '[env.production]', current: 'acme-web-production', next: 'main' },
    ]);
  });

  it('lists an env only in the current file as having no next name', () => {
    const current: WorkerNames = {
      topLevel: 'main',
      env: { staging: 'main-staging', preview: 'acme-preview', production: 'main' },
    };
    expect(diffWorkerNames(current, DERIVED)).toEqual([
      { target: '[env.preview]', current: 'acme-preview', next: undefined },
    ]);
  });

  it('never lists an env only in the next file: nothing is deployed under it', () => {
    const next: WorkerNames = {
      topLevel: 'main',
      env: { staging: 'main-staging', production: 'main', preview: 'acme-preview' },
    };
    expect(diffWorkerNames(DERIVED, next)).toEqual([]);
  });

  it('never lists a target whose current name is absent', () => {
    const current: WorkerNames = { topLevel: undefined, env: { staging: undefined } };
    expect(diffWorkerNames(current, DERIVED)).toEqual([]);
  });

  it('lists a top level the next file drops', () => {
    const next: WorkerNames = { topLevel: undefined, env: {} };
    expect(diffWorkerNames({ topLevel: 'main', env: {} }, next)).toEqual([
      { target: 'top-level', current: 'main', next: undefined },
    ]);
  });
});

describe('diffVarKeys and formatLostVars', () => {
  it('names every vars key, top-level or per environment, that the next file drops', () => {
    const lost = diffVarKeys(
      {
        'top-level': ['GITHUB_ORG_APP_CLIENT_ID', 'KEPT'],
        '[env.staging]': ['GITHUB_ORG_APP_CLIENT_ID'],
        '[env.preview]': ['ONLY_HERE'],
      },
      { 'top-level': ['KEPT'], '[env.staging]': [] },
    );
    expect(lost).toEqual([
      { table: 'top-level', key: 'GITHUB_ORG_APP_CLIENT_ID' },
      { table: '[env.staging]', key: 'GITHUB_ORG_APP_CLIENT_ID' },
      { table: '[env.preview]', key: 'ONLY_HERE' },
    ]);
    expect(formatLostVars('ssr', lost.slice(0, 1))).toEqual([
      'Warning: the ssr cloudflare.config.ts keeps no GITHUB_ORG_APP_CLIENT_ID (top-level vars): add it to ' +
        'src/config/templates/cloudflare.config.ts and switch again.',
    ]);
    expect(diffVarKeys({ 'top-level': ['A'] }, { 'top-level': ['A', 'B'] })).toEqual([]);
  });
});

describe('message formatters', () => {
  it('formats the unchanged line from the current names', () => {
    expect(formatWorkerNamesUnchanged(PINNED)).toBe(
      '[0/7] Worker names unchanged: top-level=acme-web, staging=acme-web-staging, production=acme-web-production',
    );
  });

  it('formats the refusal whole', () => {
    expect(
      formatRetargetRefusal({
        changes: diffWorkerNames(PINNED, DERIVED),
        mode: 'ssr',
        packageName: '@website/main',
      }),
    ).toBe(
      [
        'Mode switch refused: wrangler.toml declares Worker names this switch would change.',
        '  top-level: "acme-web" -> "main"',
        '  [env.staging]: "acme-web-staging" -> "main-staging"',
        '  [env.production]: "acme-web-production" -> "main"',
        'The new names come from package.json "name" ("@website/main") through src/config/templates/cloudflare.config.ts.',
        'To keep these deploy targets: write the current names into BOTH src/config/templates/wrangler.static.template.toml and src/config/templates/cloudflare.config.ts, then run the switch again.',
        'To move them: pnpm mode:ssr --retarget-workers',
        '  The next deploy then creates the new Workers and leaves "acme-web", "acme-web-staging", "acme-web-production" deployed and serving their last version until you delete them in Cloudflare.',
        'Nothing was changed.',
      ].join('\n'),
    );
  });

  it('formats the refusal for a static switch, a dropped env and a repeated old name', () => {
    expect(
      formatRetargetRefusal({
        changes: [
          { target: 'top-level', current: 'shop', next: 'storefront' },
          { target: '[env.production]', current: 'shop', next: 'storefront' },
          { target: '[env.preview]', current: 'shop-preview', next: undefined },
        ],
        mode: 'static',
        packageName: undefined,
      }),
    ).toBe(
      [
        'Mode switch refused: wrangler.toml declares Worker names this switch would change.',
        '  top-level: "shop" -> "storefront"',
        '  [env.production]: "shop" -> "storefront"',
        '  [env.preview]: "shop-preview" -> (none)',
        'The new names come from package.json "name" (not set) through src/config/templates/wrangler.static.template.toml.',
        'To keep these deploy targets: write the current names into BOTH src/config/templates/wrangler.static.template.toml and src/config/templates/cloudflare.config.ts, then run the switch again.',
        'To move them: pnpm mode:static --retarget-workers',
        '  The next deploy then creates the new Workers and leaves "shop", "shop-preview" deployed and serving their last version until you delete them in Cloudflare.',
        'Nothing was changed.',
      ].join('\n'),
    );
  });

  it('formats the retarget notice whole', () => {
    expect(formatRetargetNotice(diffWorkerNames(PINNED, DERIVED))).toBe(
      [
        '[0/7] Retargeting Workers (--retarget-workers):',
        '  top-level: "acme-web" -> "main"',
        '  [env.staging]: "acme-web-staging" -> "main-staging"',
        '  [env.production]: "acme-web-production" -> "main"',
        '  "acme-web", "acme-web-staging", "acme-web-production" stay deployed and serving their last version until you delete them in Cloudflare.',
      ].join('\n'),
    );
  });

  it('formats the message when the reader cannot be loaded', () => {
    expect(formatReaderUnavailable('/p/website/main', '"wrangler" does not resolve')).toBe(
      [
        'Mode switch refused: cannot load wrangler\'s config reader from /p/website/main ("wrangler" does not resolve). Run pnpm install.',
        'Nothing was changed.',
      ].join('\n'),
    );
  });

  it('formats a reader fault for a wrong answer', () => {
    expect(
      formatReaderFault({
        expected: { topLevel: 'gco-canary', env: { staging: 'gco-canary-staging' } },
        actual: { topLevel: undefined, env: { staging: undefined } },
        version: '9.0.0',
      }),
    ).toBe(
      [
        'Mode switch refused: wrangler\'s config reader returned {"top-level":null,"staging":null} for a known file, expected {"top-level":"gco-canary","staging":"gco-canary-staging"}.',
        'The installed wrangler (9.0.0) no longer reads Worker names the way this script expects; update scripts/wrangler-worker-names.ts.',
        'Nothing was changed.',
      ].join('\n'),
    );
  });

  it('formats a reader fault for a throw, indenting every line of the error', () => {
    expect(
      formatReaderFault({
        expected: { topLevel: 'gco-canary', env: {} },
        error: 'Processing <canary> configuration:\n  - boom',
        version: '9.0.0',
      }),
    ).toBe(
      [
        'Mode switch refused: wrangler\'s config reader threw on a known file, expected {"top-level":"gco-canary"}:',
        '    Processing <canary> configuration:',
        '      - boom',
        'The installed wrangler (9.0.0) no longer reads Worker names the way this script expects; update scripts/wrangler-worker-names.ts.',
        'Nothing was changed.',
      ].join('\n'),
    );
  });

  it('formats the message when the current file is rejected', () => {
    expect(
      formatCurrentRejected(
        'Processing wrangler.toml configuration:\n  - Expected "name" to be of type string',
      ),
    ).toBe(
      [
        'Mode switch refused: wrangler rejects the existing wrangler.toml, so its Worker names cannot be compared:',
        '    Processing wrangler.toml configuration:',
        '      - Expected "name" to be of type string',
        'Fix the file, or pass --retarget-workers to overwrite it.',
        'Nothing was changed.',
      ].join('\n'),
    );
  });

  it('formats the message for overwriting a rejected current file', () => {
    expect(formatCurrentRejectedOverwrite()).toBe(
      '[0/7] wrangler rejects the existing wrangler.toml; overwriting it (--retarget-workers).',
    );
  });

  it('formats the message when the rendered template is rejected', () => {
    expect(formatNextRejected('ssr', 'Invalid TOML document: bad key')).toBe(
      [
        'Mode switch refused: src/config/templates/cloudflare.config.ts renders a cloudflare.config.ts that @cloudflare/config rejects:',
        '    Invalid TOML document: bad key',
        'Nothing was changed.',
      ].join('\n'),
    );
  });

  it('carries a refusal as a distinct error type', () => {
    const error = new SwitchRefusedError('text');
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('text');
    expect(error.name).toBe('SwitchRefusedError');
  });
});

describe('decidePreflight', () => {
  const CANARY: WorkerNames = { topLevel: 'gco-canary', env: {} };
  const context = (retargetWorkers: boolean) => ({
    retargetWorkers,
    mode: 'ssr' as const,
    packageName: '@website/main',
  });

  it.each([false, true])('a reader fault refuses, flag=%s', (retargetWorkers) => {
    const result: ComparisonResult = {
      kind: 'reader-fault',
      expected: CANARY,
      actual: { topLevel: undefined, env: {} },
      version: '9.0.0',
    };
    expect(decidePreflight(result, context(retargetWorkers))).toEqual({
      refusal: formatReaderFault({
        expected: CANARY,
        actual: { topLevel: undefined, env: {} },
        version: '9.0.0',
      }),
    });
  });

  it('a reader that threw on the canary refuses', () => {
    const result: ComparisonResult = {
      kind: 'reader-fault',
      expected: CANARY,
      error: 'boom',
      version: '9.0.0',
    };
    expect(decidePreflight(result, context(true))).toEqual({
      refusal: formatReaderFault({ expected: CANARY, error: 'boom', version: '9.0.0' }),
    });
  });

  it.each([false, true])('a rejected next file refuses, flag=%s', (retargetWorkers) => {
    expect(
      decidePreflight({ kind: 'next-rejected', message: 'bad' }, context(retargetWorkers)),
    ).toEqual({ refusal: formatNextRejected('ssr', 'bad') });
  });

  it('a rejected current file refuses without the flag', () => {
    expect(decidePreflight({ kind: 'current-rejected', message: 'bad' }, context(false))).toEqual({
      refusal: formatCurrentRejected('bad'),
    });
  });

  it('a rejected current file is overwritten with the flag', () => {
    expect(decidePreflight({ kind: 'current-rejected', message: 'bad' }, context(true))).toEqual({
      notice: formatCurrentRejectedOverwrite(),
    });
  });

  it.each([false, true])('unchanged names continue, flag=%s', (retargetWorkers) => {
    expect(
      decidePreflight(
        { kind: 'compared', current: PINNED, next: PINNED },
        context(retargetWorkers),
      ),
    ).toEqual({ notice: formatWorkerNamesUnchanged(PINNED) });
  });

  it('changed names refuse without the flag', () => {
    expect(
      decidePreflight({ kind: 'compared', current: PINNED, next: DERIVED }, context(false)),
    ).toEqual({
      refusal: formatRetargetRefusal({
        changes: diffWorkerNames(PINNED, DERIVED),
        mode: 'ssr',
        packageName: '@website/main',
      }),
    });
  });

  it('changed names continue with the notice when the flag is passed', () => {
    expect(
      decidePreflight({ kind: 'compared', current: PINNED, next: DERIVED }, context(true)),
    ).toEqual({ notice: formatRetargetNotice(diffWorkerNames(PINNED, DERIVED)) });
  });
});
