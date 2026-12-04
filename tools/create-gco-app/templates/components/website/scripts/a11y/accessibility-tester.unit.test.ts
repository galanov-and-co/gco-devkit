import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockAnalyze = vi.fn();
const mockWithTags = vi.fn();
const mockExclude = vi.fn();
const mockOptions = vi.fn();

const createAxeBuilderChain = () => ({
  options: mockOptions,
  withTags: mockWithTags,
  exclude: mockExclude,
  analyze: mockAnalyze,
});

const mockGoto = vi.fn();
const mockWaitForTimeout = vi.fn();
const mockAddInitScript = vi.fn();
const mockWaitForFunction = vi.fn();
const mockEvaluate = vi.fn();

const createOkResponse = (status = 200) => ({ status: (): number => status });

const mockPage = {
  goto: mockGoto,
  addInitScript: mockAddInitScript,
  waitForFunction: mockWaitForFunction,
  evaluate: mockEvaluate,
  waitForTimeout: mockWaitForTimeout,
};

const mockContextClose = vi.fn();
const mockContext = {
  newPage: vi.fn().mockResolvedValue(mockPage),
  close: mockContextClose,
};

const mockBrowserClose = vi.fn();
const mockBrowser = {
  newContext: vi.fn().mockResolvedValue(mockContext),
  close: mockBrowserClose,
};

const mockLaunch = vi.fn().mockResolvedValue(mockBrowser);

vi.mock('@playwright/test', () => ({
  chromium: {
    launch: (...args: unknown[]): unknown => mockLaunch(...args),
  },
}));

vi.mock('@axe-core/playwright', () => ({
  default: vi.fn().mockImplementation(function () {
    return createAxeBuilderChain();
  }),
}));

import {
  AccessibilityTester,
  COUNT_OPEN_READS,
  SETTLE_FONTS,
  settledPredicate,
  settledState,
} from './accessibility-tester.js';
import type { AccessibilityConfig } from './config-manager.js';

const createViolation = (description: string) => ({
  id: 'rule-id',
  description,
  help: 'Help',
  helpUrl: 'https://example.com',
  impact: 'serious' as const,
  tags: ['wcag2a'],
  nodes: [{ target: ['#main'], html: '<div>test</div>' }],
});

const createAxeResults = (
  violations: ReturnType<typeof createViolation>[],
  engineVersion = '4.11.1',
) => ({
  violations,
  passes: [],
  incomplete: [],
  inapplicable: [],
  testEngine: { name: 'axe-core', version: engineVersion },
  testRunner: { name: '@axe-core/playwright' },
  testEnvironment: { userAgent: 'test' },
});

