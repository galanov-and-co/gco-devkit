import AxeBuilder from '@axe-core/playwright';
import { chromium, type Browser, type BrowserContext } from '@playwright/test';

import type { AccessibilityConfig } from './config-manager.js';
import { DEFAULTS, TIMEOUTS } from './constants.js';
import { sanitizeUrl } from './url-validator.js';

export interface AxeNodeCheck {
  id: string;
  data: unknown;
  relatedNodes?: unknown[];
  impact?: string;
  message?: string;
}

export interface AxeNode {
  target: (string | string[])[];
  html?: string;
  any?: AxeNodeCheck[];
  all?: AxeNodeCheck[];
  none?: AxeNodeCheck[];
  failureSummary?: string;
}

export interface AxeRuleResult {
  id: string;
  description: string;
  help: string;
  helpUrl: string;
  impact?: 'minor' | 'moderate' | 'serious' | 'critical' | null;
  tags: string[];
  nodes: AxeNode[];
}

/** One page axe actually loaded and analysed, with the status it answered. */
export interface ScannedPage {
  url: string;
  httpStatus: number;
}

export interface AxeReport {
  url: string;
  /**
   * The pages that were actually loaded and analysed, each with its HTTP status.
   *
   * A zero-violation report is indistinguishable from a report that scanned
   * nothing, so the report has to name what it scanned. The `path` in
   * `.axe.json` follows the Astro `base`, and the base is conditional on how
   * many websites the project has — when the two disagree the run aborts, but
   * "which URL did this green report cover?" must be answerable from the report
   * alone, without re-reading the config it was produced from.
   */
  scannedPages: ScannedPage[];
  timestamp: string;
  title: string;
  violations: AxeRuleResult[];
  passes: AxeRuleResult[];
  incomplete: AxeRuleResult[];
  inapplicable: AxeRuleResult[];
  completedChecks: number;
  failedChecks: number;
  testEngine: {
    name: string;
    version: string;
  };
  testRunner: {
    name: string;
    version?: string;
  };
  testEnvironment: {
    userAgent: string;
    windowWidth?: number;
    windowHeight?: number;
    orientationAngle?: number;
    orientationType?: string;
  };
}

/**
 * Counts the page's open reads: each `fetch` until it answers, each body's `json()` or `text()` until it is read. A
 * chained read, one the page starts once an earlier read is done, holds the scan when the page starts it in the same
 * run of microtasks, in the next task (`setTimeout(0)`) or in the next frame's callbacks: the count, or the frame
 * boundary `settledPredicate` waits across, covers it (galanov-and-co/freerun#175 review: 20/20). Started after two
 * frames it is missed (0/20), and after a 10 ms timer almost always (caught 1/20). A string, not a function: tsx adds
 * `__name` calls to a function's source, and the page has no `__name`.
 */
export const COUNT_OPEN_READS = `(() => {
  window.__a11yOpenReads = 0;
  const track = (read) => {
    window.__a11yOpenReads += 1;
    return read.finally(() => { window.__a11yOpenReads -= 1; });
  };
  const { fetch } = window;
  window.fetch = function (...args) { return track(fetch.apply(this, args)); };
  for (const name of ['json', 'text']) {
    const read = Response.prototype[name];
    Response.prototype[name] = function () { return track(read.call(this)); };
  }
})()`;

/**
 * True at the second frame poll in a row that finds the page settled, so across one frame boundary: `mark` (if any)
 * present, no region `aria-busy`, no read open. The boundary lets work a read's caller schedules for the next task or
 * frame run. A string, as above.
 */
export function settledPredicate(mark: string | undefined): string {
  return `(() => {
  const settled = ${JSON.stringify(mark ?? null)} === null || document.querySelector(${JSON.stringify(mark ?? '')}) !== null;
  const quiet = settled && document.querySelector('[aria-busy="true"]') === null && window.__a11yOpenReads === 0;
  window.__a11yQuietFrames = quiet ? (window.__a11yQuietFrames ?? 0) + 1 : 0;
  return window.__a11yQuietFrames >= 2;
})()`;
}

