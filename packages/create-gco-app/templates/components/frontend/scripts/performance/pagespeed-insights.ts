#!/usr/bin/env tsx

/**
 * PageSpeed Insights runner (config-driven)
 * - Reads configuration from frontend/psi.config.json
 * - Calls PSI v5 API for each URL and strategy
 * - Writes per-URL JSON results and a Markdown + JSON summary into frontend/.psi-reports/
 * - Uses GOOGLE_PSI_API_KEY if supplied via env
 * - Evaluates thresholds (category scores and key metrics) and fails on violations
 * - Prints a GitHub Job Summary table
 */

import { readFileSync, mkdirSync, writeFileSync } from 'fs';
import { resolve, join } from 'path';

const CWD = process.cwd();
const REPORT_DIR = resolve(CWD, '.psi-reports');
const CONFIG_FILE = resolve(CWD, 'psi.config.json');

const API_ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';

const DEFAULT_STRATEGIES: Strategy[] = ['mobile'];
const DEFAULT_CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_DELAY_MS = 1000;
const DEFAULT_TIMEOUT_MS = 30000;
const MIN_TIMEOUT_MS = 1000;
const MAX_RETRIES = 3;
const BASE_RETRY_DELAY = 2000;

type Strategy = 'mobile' | 'desktop';

interface Thresholds {
  // Category scores as percentages 0-100
  performance?: number;
  accessibility?: number;
  seo?: number;
  bestPractices?: number; // maps from Lighthouse id "best-practices"
  // Key metrics
  lcp?: number; // in ms, max allowed
  tbt?: number; // in ms, max allowed
  cls?: number; // unitless, max allowed
  // Categories that should be reported as warnings (won't fail)
  warnOnly?: ('accessibility' | 'seo' | 'bestPractices' | 'performance')[];
}

type UrlEntry = string | { url: string; label?: string };

interface Config {
  urls: UrlEntry[];
  strategies?: Strategy[]; // default: ['mobile']
  categories?: string[]; // PSI categories to request, defaults to all standard ones
  concurrency?: number; // default: 2
  delayMs?: number; // default: 1000
  timeoutMs?: number; // default: 30000
  thresholds?: Thresholds; // global thresholds
  perUrlThresholds?: Record<string, Thresholds>; // per-URL overrides by absolute URL string
}

function nowIso() {
  return new Date().toISOString();
}

function sanitizeUrlForLogging(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.searchParams.has('key')) {
      parsed.searchParams.set('key', '[REDACTED]');
    }
    return parsed.toString();
  } catch {
    return '[INVALID_URL]';
  }
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(error: unknown): boolean {
  if (error instanceof Error) {
    const message = error.message.toLowerCase();
    return (
      message.includes('network') ||
      message.includes('timeout') ||
      message.includes('fetch') ||
      message.includes('aborted') ||
      error.name === 'AbortError'
    );
  }
  return false;
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries: number = MAX_RETRIES): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      if (attempt === maxRetries) break;

      const statusMatch = error instanceof Error ? /: (\d+) /.exec(error.message) : null;
      const shouldRetry =
        isRetryableError(error) ||
        (error instanceof Error &&
          error.message.includes('PSI request failed') &&
          statusMatch &&
          isRetryableHttpStatus(parseInt(statusMatch[1]!)));

      if (!shouldRetry) break;

      const delay = BASE_RETRY_DELAY * Math.pow(2, attempt);
      console.warn(`⚠️  Attempt ${attempt + 1} failed, retrying in ${delay}ms...`);
      await sleep(delay);
    }
  }

  throw lastError;
}

function validateUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function validateConfig(cfg: Config): void {
  if (!Array.isArray(cfg.urls) || cfg.urls.length === 0) {
    throw new Error('psi.config.json must include a non-empty "urls" array');
  }

  for (const [index, entry] of cfg.urls.entries()) {
    const { url } = getUrlAndLabel(entry);
    if (!validateUrl(url)) {
      throw new Error(`Invalid URL at urls[${index}]: ${url}`);
    }
  }

  if (cfg.strategies) {
    for (const strategy of cfg.strategies) {
      if (strategy !== 'mobile' && strategy !== 'desktop') {
        throw new Error(`Invalid strategy: ${String(strategy)}. Must be 'mobile' or 'desktop'`);
      }
    }
  }

  if (cfg.concurrency != null) {
    if (!Number.isInteger(cfg.concurrency) || cfg.concurrency < 1 || cfg.concurrency > 20) {
      throw new Error('concurrency must be an integer between 1 and 20');
    }
  }

  if (cfg.delayMs != null) {
    if (!Number.isInteger(cfg.delayMs) || cfg.delayMs < 0) {
      throw new Error('delayMs must be a non-negative integer');
    }
  }

  if (cfg.timeoutMs != null) {
    if (!Number.isInteger(cfg.timeoutMs) || cfg.timeoutMs < MIN_TIMEOUT_MS) {
      throw new Error(`timeoutMs must be an integer >= ${MIN_TIMEOUT_MS}`);
    }
  }

  const validateThresholds = (thresholds: Thresholds, context: string) => {
    const categories = ['performance', 'accessibility', 'seo', 'bestPractices'] as const;
    for (const cat of categories) {
      const val = thresholds[cat];
      if (val != null && (!Number.isInteger(val) || val < 0 || val > 100)) {
        throw new Error(`${context} ${cat} threshold must be an integer between 0 and 100`);
      }
    }

    if (thresholds.lcp != null && (!Number.isInteger(thresholds.lcp) || thresholds.lcp <= 0)) {
      throw new Error(`${context} lcp threshold must be a positive integer (ms)`);
    }
    if (thresholds.tbt != null && (!Number.isInteger(thresholds.tbt) || thresholds.tbt <= 0)) {
      throw new Error(`${context} tbt threshold must be a positive integer (ms)`);
    }
    if (thresholds.cls != null && thresholds.cls <= 0) {
      throw new Error(`${context} cls threshold must be a positive number`);
    }
  };

  if (cfg.thresholds) {
    validateThresholds(cfg.thresholds, 'Global');
  }

  if (cfg.perUrlThresholds) {
    for (const [url, thresholds] of Object.entries(cfg.perUrlThresholds)) {
      if (!validateUrl(url)) {
        throw new Error(`Invalid URL in perUrlThresholds: ${url}`);
      }
      validateThresholds(thresholds, `Per-URL threshold for ${url}`);
    }
  }
}

