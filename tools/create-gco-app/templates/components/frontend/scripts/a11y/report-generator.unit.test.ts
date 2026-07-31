import * as fs from 'fs/promises';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import type { AxeReport } from './accessibility-tester.js';
import { ReportGenerator } from './report-generator.js';

vi.mock('fs/promises', () => ({
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  readFile: vi.fn(),
}));

describe('ReportGenerator', () => {
  let reportGenerator: ReportGenerator;
  let consoleLogSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    reportGenerator = new ReportGenerator(null, '.a11y');
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(vi.fn());
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(vi.fn());
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('getExitCode()', () => {
    it('should return 1 when failedChecks > 0', () => {
      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 2,
        failedChecks: 1, // Has failed checks
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      const exitCode = reportGenerator.getExitCode(report);

      expect(exitCode).toBe(1);
      expect(consoleLogSpy).toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('should return 1 when completedChecks === 0', () => {
      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 0, // No completed checks
        failedChecks: 0,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      const exitCode = reportGenerator.getExitCode(report);

      expect(exitCode).toBe(1);
      expect(consoleLogSpy).toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('should return 1 when violations found', () => {
      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [
          {
            id: 'color-contrast',
            description: 'Color contrast issue',
            help: 'Elements must have sufficient color contrast',
            helpUrl: 'https://example.com',
            impact: 'serious',
            tags: ['wcag2aa'],
            nodes: [{ target: ['#main'], html: '<div>test</div>' }],
          },
        ],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 1,
        failedChecks: 0,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      const exitCode = reportGenerator.getExitCode(report);

      expect(exitCode).toBe(1);
      expect(consoleLogSpy).toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('should return 0 when no failures and checks completed', () => {
      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [], // No violations
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 3, // Has completed checks
        failedChecks: 0, // No failed checks
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      const exitCode = reportGenerator.getExitCode(report);

      expect(exitCode).toBe(0);
      expect(consoleLogSpy).toHaveBeenCalled();
    });

    it('should handle missing optional fields gracefully', () => {
      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 1,
        failedChecks: 0,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      const exitCode = reportGenerator.getExitCode(report);

      expect(exitCode).toBe(0);
    });
  });

  describe('displayResults()', () => {
    it('should display message for failed checks', () => {
      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 0,
        failedChecks: 2,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      reportGenerator.displayResults(report);

      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(consoleLogSpy).toHaveBeenCalled();
    });

    it('should display message when no checks completed', () => {
      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 0,
        failedChecks: 0,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      reportGenerator.displayResults(report);

      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(consoleLogSpy).toHaveBeenCalled();
    });

    it('should display success message when no violations', () => {
      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 5,
        failedChecks: 0,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      reportGenerator.displayResults(report);

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('No accessibility violations found in 5 completed check(s)'),
      );
      expect(consoleLogSpy).toHaveBeenCalled();
    });

    it('should display violations with details', () => {
      // noinspection HtmlRequiredAltAttribute,RequiredAttributes
      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [
          {
            id: 'color-contrast',
            description: 'Elements must have sufficient color contrast',
            help: 'Color contrast help',
            helpUrl: 'https://example.com',
            impact: 'serious',
            tags: ['wcag2aa'],
            nodes: [
              { target: ['#el1'], html: '<div>test1</div>' },
              { target: ['#el2'], html: '<div>test2</div>' },
            ],
          },
          {
            id: 'image-alt',
            description: 'Images must have alt text',
            help: 'Alt text help',
            helpUrl: 'https://example.com',
            impact: 'critical',
            tags: ['wcag2a'],
            nodes: [{ target: ['img'], html: '<img>' }],
          },
        ],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 3,
        failedChecks: 0,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      reportGenerator.displayResults(report);

      expect(consoleWarnSpy).toHaveBeenCalled();
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('Elements must have sufficient color contrast'),
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('Images must have alt text'),
      );
    });
  });

  describe('generateReport()', () => {
    it('should generate report with correct structure', async () => {
      const mockWriteFile = vi.mocked(fs.writeFile);
      mockWriteFile.mockResolvedValue(undefined);

      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [
          {
            id: 'test-violation',
            description: 'Test violation',
            help: 'Help text',
            helpUrl: 'https://example.com',
            impact: 'moderate',
            tags: ['wcag2a'],
            nodes: [{ target: ['#test'], html: '<div>test</div>' }],
          },
        ],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 1,
        failedChecks: 0,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      const reportPath = await reportGenerator.generateReport(report, 1);

      expect(reportPath).toMatch(/\.a11y\/accessibility-report-.*\.json$/);
      expect(mockWriteFile).toHaveBeenCalledOnce();

      const [path, content] = mockWriteFile.mock.calls[0]!;
      expect(path).toMatch(/accessibility-report-.*\.json$/);

      const parsedContent = JSON.parse(content as string) as {
        violationCount: number;
        violations: unknown[];
        summary: { totalPages: number; totalViolations: number; passed: boolean };
        timestamp: string;
      };
      expect(parsedContent).toMatchObject({
        violationCount: 1,
        violations: expect.arrayContaining([
          expect.objectContaining({
            id: 'test-violation',
            description: 'Test violation',
          }),
        ]) as unknown[],
        summary: {
          totalPages: 1,
          totalViolations: 1,
          passed: false,
        },
      });
      expect(parsedContent.timestamp).toBeDefined();
    });

    /**
     * A zero-violation report and a report that scanned nothing are the same
     * JSON but for this field. `.axe.json`'s `path` follows the Astro `base`,
     * which is conditional on the project's frontend count — so a green run has
     * to be readable back as "green ON WHICH URL", from the report alone.
     */
    it('names the pages that were actually scanned, with their HTTP statuses', async () => {
      const mockWriteFile = vi.mocked(fs.writeFile);
      mockWriteFile.mockResolvedValue(undefined);

      const report: AxeReport = {
        url: 'multiple',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [{ url: 'http://localhost:4321/main/', httpStatus: 200 }],
        completedChecks: 1,
        failedChecks: 0,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      await reportGenerator.generateReport(report, 1);

      const [, content] = mockWriteFile.mock.calls[0]!;
      const parsed = JSON.parse(content as string) as {
        violationCount: number;
        scannedPages: { url: string; httpStatus: number }[];
      };

      // The pass itself — and then the subject of the pass.
      expect(parsed.violationCount).toBe(0);
      expect(parsed.scannedPages).toEqual([
        { url: 'http://localhost:4321/main/', httpStatus: 200 },
      ]);
    });

    it('should generate passing report when no violations', async () => {
      const mockWriteFile = vi.mocked(fs.writeFile);
      mockWriteFile.mockResolvedValue(undefined);

      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 3,
        failedChecks: 0,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      await reportGenerator.generateReport(report, 3);

      const [, content] = vi.mocked(fs.writeFile).mock.calls[0]!;
      const parsedContent = JSON.parse(content as string) as {
        violationCount: number;
        violations: unknown[];
        summary: { totalPages: number; totalViolations: number; passed: boolean };
      };

      expect(parsedContent).toMatchObject({
        violationCount: 0,
        violations: [],
        summary: {
          totalPages: 3,
          totalViolations: 0,
          passed: true,
        },
      });
    });

    it('should throw error if file write fails', async () => {
      const mockWriteFile = vi.mocked(fs.writeFile);
      mockWriteFile.mockRejectedValue(new Error('Permission denied'));

      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 1,
        failedChecks: 0,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      await expect(reportGenerator.generateReport(report, 1)).rejects.toThrow(
        'Failed to save report: Permission denied',
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('Permission denied'));
    });

    it('should use custom filename from config', async () => {
      const customConfig = {
        axe: {},
        reporting: {
          filename: 'custom-a11y-report',
        },
        urls: [],
      };

      reportGenerator = new ReportGenerator(customConfig, '.a11y');

      const mockWriteFile = vi.mocked(fs.writeFile);
      mockWriteFile.mockResolvedValue(undefined);

      const report: AxeReport = {
        url: 'http://localhost:4321',
        timestamp: new Date().toISOString(),
        title: 'Test',
        violations: [],
        passes: [],
        incomplete: [],
        inapplicable: [],
        scannedPages: [],
        completedChecks: 1,
        failedChecks: 0,
        testEngine: { name: 'axe-core', version: '4.0.0' },
        testRunner: { name: '@axe-core/playwright' },
        testEnvironment: { userAgent: 'test' },
      };

      const reportPath = await reportGenerator.generateReport(report, 1);

      expect(reportPath).toMatch(/custom-a11y-report-.*\.json$/);
    });
  });
});
