import { describe, expect, it, vi } from 'vitest';

import {
  NoUnexpectedSkips,
  findOffenders,
  globToRegExp,
  isInvoluntary,
  type SuiteNode,
  type TestCaseNode,
  type TestModuleNode,
} from '../dist/index.js';

// ---------------------------------------------------------------------------
// Fake vitest test-model stubs — minimal shapes with only the fields the code
// reads: module.moduleId, module.state(), fullName, options.mode, and a
// parent chain of { type, state, parent }. Keeping these hand-built means the
// reporter's logic is tested directly, not through a real vitest run (where
// every real skip is allowlisted and would give the gate zero signal).
//
// The suite imports the BUILT `dist/` output on purpose: the neuter proof
// (comment out `process.exitCode = 1` in the source, rebuild) only bites when
// the test exercises the compiled artifact, which is what consumers resolve.
// ---------------------------------------------------------------------------

interface FakeTestSpec {
  fullName: string;
  mode?: string;
  parent?: SuiteNode;
}

/** A skipped test stub; `type` is carried as vitest carries it, though the code never reads it. */
interface FakeTest extends TestCaseNode {
  readonly type: 'test';
}

/** A module stub: the module a test belongs to, and the root of its parent chain. */
interface FakeModule extends TestModuleNode {
  readonly type: 'module';
  _skipped: FakeTest[];
}

/**
 * Assemble a module plus its skipped tests. `tests` entries:
 *   { fullName, mode?, parent? }  parent is a suite stub or omitted (→ module).
 */
function makeScenario(
  moduleId: string,
  tests: FakeTestSpec[],
  moduleState = 'passed',
): FakeModule {
  const mod: FakeModule = {
    type: 'module',
    moduleId,
    state: () => moduleState,
    _skipped: [],
    children: { allTests: () => mod._skipped },
  };
  mod._skipped = tests.map((t) => ({
    type: 'test',
    fullName: t.fullName,
    options: { mode: t.mode ?? 'skip' },
    module: mod,
    parent: t.parent ?? mod,
  }));
  return mod;
}

function makeSuite(
  moduleOrParent: SuiteNode,
  opts: { state?: string; parent?: SuiteNode } = {},
): SuiteNode {
  const state = opts.state ?? 'passed';
  return {
    type: 'suite',
    state: () => state,
    parent: opts.parent ?? moduleOrParent,
  };
}

const OPENAPI_FILE =
  '/repo/packages/openapi-toolkit/src/__tests__/client-codegen.integration.test.ts';
const OPENAPI_ALLOW = [
  {
    file: '**/client-codegen.integration.test.ts',
    fullName: 'client codegen integration — generated files*',
  },
];

describe('globToRegExp', () => {
  it('** matches any path prefix', () => {
    const re = globToRegExp('**/foo.test.ts');
    expect(re.test('/a/b/foo.test.ts')).toBe(true);
    expect(re.test('/repo/pkg/tests/foo.test.ts')).toBe(true);
    expect(re.test('/a/b/other.test.ts')).toBe(false);
  });

  it('escapes the literal "." so it is not a regex wildcard', () => {
    const re = globToRegExp('a.b');
    expect(re.test('a.b')).toBe(true);
    expect(re.test('aXb')).toBe(false);
  });

  it('anchors both ends (no partial match)', () => {
    const re = globToRegExp('**/foo.test.ts');
    expect(re.test('/a/foo.test.ts.bak')).toBe(false);
  });

  it('* spans "/" so it matches a fullName containing a slash', () => {
    const re = globToRegExp('client codegen integration — generated files*');
    expect(
      re.test(
        'client codegen integration — generated files > generates health/health.ts tag file',
      ),
    ).toBe(true);
  });
});

describe('isInvoluntary', () => {
  const FILE = '/repo/packages/x/tests/x.test.ts';

  it('true for mode:"run" (authored to run, so a hook killed it)', () => {
    const mod = makeScenario(FILE, [{ fullName: 's > t', mode: 'run' }]);
    expect(isInvoluntary(mod._skipped[0]!)).toBe(true);
  });

  it('true when a NESTED ancestor suite failed (walks the parent chain)', () => {
    const mod = makeScenario(FILE, []);
    const outer = makeSuite(mod, { state: 'failed' });
    const inner = makeSuite(mod, { state: 'passed', parent: outer });
    const test: FakeTest = {
      type: 'test',
      fullName: 'outer > inner > t',
      options: { mode: 'skip' },
      module: mod,
      parent: inner,
    };
    expect(isInvoluntary(test)).toBe(true);
  });

  it('false for an authored it.skip with all ancestors passing', () => {
    const mod = makeScenario(FILE, [{ fullName: 's > t', mode: 'skip' }]);
    expect(isInvoluntary(mod._skipped[0]!)).toBe(false);
  });
});