describe('AccessibilityTester', () => {
  let tester: AccessibilityTester;

  beforeEach(() => {
    tester = new AccessibilityTester(null);
    vi.clearAllMocks();

    mockLaunch.mockResolvedValue(mockBrowser);
    mockBrowser.newContext.mockResolvedValue(mockContext);
    mockContext.newPage.mockResolvedValue(mockPage);
    mockGoto.mockResolvedValue(createOkResponse());
    mockWaitForTimeout.mockResolvedValue(undefined);
    mockAddInitScript.mockResolvedValue(undefined);
    mockWaitForFunction.mockResolvedValue(true);
    mockEvaluate.mockResolvedValue(undefined);
    mockContextClose.mockResolvedValue(undefined);
    mockBrowserClose.mockResolvedValue(undefined);

    mockWithTags.mockReturnValue(createAxeBuilderChain());
    mockOptions.mockReturnValue(createAxeBuilderChain());
    mockExclude.mockReturnValue(createAxeBuilderChain());
    mockAnalyze.mockResolvedValue(createAxeResults([]));
  });

  describe('verifyBrowserAvailable()', () => {
    it('should resolve when Chromium launches successfully', async () => {
      await expect(tester.verifyBrowserAvailable()).resolves.toBeUndefined();
      expect(mockLaunch).toHaveBeenCalledWith({ headless: true });
      expect(mockBrowserClose).toHaveBeenCalled();
    });

    it('should throw when Chromium is not installed', async () => {
      mockLaunch.mockRejectedValueOnce(new Error('Browser not found'));

      await expect(tester.verifyBrowserAvailable()).rejects.toThrow(
        'Playwright Chromium browser not available. Run "pnpm exec playwright install chromium" to install.',
      );
    });
  });

  describe('runAxeCheck() - scanned-page attribution', () => {
    /**
     * Zero violations is the expected result, so it is the result nobody
     * questions. The report therefore carries the URLs it actually loaded and
     * the statuses they answered — `.axe.json`'s `path` follows the Astro
     * `base`, and the base moves with the project's website count.
     */
    it('names every URL it loaded, with the status, on a clean run', async () => {
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      const report = await tester.runAxeCheck([
        'http://localhost:4321/main/',
        'http://localhost:4321/main/about/',
      ]);

      expect(report.violations).toHaveLength(0);
      expect(report.scannedPages).toEqual([
        { url: 'http://localhost:4321/main/', httpStatus: 200 },
        { url: 'http://localhost:4321/main/about/', httpStatus: 200 },
      ]);
    });

    it('does not name a URL whose load was rejected', async () => {
      // The soundness gate aborts on a non-2xx, so an unreachable page must not
      // appear as scanned — that is precisely the case this field exists for.
      mockGoto
        .mockResolvedValueOnce(createOkResponse(200))
        .mockResolvedValueOnce(createOkResponse(404));

      const report = await tester.runAxeCheck([
        'http://localhost:4321/main/',
        'http://localhost:4321/gone/',
      ]);

      expect(report.failedChecks).toBe(1);
      expect(report.scannedPages).toEqual([
        { url: 'http://localhost:4321/main/', httpStatus: 200 },
      ]);
    });
  });

  describe('runAxeCheck() - violation aggregation', () => {
    it('should aggregate violations from multiple URLs', async () => {
      mockAnalyze
        .mockResolvedValueOnce(createAxeResults([createViolation('Page 1 violation')]))
        .mockResolvedValueOnce(createAxeResults([createViolation('Page 2 violation')]));

      const urls = ['http://localhost:4321/page1', 'http://localhost:4321/page2'];
      const report = await tester.runAxeCheck(urls);

      expect(report.violations).toHaveLength(2);
      expect(report.completedChecks).toBe(2);
      expect(report.failedChecks).toBe(0);
      expect(report.violations[0]!.description).toBe(
        '[http://localhost:4321/page1] Page 1 violation',
      );
      expect(report.violations[1]!.description).toBe(
        '[http://localhost:4321/page2] Page 2 violation',
      );
    });

    it('should track failed checks when URLs fail', async () => {
      mockAnalyze
        .mockResolvedValueOnce(createAxeResults([]))
        .mockRejectedValueOnce(new Error('Navigation timeout'))
        .mockResolvedValueOnce(createAxeResults([]));

      const urls = [
        'http://localhost:4321/page1',
        'http://localhost:4321/fail',
        'http://localhost:4321/page3',
      ];

      const report = await tester.runAxeCheck(urls);

      expect(report.completedChecks).toBe(2);
      expect(report.failedChecks).toBe(1);
      expect(report.violations).toHaveLength(0);
    });

    it('should continue checking remaining URLs when one fails', async () => {
      mockAnalyze
        .mockRejectedValueOnce(new Error('First check failed'))
        .mockResolvedValueOnce(createAxeResults([createViolation('Violation from URL 2')]))
        .mockResolvedValueOnce(createAxeResults([createViolation('Violation from URL 3')]));

      const urls = [
        'http://localhost:4321/fail',
        'http://localhost:4321/page2',
        'http://localhost:4321/page3',
      ];

      const report = await tester.runAxeCheck(urls);

      expect(report.completedChecks).toBe(2);
      expect(report.failedChecks).toBe(1);
      expect(report.violations).toHaveLength(2);
    });

    it('should return empty report when all checks fail', async () => {
      mockAnalyze.mockRejectedValue(new Error('All checks failed'));

      const urls = ['http://localhost:4321/page1', 'http://localhost:4321/page2'];

      const report = await tester.runAxeCheck(urls);

      expect(report.completedChecks).toBe(0);
      expect(report.failedChecks).toBe(2);
      expect(report.violations).toHaveLength(0);
    });

    it('should handle empty URL array', async () => {
      const report = await tester.runAxeCheck([]);

      expect(report.completedChecks).toBe(0);
      expect(report.failedChecks).toBe(0);
      expect(report.violations).toHaveLength(0);
    });

    it('should fail the check (NOT scan axe) when the page returns a non-2xx status', async () => {
      // Soundness regression: prior to the fix the checker happily ran axe
      // against whatever HTML came back (e.g. an Astro 404 page) — making the
      // gate vacuous when the configured `path` did not match Astro's `base`.
      mockGoto.mockResolvedValueOnce(createOkResponse(404));

      const report = await tester.runAxeCheck(['http://localhost:4321/wrong/']);

      expect(report.completedChecks).toBe(0);
      expect(report.failedChecks).toBe(1);
      expect(mockAnalyze).not.toHaveBeenCalled();
    });

    it('should fail the check when the page returns no response object', async () => {
      mockGoto.mockResolvedValueOnce(null);

      const report = await tester.runAxeCheck(['http://localhost:4321/main/']);

      expect(report.completedChecks).toBe(0);
      expect(report.failedChecks).toBe(1);
      expect(mockAnalyze).not.toHaveBeenCalled();
    });
  });

  describe('runAxeCheck() - configuration', () => {
    it('should apply tags from config', async () => {
      const config: AccessibilityConfig = {
        urls: [],
        axe: { tags: ['wcag2a', 'wcag2aa'] },
      };
      tester = new AccessibilityTester(config);
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockWithTags).toHaveBeenCalledWith(['wcag2a', 'wcag2aa']);
    });

    /**
     * `AxeBuilder#options` REPLACES the builder's whole option object, and
     * `withTags` only sets `runOnly` on it — so `options` after `withTags`
     * silently discards the tag set, and with it `target-size` (which is
     * `enabled: false` unless a tag selects it) and `color-contrast-enhanced`.
     * The order is the contract, not a detail.
     */
    it('passes rules and checks to axe as run options BEFORE the tag set', async () => {
      const config: AccessibilityConfig = {
        urls: [],
        axe: {
          tags: ['wcag22aa'],
          rules: { 'color-contrast-enhanced': { enabled: false } },
          checks: {
            'target-size': { options: { minSize: 44 } },
            'target-offset': { enabled: false },
          },
        },
      };
      tester = new AccessibilityTester(config);

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockOptions).toHaveBeenCalledTimes(1);
      expect(mockOptions.mock.calls[0]).toEqual([
        {
          rules: { 'color-contrast-enhanced': { enabled: false } },
          checks: {
            'target-size': { options: { minSize: 44 } },
            'target-offset': { enabled: false },
          },
        },
      ]);
      expect(mockWithTags).toHaveBeenCalledTimes(1);
      expect(mockOptions.mock.invocationCallOrder[0]).toBeLessThan(
        mockWithTags.mock.invocationCallOrder[0]!,
      );
    });

    it('passes checks alone when no rules are configured', async () => {
      const config: AccessibilityConfig = {
        urls: [],
        axe: { tags: ['wcag22aa'], checks: { 'target-size': { options: { minSize: 44 } } } },
      };
      tester = new AccessibilityTester(config);

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockOptions.mock.calls).toEqual([
        [{ checks: { 'target-size': { options: { minSize: 44 } } } }],
      ]);
    });

    it('passes rules alone when no checks are configured', async () => {
      const config: AccessibilityConfig = {
        urls: [],
        axe: { tags: ['wcag22aa'], rules: { region: { enabled: false } } },
      };
      tester = new AccessibilityTester(config);

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockOptions.mock.calls).toEqual([[{ rules: { region: { enabled: false } } }]]);
    });

    it('does not call options when neither rules nor checks is configured', async () => {
      const config: AccessibilityConfig = { urls: [], axe: { tags: ['wcag2a'] } };
      tester = new AccessibilityTester(config);

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockOptions).not.toHaveBeenCalled();
      expect(mockWithTags).toHaveBeenCalledTimes(1);
    });

    it('should apply exclude selectors from config', async () => {
      const config: AccessibilityConfig = {
        urls: [],
        axe: { exclude: ['.sr-only', '[aria-hidden="true"]'] },
      };
      tester = new AccessibilityTester(config);
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockExclude).toHaveBeenCalledTimes(2);
      expect(mockExclude).toHaveBeenCalledWith('.sr-only');
      expect(mockExclude).toHaveBeenCalledWith('[aria-hidden="true"]');
    });

    it('should apply timeout from config to page navigation', async () => {
      const config: AccessibilityConfig = {
        urls: [],
        axe: { timeout: 20000 },
      };
      tester = new AccessibilityTester(config);
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockGoto).toHaveBeenCalledWith('http://localhost:4321/', {
        waitUntil: 'load',
        timeout: 20000,
      });
    });

    it('should use default timeout when not configured', async () => {
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockGoto).toHaveBeenCalledWith('http://localhost:4321/', {
        waitUntil: 'load',
        timeout: 30000,
      });
    });

    it('counts reads from the first script, then waits for the settled page and its fonts before axe', async () => {
      const order: string[] = [];
      mockAddInitScript.mockImplementation(() => order.push('count reads'));
      mockGoto.mockImplementation(() => {
        order.push('goto');
        return createOkResponse();
      });
      mockWaitForFunction.mockImplementation(() => order.push('settled'));
      mockEvaluate.mockImplementation(() => order.push('fonts'));
      mockAnalyze.mockImplementation(() => {
        order.push('axe');
        return createAxeResults([]);
      });

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(order).toEqual(['count reads', 'goto', 'settled', 'fonts', 'axe']);
      expect(mockAddInitScript).toHaveBeenCalledWith({ content: COUNT_OPEN_READS });
      expect(mockWaitForFunction).toHaveBeenCalledWith(settledPredicate(undefined), undefined, {
        polling: 'raf',
        timeout: expect.any(Number) as number,
      });
      expect(mockEvaluate).toHaveBeenCalledWith(SETTLE_FONTS);
    });

    it('gives the settled wait what is left of the one timeout after the load', async () => {
      let clock = 1_000;
      vi.spyOn(Date, 'now').mockImplementation(() => clock);
      mockGoto.mockImplementation(() => {
        clock += 12_000;
        return createOkResponse();
      });

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockGoto).toHaveBeenCalledWith('http://localhost:4321/', {
        waitUntil: 'load',
        timeout: 30000,
      });
      expect(mockWaitForFunction).toHaveBeenCalledWith(settledPredicate(undefined), undefined, {
        polling: 'raf',
        timeout: 18_000,
      });
      vi.mocked(Date.now).mockRestore();
    });

    it('fails a page that never settles with its URL and what the wait last saw', async () => {
      const seen = { mark: 'present', busy: [], openReads: 1 };
      mockWaitForFunction.mockRejectedValue(
        Object.assign(new Error('page.waitForFunction: Timeout 30000ms exceeded.'), {
          name: 'TimeoutError',
        }),
      );
      mockEvaluate.mockImplementation((expression: string) =>
        Promise.resolve(expression === settledState('html[data-ready]') ? seen : undefined),
      );
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const report = await tester.runAxeCheck(['http://localhost:4321/en/'], 'html[data-ready]');

      expect(report.failedChecks).toBe(1);
      expect(mockAnalyze).not.toHaveBeenCalled();
      const reason = errors.mock.calls.find(
        ([label]) => label === 'URL check failed:',
      )?.[1] as Error;
      expect(reason.message).toBe(
        'Accessibility check aborted for http://localhost:4321/en/: the page did not settle within 30000 ms ' +
          `(last seen: ${JSON.stringify(seen)}).`,
      );
      expect((reason.cause as Error).message).toContain('Timeout 30000ms exceeded');
      errors.mockRestore();
    });

    it('says what failed when the settled wait ends for another reason, with the cause kept', async () => {
      const closed = new Error(
        'page.waitForFunction: Target page, context or browser has been closed',
      );
      mockWaitForFunction.mockRejectedValue(closed);
      mockEvaluate.mockRejectedValue(new Error('closed'));
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const report = await tester.runAxeCheck(['http://localhost:4321/en/']);

      expect(report.failedChecks).toBe(1);
      const reason = errors.mock.calls.find(
        ([label]) => label === 'URL check failed:',
      )?.[1] as Error;
      expect(reason.message).toBe(
        'Accessibility check aborted for http://localhost:4321/en/: the settled wait failed: ' +
          `${closed.message} (last seen: unreadable).`,
      );
      expect(reason.cause).toBe(closed);
      errors.mockRestore();
    });

    it('waits for the ready mark it is given', async () => {
      await tester.runAxeCheck(['http://localhost:4321/'], 'html[data-ready]');

      expect(mockWaitForFunction).toHaveBeenCalledWith(
        settledPredicate('html[data-ready]'),
        undefined,
        { polling: 'raf', timeout: expect.any(Number) as number },
      );
    });

    it('should apply loadDelay from config', async () => {
      const config: AccessibilityConfig = {
        urls: [],
        axe: { loadDelay: 3000 },
      };
      tester = new AccessibilityTester(config);
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockWaitForTimeout).toHaveBeenCalledWith(3000);
    });

    it('should skip loadDelay when not configured', async () => {
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockWaitForTimeout).not.toHaveBeenCalled();
    });
  });

  describe('runAxeCheck() - the check deadline', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('fails an entry still pending at twice the timeout plus the load delay, closes its context and goes on', async () => {
      vi.useFakeTimers();
      tester = new AccessibilityTester({
        urls: [],
        axe: { timeout: 1000, loadDelay: 500, concurrency: 1 },
      });
      // A page whose script never yields: the settled wait does not return, whatever its own timeout.
      let closeHeldPage: (error: Error) => void = () => undefined;
      mockWaitForFunction.mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          closeHeldPage = reject;
        }),
      );
      mockContextClose.mockImplementationOnce(() => {
        closeHeldPage(
          new Error('page.waitForFunction: Target page, context or browser has been closed'),
        );
        return Promise.resolve();
      });
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const run = tester.runAxeCheck([
        'http://localhost:4321/en/loop/',
        'http://localhost:4321/en/',
      ]);
      await vi.advanceTimersByTimeAsync(2499);
      expect(mockContextClose).not.toHaveBeenCalled();
      expect(mockGoto).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      const report = await run;

      expect(report.failedChecks).toBe(1);
      expect(report.completedChecks).toBe(1);
      expect(report.scannedPages).toEqual([{ url: 'http://localhost:4321/en/', httpStatus: 200 }]);
      const reason = errors.mock.calls.find(
        ([label]) => label === 'URL check failed:',
      )?.[1] as Error;
      expect(reason.message).toBe(
        'Accessibility check aborted for http://localhost:4321/en/loop/: the check did not finish within 2500 ms.',
      );
      expect(mockContextClose).toHaveBeenCalledTimes(2);
      errors.mockRestore();
    });

    it('leaves no timer behind once a check finishes', async () => {
      vi.useFakeTimers();

      const report = await tester.runAxeCheck(['http://localhost:4321/en/']);

      expect(report.completedChecks).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('runAxeCheck() - testEngine version', () => {
    it('should capture testEngine.version from axe results', async () => {
      mockAnalyze.mockResolvedValue(createAxeResults([], '4.11.1'));

      const report = await tester.runAxeCheck(['http://localhost:4321/']);

      expect(report.testEngine.version).toBe('4.11.1');
    });

    it('should use version from first successful result', async () => {
      mockAnalyze
        .mockRejectedValueOnce(new Error('Failed'))
        .mockResolvedValueOnce(createAxeResults([], '4.11.1'))
        .mockResolvedValueOnce(createAxeResults([], '4.11.2'));

      const report = await tester.runAxeCheck([
        'http://localhost:4321/fail',
        'http://localhost:4321/page1',
        'http://localhost:4321/page2',
      ]);

      expect(report.testEngine.version).toBe('4.11.1');
    });

    it('should fall back to unknown when all checks fail', async () => {
      mockAnalyze.mockRejectedValue(new Error('Failed'));

      const report = await tester.runAxeCheck(['http://localhost:4321/']);

      expect(report.testEngine.version).toBe('unknown');
    });
  });

  describe('runAxeCheck() - concurrency', () => {
    it('should respect concurrency config', async () => {
      const config: AccessibilityConfig = {
        urls: [],
        axe: { concurrency: 1 },
      };
      tester = new AccessibilityTester(config);

      const callOrder: number[] = [];
      let callIndex = 0;
      mockAnalyze.mockImplementation(() => {
        callOrder.push(callIndex++);
        return Promise.resolve(createAxeResults([]));
      });

      await tester.runAxeCheck([
        'http://localhost:4321/page1',
        'http://localhost:4321/page2',
        'http://localhost:4321/page3',
      ]);

      // With concurrency=1, each URL should complete before the next starts
      expect(callOrder).toEqual([0, 1, 2]);
      expect(mockBrowser.newContext).toHaveBeenCalledTimes(3);
    });

    it('should use default concurrency of 3 when not configured', async () => {
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      // 5 URLs with default concurrency of 3 means 2 batches: [3, 2]
      await tester.runAxeCheck([
        'http://localhost:4321/page1',
        'http://localhost:4321/page2',
        'http://localhost:4321/page3',
        'http://localhost:4321/page4',
        'http://localhost:4321/page5',
      ]);

      expect(mockBrowser.newContext).toHaveBeenCalledTimes(5);
    });
  });

  describe('runAxeCheck() - browser lifecycle', () => {
    it('should close browser after successful checks', async () => {
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockBrowserClose).toHaveBeenCalled();
    });

    it('should close browser even when all checks fail', async () => {
      mockAnalyze.mockRejectedValue(new Error('Failed'));

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockBrowserClose).toHaveBeenCalled();
    });

    it('should close context for each URL', async () => {
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      await tester.runAxeCheck(['http://localhost:4321/page1', 'http://localhost:4321/page2']);

      expect(mockContextClose).toHaveBeenCalledTimes(2);
    });

    it('should create isolated context per URL', async () => {
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      await tester.runAxeCheck(['http://localhost:4321/page1', 'http://localhost:4321/page2']);

      expect(mockBrowser.newContext).toHaveBeenCalledTimes(2);
    });
  });
});