function loadConfig(): Config {
  try {
    const raw = readFileSync(CONFIG_FILE, 'utf-8');
    const cfg = JSON.parse(raw) as Config;
    validateConfig(cfg);
    return cfg;
  } catch (e: unknown) {
    throw new Error(`Failed to read ${CONFIG_FILE}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function getUrlAndLabel(entry: UrlEntry): { url: string; label: string } {
  if (typeof entry === 'string') return { url: entry, label: entry };
  const url = entry.url;
  const label = entry.label || entry.url;
  return { url, label };
}

async function runPsi({
  url,
  strategy,
  categories,
  apiKey,
  timeoutMs,
}: {
  url: string;
  strategy: Strategy;
  categories: string[];
  apiKey?: string;
  timeoutMs: number;
}) {
  const params = new URLSearchParams({ url, strategy });
  for (const c of categories) params.append('category', c);
  if (apiKey) params.set('key', apiKey);

  const requestUrl = `${API_ENDPOINT}?${params.toString()}`;
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const resp = await fetch(requestUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PSI-Nightly/1.0)' },
      signal: controller.signal,
    });
    if (!resp.ok) {
      const sanitizedUrl = sanitizeUrlForLogging(requestUrl);
      let errorMessage = `PSI request failed for ${sanitizedUrl}: ${resp.status} ${resp.statusText}`;

      switch (resp.status) {
        case 400:
          errorMessage += ' (Invalid request parameters)';
          break;
        case 403:
          errorMessage += ' (API quota exceeded or invalid key)';
          break;
        case 429:
          errorMessage += ' (Rate limit exceeded)';
          break;
        case 500:
        case 502:
        case 503:
        case 504:
          errorMessage += ' (Server error, will retry)';
          break;
      }

      throw new Error(errorMessage);
    }
    return (await resp.json()) as Record<string, unknown>;
  } finally {
    clearTimeout(id);
  }
}

function extractScoresAndMetrics(result: Record<string, unknown>) {
  const lr = result?.['lighthouseResult'] as Record<string, unknown> | undefined;
  const categories = (lr?.['categories'] as Record<string, unknown>) ?? {};
  const audits = (lr?.['audits'] as Record<string, unknown>) ?? {};
  const scoreVal = (catId: string) => {
    const s = (categories[catId] as Record<string, unknown> | undefined)?.['score'];
    return typeof s === 'number' ? Math.round(s * 100) : null;
    // performance, accessibility, 'best-practices', seo
  };
  const num = (auditId: string) => {
    const v = (audits[auditId] as Record<string, unknown> | undefined)?.['numericValue'];
    return typeof v === 'number' ? v : null;
  };
  return {
    categories: {
      performance: scoreVal('performance'),
      accessibility: scoreVal('accessibility'),
      bestPractices: scoreVal('best-practices'),
      seo: scoreVal('seo'),
    },
    metrics: {
      lcp: num('largest-contentful-paint'),
      tbt: num('total-blocking-time'),
      cls: num('cumulative-layout-shift'),
    },
  };
}

function evaluateThresholds(all: ReturnType<typeof extractScoresAndMetrics>, thr: Thresholds) {
  const violations: string[] = [];
  const warns: string[] = [];
  const warnOnly = new Set(thr.warnOnly || []);

  const checkCategory = (key: keyof Thresholds, value: number | null, idForMessage: string) => {
    const min = thr[key];
    if (min == null || value == null || typeof min !== 'number') return;
    const msg = `${idForMessage} score ${value} < ${min}`;
    if (warnOnly.has(key as 'accessibility' | 'seo' | 'bestPractices' | 'performance'))
      warns.push(msg);
    else if (value < min) violations.push(msg);
  };

  checkCategory('performance', all.categories.performance, 'performance');
  checkCategory('accessibility', all.categories.accessibility, 'accessibility');
  checkCategory('seo', all.categories.seo, 'seo');
  checkCategory('bestPractices', all.categories.bestPractices, 'best-practices');

  if (thr.lcp != null && all.metrics.lcp != null && all.metrics.lcp > thr.lcp) {
    violations.push(`LCP ${Math.round(all.metrics.lcp)}ms > ${thr.lcp}ms`);
  }
  if (thr.tbt != null && all.metrics.tbt != null && all.metrics.tbt > thr.tbt) {
    violations.push(`TBT ${Math.round(all.metrics.tbt)}ms > ${thr.tbt}ms`);
  }
  if (thr.cls != null && all.metrics.cls != null && all.metrics.cls > thr.cls) {
    violations.push(`CLS ${all.metrics.cls} > ${thr.cls}`);
  }

  return { violations, warns };
}

async function processConcurrently<T>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
  delayMs: number,
) {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += limit) {
    batches.push(items.slice(i, i + limit));
  }

  for (const [batchIndex, batch] of batches.entries()) {
    const promises = batch.map((item, indexInBatch) => {
      const globalIndex = batchIndex * limit + indexInBatch;
      return fn(item, globalIndex);
    });

    await Promise.allSettled(promises);

    if (delayMs > 0 && batchIndex < batches.length - 1) {
      await sleep(delayMs);
    }
  }
}

async function main() {
  const apiKey = process.env['GOOGLE_PSI_API_KEY'] || undefined;
  const cfg = loadConfig();
  const strategies: Strategy[] = cfg.strategies?.length ? cfg.strategies : DEFAULT_STRATEGIES;
  const categories = cfg.categories?.length ? cfg.categories : DEFAULT_CATEGORIES;
  const concurrency = Math.max(1, cfg.concurrency ?? DEFAULT_CONCURRENCY);
  const delayMs = Math.max(0, cfg.delayMs ?? DEFAULT_DELAY_MS);
  const timeoutMs = Math.max(MIN_TIMEOUT_MS, cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    mkdirSync(REPORT_DIR, { recursive: true });
  } catch (err: unknown) {
    if ((err as { code?: string }).code !== 'EEXIST') {
      throw new Error(
        `Failed to create report directory ${REPORT_DIR}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);

  const items = [] as { url: string; label: string; strategy: Strategy }[];
  for (const entry of cfg.urls) {
    const { url, label } = getUrlAndLabel(entry);
    for (const s of strategies) items.push({ url, label, strategy: s });
  }

  const results: {
    url: string;
    label: string;
    strategy: Strategy;
    scores: ReturnType<typeof extractScoresAndMetrics> | null;
    filePath: string;
    error?: string;
    violations?: string[];
    warns?: string[];
  }[] = [];

  await processConcurrently(
    items,
    concurrency,
    async (item) => {
      const baseName = `${encodeURIComponent(item.url)}__${item.strategy}__${ts}.json`;
      // Safe: Build-time script creating report files with sanitized baseName
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      const filePath = join(REPORT_DIR, baseName);
      try {
        const json = await withRetry(() =>
          runPsi({ url: item.url, strategy: item.strategy, categories, apiKey, timeoutMs }),
        );
        writeFileSync(filePath, JSON.stringify(json, null, 2));
        const sm = extractScoresAndMetrics(json);

        // thresholds: per-URL override first, then global
        const thr = cfg.perUrlThresholds?.[item.url] ?? cfg.thresholds ?? {};
        const evalRes = evaluateThresholds(sm, thr);

        results.push({
          url: item.url,
          label: item.label,
          strategy: item.strategy,
          scores: sm,
          filePath,
          violations: evalRes.violations,
          warns: evalRes.warns,
        });
        console.log(
          `✅ PSI ${item.strategy} ${item.url} -> perf ${sm.categories.performance ?? 'n/a'}`,
        );
      } catch (err: unknown) {
        const errorInfo = {
          timestamp: nowIso(),
          url: item.url,
          strategy: item.strategy,
          message: err instanceof Error ? err.message : String(err),
        };
        writeFileSync(filePath, JSON.stringify(errorInfo, null, 2));
        results.push({
          url: item.url,
          label: item.label,
          strategy: item.strategy,
          scores: null,
          filePath,
          error: errorInfo.message,
        });
        console.warn(`❌ PSI failed for ${item.strategy} ${item.url}: ${errorInfo.message}`);
      }
    },
    delayMs,
  );

  const summaryJson = {
    generatedAt: nowIso(),
    strategies,
    items: results,
  };
  const summaryJsonPath = join(REPORT_DIR, `summary-${ts}.json`);
  writeFileSync(summaryJsonPath, JSON.stringify(summaryJson, null, 2));

  // Markdown + Job Summary
  const lines: string[] = [];
  lines.push(`# PageSpeed Insights Summary (${summaryJson.generatedAt})`);
  lines.push('');
  lines.push(`Strategies: ${strategies.join(', ')}`);
  lines.push('');
  lines.push('| Page | Strategy | Perf | A11y | BP | SEO | LCP(ms) | TBT(ms) | CLS | Status |');
  lines.push('| ---- | -------- | ---- | ---- | -- | --- | ------- | ------- | --- | ------ |');
  for (const it of results) {
    const s = it.scores;
    const perf = s?.categories.performance ?? '';
    const a11y = s?.categories.accessibility ?? '';
    const bp = s?.categories.bestPractices ?? '';
    const seo = s?.categories.seo ?? '';
    const lcp = s?.metrics.lcp != null ? Math.round(s.metrics.lcp) : '';
    const tbt = s?.metrics.tbt != null ? Math.round(s.metrics.tbt) : '';
    const cls = s?.metrics.cls != null ? s.metrics.cls : '';
    const status = it.error
      ? `❌ ${it.error}`
      : it.violations && it.violations.length > 0
        ? `❌ ${it.violations.join('; ')}`
        : '✅';
    const pageCell = it.label && it.label !== it.url ? `${it.label} (${it.url})` : it.url;
    lines.push(
      `| ${pageCell} | ${it.strategy} | ${perf} | ${a11y} | ${bp} | ${seo} | ${lcp} | ${tbt} | ${cls} | ${status} |`,
    );
  }
  const summaryMdPath = join(REPORT_DIR, `summary-${ts}.md`);
  writeFileSync(summaryMdPath, lines.join('\n'));

  const ghSummaryPath = process.env['GITHUB_STEP_SUMMARY'];
  if (ghSummaryPath) {
    try {
      writeFileSync(ghSummaryPath, lines.join('\n'), { flag: 'a' });
    } catch {}
  }

  const anyFailures = results.some((r) => !r.error && Boolean(r.violations?.length));
  if (anyFailures) {
    console.error('❌ Threshold violations detected in PSI run. See summary for details.');
    process.exit(1);
  }

  console.log(`\n📄 PSI reports saved to ${REPORT_DIR}`);
}

main().catch((err) => {
  console.error('Unexpected error in PSI runner:', err);
  process.exit(1);
});
