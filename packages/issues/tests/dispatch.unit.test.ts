import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED } from '../src/gh.js';
import { runCli } from '../src/cli.js';
import { loadSchema } from '../src/schema/load.js';
import { ITEM_VERBS, usage } from '../src/usage.js';

const USAGE = usage(loadSchema());
import { makeGh, makeNode, run, UNAUTHENTICATED, walk } from './helpers.js';
import { mutatedSchema } from './schema-fixtures.js';

let sandbox: string;

beforeEach(() => {
  sandbox = mkdtempSync(path.join(tmpdir(), 'gco-issues-'));
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
  process.exitCode = undefined;
});

describe('dispatch', () => {
  it('prints usage and refuses an unknown verb', async () => {
    const { code, text } = await run(['groom']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('capture');
    expect(text).toContain('groom');
  });

  it('prints usage for no verb at all', async () => {
    const { code, text } = await run([]);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('Usage');
  });

  it('prints usage and exits 0 for --help, calling nothing', async () => {
    const { code, text, calls } = await run(['--help']);
    expect(code).toBe(EXIT_OK);
    expect(text).toBe(USAGE);
    expect(calls).toEqual([]);
  });

  describe('renders every value list from the schema, so a display rename needs no code diff (D14)', () => {
    const renamed = mutatedSchema((raw) => {
      const option = (field: string, key: string): Record<string, unknown> =>
        raw.fields.find((entry) => entry['key'] === field)!.options!.find((entry) => entry['key'] === key)!;
      option('priority', 'p0')['name'] = 'Critical';
      option('effort', 'xs')['name'] = 'Tiny';
      raw.issue_types.find((type) => type['key'] === 'task')!['name'] = 'Chore';
    });

    it('in the usage text', async () => {
      const { code, text } = await run(['--help'], {}, { schema: renamed });
      expect(code).toBe(EXIT_OK);
      expect(text).toContain('[--type Chore|Bug|Feature]');
      expect(text).toContain('[--priority Critical|P1|P2|P3 --incident]');
      expect(text).toContain('[--priority Critical|P1|P2|P3 --rationale <r>] [--effort Tiny|S|M|L]');
      expect(text).not.toMatch(/\bP0\b|\bXS\b|\bTask\b/);
    });

    it('in the shipped schema, unchanged', () => {
      expect(USAGE).toContain('[--type Task|Bug|Feature]');
      expect(USAGE).toContain('[--priority P0|P1|P2|P3 --rationale <r>] [--effort XS|S|M|L]');
    });

    it.each([
      ['start', ['start', '--issue', 'gco-portfolio#3'], { item: [makeNode({ fields: { status: 'Ready' } })] }],
      ['ready', ['ready', '--issue', 'gco-portfolio#3'], { item: [makeNode({ fields: { status: 'Inbox' } })] }],
      ['capture', ['capture', '--repo', 'gco-wiki', '--title', 'x', '--incident'], {}],
      ['capture', ['capture', '--repo', 'gco-wiki', '--title', 'x', '--priority', 'critical'], {}],
    ])('in %s refusals', async (_verb, argv, board) => {
      const { code, text } = await run(argv, board, { schema: renamed });
      expect(code).toBe(EXIT_REFUSED);
      expect(text).toContain('--priority <Critical|P1|P2|P3>');
      expect(text).not.toContain('P0');
    });
  });

  it('names every item verb in the usage text', () => {
    for (const verb of ITEM_VERBS) expect(USAGE).toMatch(new RegExp(`^  ${verb} `, 'm'));
  });

  it('refuses an unknown option rather than ignoring it', async () => {
    const { code, text } = await run(['set', '--issue', 'gco-wiki#1', '--urgency', 'high']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('--urgency');
  });

  it('refuses a stray positional argument', async () => {
    const { code, text, calls } = await run(['start', 'gco-wiki#1']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('gco-wiki#1');
    expect(calls).toEqual([]);
  });

  // A removed flag is not a typo. Each retired flag names ITS OWN destination.
  it.each([
    ['--initiative', 'x', /issues:link/],
    ['--facet', 'corpus', /Facets Affected:/],
  ])('sends %s to its own destination, not to a generic line', async (flag, value, destination) => {
    const { code, text } = await run(['set', '--issue', 'gco-wiki#1', flag, value]);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(destination);
    expect(text).toMatch(/Removed with the project field it wrote/);
  });

  it('sends --kind nowhere, and says so', async () => {
    const { code, text } = await run(['set', '--issue', 'gco-wiki#1', '--kind', 'Product']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/--kind {2,}nowhere\./);
    expect(text).not.toMatch(/issues:link/);
    expect(text).not.toMatch(/Facets Affected:/);
  });

  it('leaves an ordinary typo with the generic refusal', async () => {
    const { code, text } = await run(['set', '--issue', 'gco-wiki#1', '--urgency', 'high']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).not.toMatch(/Removed with the project field/);
  });

  it('lists every retired flag given, and only those', async () => {
    const { text } = await run(['set', '--issue', 'gco-wiki#1', '--kind', 'Product', '--initiative', 'x']);
    expect(text).toMatch(/--kind/);
    expect(text).toMatch(/--initiative/);
    expect(text).not.toMatch(/--facet/);
  });
});

describe('every call is gh api graphql', () => {
  // The verbs that resolve an existing item, each on its most common path. None may reach a
  // `gh project` or `gh issue` subcommand: their cost is invisible to `rateLimit`, and no
  // measurement shows one cheaper (see `MEASUREMENTS`).
  const RESOLVING_VERBS: Array<[string, string[]]> = [
    ['capture', ['capture', '--repo', 'gco-wiki', '--title', 'A finding']],
    ['set --effort', ['set', '--issue', 'gco-portfolio#3', '--effort', 'M']],
    ['set --priority', ['set', '--issue', 'gco-portfolio#3', '--priority', 'P1', '--rationale', 'below #7']],
    ['park', ['park', '--issue', 'gco-portfolio#3', '--rationale', 'below #7']],
    ['reject', ['reject', '--issue', 'gco-portfolio#3', '--rationale', 'below #7']],
    ['ready --issue', ['ready', '--issue', 'gco-portfolio#3']],
    ['ready --all', ['ready', '--all']],
    ['start', ['start', '--issue', 'gco-portfolio#3']],
    ['log', ['log', '--issue', 'gco-portfolio#3', '--message', 'x']],
    ['add', ['add', '--issue', 'gco-wiki#99']],
    ['link', ['link', '--issue', 'gco-portfolio#3', '--parent', 'gco-devkit#7']],
  ];

  it.each(RESOLVING_VERBS)('issues %s draws on no cli pool', async (_name, argv) => {
    const { calls } = await run(argv, {
      nodes: [makeNode({ fields: { Status: 'Ready', Groomed: '2026-08-14' } })],
    });
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.args.slice(0, 2)).toEqual(['api', 'graphql']);
      expect(call.pool).not.toBe('cli');
    }
  });

  it('selects rateLimit on every query', async () => {
    const { calls } = await run(['set', '--issue', 'gco-portfolio#3', '--priority', 'P1', '--rationale', 'below #7']);
    const queries = calls.filter((call) => call.query.startsWith('query'));
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) expect(query.query).toContain('rateLimit { cost remaining }');
  });
});