/** Runs a page script against a stand-in `window`, `document` and `Response`. */
function inPage<T>(script: string, globals: Record<string, unknown>): T {
  const names = Object.keys(globals);
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the scripts are strings the page evaluates
  const run = new Function(...names, `return ${script}`) as (...values: unknown[]) => T;
  return run(...names.map((name) => globals[name]));
}

describe('COUNT_OPEN_READS', () => {
  it('counts each fetch until it answers and each body until it is read', async () => {
    class FakeResponse {
      json(): Promise<unknown> {
        return Promise.resolve({});
      }
      text(): Promise<string> {
        return Promise.resolve('');
      }
    }
    let answer: (response: FakeResponse) => void = () => undefined;
    const page: Record<string, unknown> = {
      fetch: () =>
        new Promise<FakeResponse>((resolve) => {
          answer = resolve;
        }),
    };
    inPage(COUNT_OPEN_READS, { window: page, Response: FakeResponse });
    const open = (): unknown => page['__a11yOpenReads'];
    expect(open()).toBe(0);

    const fetched = (page['fetch'] as () => Promise<FakeResponse>)();
    expect(open()).toBe(1);
    answer(new FakeResponse());
    const response = await fetched;
    expect(open()).toBe(0);

    const body = response.json();
    expect(open()).toBe(1);
    await body;
    expect(open()).toBe(0);
    await response.text();
    expect(open()).toBe(0);
  });
});

