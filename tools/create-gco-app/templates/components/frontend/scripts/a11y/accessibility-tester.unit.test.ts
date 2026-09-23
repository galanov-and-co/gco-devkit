import { describe, it, expect, vi, beforeEach } from 'vitest';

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

const createOkResponse = (status = 200) => ({ status: (): number => status });

const mockPage = {
  goto: mockGoto,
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

import { AccessibilityTester } from './accessibility-tester.js';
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
     * `base`, and the base moves with the project's frontend count.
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
        waitUntil: 'networkidle',
        timeout: 20000,
      });
    });

    it('should use default timeout when not configured', async () => {
      mockAnalyze.mockResolvedValue(createAxeResults([]));

      await tester.runAxeCheck(['http://localhost:4321/']);

      expect(mockGoto).toHaveBeenCalledWith('http://localhost:4321/', {
        waitUntil: 'networkidle',
        timeout: 30000,
      });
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