/** What `settledPredicate` last saw, for the error when a page never settles. A string, as above. */
export function settledState(mark: string | undefined): string {
  return `(() => ({
  mark: ${JSON.stringify(mark ?? null)} === null ? 'none' : document.querySelector(${JSON.stringify(mark ?? '')}) !== null ? 'present' : 'missing',
  busy: [...document.querySelectorAll('[aria-busy="true"]')].map((region) => region.id ? '#' + region.id : region.localName),
  openReads: window.__a11yOpenReads,
}))()`;
}

/** A forced layout, so every face the page uses starts loading, then `document.fonts.ready`. A string, as above. */
export const SETTLE_FONTS = `(async () => {
  document.body.getBoundingClientRect();
  await document.fonts.ready;
})()`;

interface UrlCheckResult {
  violations: AxeRuleResult[];
  testEngineVersion: string;
  /** The page this result covers — carried through so the report can name it. */
  scanned: ScannedPage;
}

export class AccessibilityTester {
  private config: AccessibilityConfig | null;

  constructor(config: AccessibilityConfig | null) {
    this.config = config;
  }

  async verifyBrowserAvailable(): Promise<void> {
    let browser: Browser | null = null;
    try {
      browser = await chromium.launch({ headless: true });
      console.log('Playwright Chromium browser available');
    } catch {
      throw new Error(
        'Playwright Chromium browser not available. Run "pnpm exec playwright install chromium" to install.',
      );
    } finally {
      await browser?.close();
    }
  }