describe('findOffenders', () => {
  const FILE = '/repo/packages/x/tests/x.test.ts';

  it('flags an authored non-allowlisted skip, classified authored', () => {
    const mod = makeScenario(FILE, [
      { fullName: 'suite > authored skip', mode: 'skip' },
    ]);
    const offenders = findOffenders([mod], []);
    expect(offenders).toHaveLength(1);
    expect(offenders[0]).toMatchObject({
      file: FILE,
      fullName: 'suite > authored skip',
      involuntary: false,
    });
  });

  it('flags a mode:"run" skip, classified involuntary', () => {
    const mod = makeScenario(FILE, [
      { fullName: 'suite > body never ran', mode: 'run' },
    ]);
    expect(findOffenders([mod], [])[0]?.involuntary).toBe(true);
  });

  it('flags a skip under a FAILED ancestor suite, classified involuntary', () => {
    const mod = makeScenario(FILE, []);
    const failedSuite = makeSuite(mod, { state: 'failed' });
    mod._skipped = [
      {
        type: 'test',
        fullName: 'failing suite > t',
        options: { mode: 'skip' },
        module: mod,
        parent: failedSuite,
      },
    ];
    expect(findOffenders([mod], [])[0]?.involuntary).toBe(true);
  });

  it('flags a skip in a FAILED module, classified involuntary', () => {
    const mod = makeScenario(FILE, [{ fullName: 'm > t', mode: 'skip' }], 'failed');
    expect(findOffenders([mod], [])[0]?.involuntary).toBe(true);
  });

  it('classifies it.todo (mode:"todo") as an authored offender', () => {
    const mod = makeScenario(FILE, [
      { fullName: 'suite > todo item', mode: 'todo' },
    ]);
    const offenders = findOffenders([mod], []);
    expect(offenders).toHaveLength(1);
    expect(offenders[0]?.involuntary).toBe(false);
  });

  it('does NOT flag a skip when BOTH file and fullName globs match', () => {
    const mod = makeScenario(OPENAPI_FILE, [
      {
        fullName:
          'client codegen integration — generated files > generates api.schemas.ts',
        mode: 'skip',
      },
    ]);
    expect(findOffenders([mod], OPENAPI_ALLOW)).toHaveLength(0);
  });

  it('allowlist * spans "/" (generates health/health.ts) → still allowed', () => {
    const mod = makeScenario(OPENAPI_FILE, [
      {
        fullName:
          'client codegen integration — generated files > generates health/health.ts tag file',
        mode: 'skip',
      },
    ]);
    expect(findOffenders([mod], OPENAPI_ALLOW)).toHaveLength(0);
  });

  it('still flags a differently-named skip in an allowlisted FILE (dual-key)', () => {
    const mod = makeScenario(OPENAPI_FILE, [
      { fullName: 'some other describe > sneaky skip', mode: 'skip' },
    ]);
    const offenders = findOffenders([mod], OPENAPI_ALLOW);
    expect(offenders).toHaveLength(1);
    expect(offenders[0]?.fullName).toBe('some other describe > sneaky skip');
  });
});

describe('NoUnexpectedSkips.onTestRunEnd', () => {
  it('sets process.exitCode = 1 and names the skip on an unexpected skip', () => {
    const mod = makeScenario('/repo/x.test.ts', [
      { fullName: 's > unexpected', mode: 'skip' },
    ]);
    const reporter = new NoUnexpectedSkips();
    const prev = process.exitCode;
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      reporter.onTestRunEnd([mod]);
      expect(process.exitCode).toBe(1);
      expect(spy).toHaveBeenCalledOnce();
      expect(spy.mock.calls[0]?.[0]).toContain('s > unexpected');
    } finally {
      spy.mockRestore();
      process.exitCode = prev;
    }
  });

  it('leaves process.exitCode untouched when only allowlisted skips exist', () => {
    const mod = makeScenario(OPENAPI_FILE, [
      {
        fullName:
          'client codegen integration — generated files > generates api.schemas.ts',
        mode: 'skip',
      },
    ]);
    const reporter = new NoUnexpectedSkips({ allow: OPENAPI_ALLOW });
    const prev = process.exitCode;
    process.exitCode = 0; // sentinel: an otherwise-green run
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      reporter.onTestRunEnd([mod]);
      expect(process.exitCode).toBe(0);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      process.exitCode = prev;
    }
  });
});