describe('the four states a whole-board listing could never report', () => {
  const start = ['start', '--issue', 'gco-portfolio#3'];

  it('refuses when the repository does not resolve', async () => {
    const { code, text } = await run(start, {
      item: () => ({ code: 1, stdout: JSON.stringify({ data: { repository: null } }) }),
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('galanov-and-co/gco-portfolio does not exist');
  });

  it('refuses when the number is a pull request, and says so', async () => {
    const { code, text } = await run(start, {
      item: () => ({ code: 1, stdout: JSON.stringify({ data: { repository: { issue: null } } }) }),
      pullRequest: { number: 3 },
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/is a pull request, not an issue/);
  });

  it('refuses when the number is neither an issue nor a pull request', async () => {
    const { code, text } = await run(start, {
      item: () => ({ code: 1, stdout: JSON.stringify({ data: { repository: { issue: null } } }) }),
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('has no issue #3');
  });

  it('refuses an archived item rather than writing where nobody is looking', async () => {
    const { code, text, calls } = await run(start, {
      item: [makeNode({ isArchived: true, fields: { Status: 'Ready', Groomed: '2026-08-14' } })],
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/ARCHIVED/);
    expect(calls.some((call) => call.query.startsWith('mutation'))).toBe(false);
  });

  it('fails LOUD, not refuses, when the query itself could not run', async () => {
    const { code, text } = await run(start, { fail: () => ({ code: 1, stderr: 'HTTP 502' }) });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('gco-portfolio#3');
    expect(text).toContain('Nothing was written');
  });
});

describe('the fail-loud contract, with gh unauthenticated', () => {
  const invocations: Array<[string, string[], string]> = [
    ['capture', ['capture', '--repo', 'gco-wiki', '--title', 'A captured finding', '--body', 'Detail here.'], 'A captured finding'],
    ['set', ['set', '--issue', 'gco-wiki#1', '--effort', 'M'], 'gco-wiki#1'],
    ['set --priority', ['set', '--issue', 'gco-wiki#1', '--priority', 'P1', '--rationale', 'below #7'], 'below #7'],
    ['park', ['park', '--issue', 'gco-wiki#1', '--rationale', 'later'], 'gco-wiki#1'],
    ['reject', ['reject', '--issue', 'gco-wiki#1', '--rationale', 'dead'], 'gco-wiki#1'],
    ['ready', ['ready', '--issue', 'gco-wiki#1'], 'gco-wiki#1'],
    ['ready --all', ['ready', '--all'], 'Status = Ready'],
    ['start', ['start', '--issue', 'gco-wiki#1'], 'gco-wiki#1'],
    ['add', ['add', '--issue', 'gco-wiki#1'], 'gco-wiki#1'],
    ['link', ['link', '--issue', 'gco-wiki#1', '--parent', 'gco-wiki#2'], 'parent: galanov-and-co/gco-wiki#2'],
  ];

  it.each(invocations)('issues %s exits 2 and echoes the item text, writing no local file', async (_name, argv, echoed) => {
    const before = walk(sandbox);
    const { code, text } = await run(argv, UNAUTHENTICATED, { cwd: sandbox });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain(echoed);
    expect(text).toContain('Nothing was written, and nothing was saved locally.');
    // The negative: no local fallback file, anywhere.
    expect(walk(sandbox)).toEqual(before);
  });

  it('names `gh` itself when the binary is missing', async () => {
    const { code, text } = await run(['start', '--issue', 'gco-wiki#1'], {
      fail: () => ({ code: 127, spawnError: 'ENOENT', stderr: 'spawn gh ENOENT' }),
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('`gh` is not installed');
  });
});

describe('the process exit code', () => {
  async function exitCodeOf(argv: string[], board: Parameters<typeof makeGh>[0] = {}): Promise<number | string | null | undefined> {
    process.exitCode = undefined;
    const { gh } = makeGh(board);
    await runCli({ argv, gh, log: () => undefined, today: () => '2026-08-14', cwd: sandbox });
    const code = process.exitCode;
    process.exitCode = undefined;
    return code;
  }

  it('is 0 when the verb did what it was asked', async () => {
    expect(
      await exitCodeOf(['start', '--issue', 'gco-portfolio#3'], {
        item: [makeNode({ fields: { Status: 'Ready', Groomed: '2026-08-14' } })],
      }),
    ).toBe(0);
  });

  describe('is 1 when the verb refused', () => {
    it('an option value outside its vocabulary', async () => {
      expect(await exitCodeOf(['set', '--issue', 'gco-portfolio#3', '--effort', 'XXL'])).toBe(1);
      expect(await exitCodeOf(['capture', '--repo', 'gco-wiki', '--title', 'x', '--type', 'Chore'])).toBe(1);
    });

    it('an ungroomed start', async () => {
      expect(await exitCodeOf(['start', '--issue', 'gco-portfolio#3'], { item: [makeNode({ fields: { Status: 'Ready' } })] })).toBe(1);
    });

    it.each([['In Progress'], ['Done']])('a ready over an item already past Ready (%s)', async (status) => {
      expect(
        await exitCodeOf(['ready', '--issue', 'gco-portfolio#3'], {
          item: [makeNode({ fields: { Status: status, Groomed: '2026-08-14' } })],
        }),
      ).toBe(1);
    });

    it('an unknown verb or option', async () => {
      expect(await exitCodeOf(['no-such-verb'])).toBe(1);
      expect(await exitCodeOf(['start', '--issue', 'gco-portfolio#3', '--urgency', 'high'])).toBe(1);
    });
  });

  it('is 2 when the verb could not run', async () => {
    expect(await exitCodeOf(['start', '--issue', 'gco-portfolio#3'], UNAUTHENTICATED)).toBe(2);
  });
});
