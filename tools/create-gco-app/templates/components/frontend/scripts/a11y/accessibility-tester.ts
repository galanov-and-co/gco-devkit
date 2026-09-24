import AxeBuilder from '@axe-core/playwright';
import { chromium, type Browser } from '@playwright/test';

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
   * many frontends the project has — when the two disagree the run aborts, but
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

  private async checkSingleUrl(browser: Browser, url: string): Promise<UrlCheckResult> {
    const sanitizedUrl = sanitizeUrl(url);
    console.log(`Checking: ${sanitizedUrl}`);

    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      const response = await page.goto(sanitizedUrl, {
        waitUntil: 'networkidle',
        timeout: this.config?.axe?.timeout ?? TIMEOUTS.AXE_ANALYSIS,
      });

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
    } finally {
      await context.close();
    }
  }

  async runAxeCheck(urls: string[]): Promise<AxeReport> {
    console.log(`Running accessibility checks on ${urls.length} page(s)...`);

    const browser = await chromium.launch({ headless: true });

    try {
      const concurrency = this.config?.axe?.concurrency ?? DEFAULTS.CONCURRENCY;
      const results: PromiseSettledResult<UrlCheckResult>[] = [];

      for (let i = 0; i < urls.length; i += concurrency) {
        const batch = urls.slice(i, i + concurrency);
        const batchResults = await Promise.allSettled(
          batch.map((url) => this.checkSingleUrl(browser, url)),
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