  private async checkSingleUrl(
    browser: Browser,
    url: string,
    readyMark: string | undefined,
  ): Promise<UrlCheckResult> {
    const sanitizedUrl = sanitizeUrl(url);
    console.log(`Checking: ${sanitizedUrl}`);

    const timeout = this.config?.axe?.timeout ?? TIMEOUTS.AXE_ANALYSIS;
    // A deadline held in Node, for a page whose script never yields (galanov-and-co/freerun#177). One timeout for the
    // load and the settled wait, the load delay, then one timeout for the fonts and axe.
    const checkTimeout = 2 * timeout + (this.config?.axe?.loadDelay ?? 0);
    const context = await browser.newContext();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(
          new Error(
            `Accessibility check aborted for ${sanitizedUrl}: the check did not finish within ${checkTimeout} ms.`,
          ),
        );
      }, checkTimeout);
    });
    const check = this.scanPage(context, sanitizedUrl, readyMark, timeout);

    try {
      return await Promise.race([check, expired]);
    } finally {
      clearTimeout(timer);
      await context.close();
    }
  }

  private async scanPage(
    context: BrowserContext,
    sanitizedUrl: string,
    readyMark: string | undefined,
    timeout: number,
  ): Promise<UrlCheckResult> {
    const page = await context.newPage();
    // One deadline for the load and the settled wait together, for a page whose script yields.
    const deadline = Date.now() + timeout;

    await page.addInitScript({ content: COUNT_OPEN_READS });
    const response = await page.goto(sanitizedUrl, { waitUntil: 'load', timeout });

    // Soundness gate: axe MUST scan the intended page, not a 404 / error /
    // proxy body. Without this guard the checker is vacuous whenever the
    // configured `path` is wrong, the `astro.config` `base` drifts, or a
    // foreign process is holding the port — axe would happily report 0
    // violations on whatever HTML the server returned.
    if (!response) {
      throw new Error(`No HTTP response for ${sanitizedUrl}`);
    }
    const status = response.status();
    if (status < 200 || status >= 300) {
      throw new Error(
        `Accessibility check aborted for ${sanitizedUrl}: HTTP ${status}. ` +
          `Verify the .axe.json \`path\` matches the Astro \`base\` and the ` +
          `dist/ build exists.`,
      );
    }

    // Not `networkidle`, which under host load sometimes never returned in the VRT although every request had
    // finished (galanov-and-co/freerun#167). A page's script goes on after `load`: it may read data and draw it.
    // `waitForFunction` starts again in the page a navigation lands on.
    try {
      await page.waitForFunction(settledPredicate(readyMark), undefined, {
        polling: 'raf',
        timeout: Math.max(deadline - Date.now(), 1),
      });
    } catch (error) {
      const state = await page
        .evaluate(settledState(readyMark))
        .then((seen) => JSON.stringify(seen))
        .catch(() => 'unreadable');
      // Playwright names its timeout `TimeoutError`; any other failure (the page closed) says what it was.
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      const why = timedOut
        ? `the page did not settle within ${timeout} ms`
        : `the settled wait failed: ${error instanceof Error ? error.message : String(error)}`;
      throw new Error(
        `Accessibility check aborted for ${sanitizedUrl}: ${why} (last seen: ${state}).`,
        {
          cause: error,
        },
      );
    }
    await page.evaluate(SETTLE_FONTS);

    const loadDelay = this.config?.axe?.loadDelay;
    if (loadDelay && loadDelay > 0) {
      await page.waitForTimeout(loadDelay);
    }

    let axeBuilder = new AxeBuilder({ page });

    // BEFORE `withTags`: `AxeBuilder#options` replaces the builder's whole
    // option object, and `withTags` only sets `runOnly` on it. The other
    // order discards the tag set — and with it every rule only a tag
    // selects, `target-size` and `color-contrast-enhanced` among them.
    const rules = this.config?.axe?.rules;
    const checks = this.config?.axe?.checks;
    if (rules || checks) {
      axeBuilder = axeBuilder.options({
        ...(rules ? { rules } : {}),
        // axe reads `options.checks` at run time (`getCheckOption`); its
        // `RunOptions` type does not declare the key, and a spread is not
        // checked for excess properties.
        ...(checks ? { checks } : {}),
      });
    }

    if (this.config?.axe?.tags?.length) {
      axeBuilder = axeBuilder.withTags(this.config.axe.tags);
    }

    if (this.config?.axe?.exclude?.length) {
      for (const selector of this.config.axe.exclude) {
        axeBuilder = axeBuilder.exclude(selector);
      }
      console.debug('Excluded selectors:', this.config.axe.exclude.join(', '));
    }

    const results = await axeBuilder.analyze();

    const violations: AxeRuleResult[] = results.violations.map((violation) => ({
      ...violation,
      description: `[${sanitizedUrl}] ${violation.description}`,
    }));

    console.debug(
      `Completed accessibility check for ${sanitizedUrl}, violations: ${violations.length}`,
    );
    return {
      violations,
      testEngineVersion: results.testEngine.version,
      scanned: { url: sanitizedUrl, httpStatus: status },
    };
  }

  /**
   * @param readyMark a selector each page shows once it can be read, beyond `load`; none by default.
   */
  async runAxeCheck(urls: string[], readyMark?: string): Promise<AxeReport> {
    console.log(`Running accessibility checks on ${urls.length} page(s)...`);

    const browser = await chromium.launch({ headless: true });

    try {
      const concurrency = this.config?.axe?.concurrency ?? DEFAULTS.CONCURRENCY;
      const results: PromiseSettledResult<UrlCheckResult>[] = [];

      for (let i = 0; i < urls.length; i += concurrency) {
        const batch = urls.slice(i, i + concurrency);
        const batchResults = await Promise.allSettled(
          batch.map((url) => this.checkSingleUrl(browser, url, readyMark)),
        );
        results.push(...batchResults);
      }

      const allViolations: AxeRuleResult[] = [];
      const scannedPages: ScannedPage[] = [];
      let completedChecks = 0;
      let failedChecks = 0;
      let testEngineVersion = 'unknown';

      results.forEach((result) => {
        if (result.status === 'fulfilled') {
          allViolations.push(...result.value.violations);
          scannedPages.push(result.value.scanned);
          if (testEngineVersion === 'unknown') {
            testEngineVersion = result.value.testEngineVersion;
          }
          completedChecks++;
        } else {
          console.error('URL check failed:', result.reason);
          failedChecks++;
        }
      });

      // A green report that names no page proves nothing. Say what was scanned
      // on the way past, so it is in the console log as well as the JSON.
      console.log(
        `Scanned ${scannedPages.length} page(s): ` +
          (scannedPages.map((p) => `${p.url} (HTTP ${p.httpStatus})`).join(', ') || 'none'),
      );

      return {
        violations: allViolations,
        scannedPages,
        completedChecks,
        failedChecks,
        url: 'multiple',
        timestamp: new Date().toISOString(),
        title: 'Multiple Page Accessibility Check',
        passes: [],
        incomplete: [],
        inapplicable: [],
        testEngine: { name: 'axe-core', version: testEngineVersion },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'Playwright Chromium' },
      };
    } finally {
      await browser.close();
    }
  }
}