describe('settledPredicate', () => {
  /** A page whose mark, busy region and open reads the test sets. */
  function page(state: { mark: boolean; busy: boolean; open: number }) {
    const window: Record<string, unknown> = { __a11yOpenReads: state.open };
    const document = {
      querySelector: (selector: string): object | null => {
        if (selector === '[aria-busy="true"]') return state.busy ? {} : null;
        return state.mark ? {} : null;
      },
    };
    return {
      state,
      window,
      frame: (mark: string | undefined): boolean => {
        window['__a11yOpenReads'] = state.open;
        return inPage<boolean>(settledPredicate(mark), { window, document });
      },
    };
  }

  it('holds at the second settled frame poll in a row, across one frame boundary', () => {
    const at = page({ mark: true, busy: false, open: 0 });
    expect([at.frame('html[data-ready]'), at.frame('html[data-ready]')]).toEqual([false, true]);
  });

  it.each([
    ['the mark is missing', { mark: false, busy: false, open: 0 }],
    ['a region is busy', { mark: true, busy: true, open: 0 }],
    ['a read is open', { mark: true, busy: false, open: 1 }],
  ])('never holds while %s', (_case, state) => {
    const at = page(state);
    expect([1, 2, 3].map(() => at.frame('html[data-ready]'))).toEqual([false, false, false]);
  });

  it('starts counting again after a frame that was not settled', () => {
    const at = page({ mark: true, busy: false, open: 0 });
    at.frame(undefined);
    at.state.open = 1;
    expect(at.frame(undefined)).toBe(false);
    at.state.open = 0;
    expect([at.frame(undefined), at.frame(undefined)]).toEqual([false, true]);
  });

  it('needs no mark when given none', () => {
    const at = page({ mark: false, busy: false, open: 0 });
    expect([at.frame(undefined), at.frame(undefined)]).toEqual([false, true]);
  });
});

describe('settledState', () => {
  it('names the mark, each busy region and the open reads', () => {
    const regions = [
      { id: 'main', localName: 'main' },
      { id: '', localName: 'button' },
    ];
    const document = {
      querySelector: (): object | null => null,
      querySelectorAll: (): object[] => regions,
    };
    const window = { __a11yOpenReads: 2 };
    expect(inPage(settledState('html[data-ready]'), { window, document })).toEqual({
      mark: 'missing',
      busy: ['#main', 'button'],
      openReads: 2,
    });
    expect(inPage<{ mark: string }>(settledState(undefined), { window, document }).mark).toBe(
      'none',
    );
  });
});
