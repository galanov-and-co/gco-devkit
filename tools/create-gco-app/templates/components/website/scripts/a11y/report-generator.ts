import * as fs from 'fs/promises';
import { join } from 'path';

import type { AxeReport } from './accessibility-tester.js';
import type { AccessibilityConfig } from './config-manager.js';
import { FILES } from './constants.js';

export interface AccessibilityReportSummary {
  timestamp: string;
  violationCount: number;
  violations: AxeReport['violations'];
  /**
   * The pages axe actually loaded, with their HTTP statuses.
   *
   * `violationCount: 0` reads identically whether the scan covered the home
   * page or covered nothing, so the report names its own subject. Read this
   * before believing a green a11y run — especially after a change to the Astro
   * `base`, which is what `.axe.json`'s `path` has to follow.
   */
  scannedPages: AxeReport['scannedPages'];
  summary: {
    totalPages: number;
    totalViolations: number;
    passed: boolean;
  };
}

export class ReportGenerator {
  private config: AccessibilityConfig | null;
  private readonly reportDir: string;

  constructor(config: AccessibilityConfig | null, reportDir: string) {
    this.config = config;
    this.reportDir = reportDir;
  }

  async generateReport(report: AxeReport, totalPages: number): Promise<string> {
    const baseFilename = this.config?.reporting?.filename || FILES.DEFAULT_REPORT_FILENAME;
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `${baseFilename}-${timestamp}`;
    const reportPath = join(this.reportDir, `${filename}.json`);

    const violationCount = report.violations?.length || 0;

    const finalReport: AccessibilityReportSummary = {
      timestamp: new Date().toISOString(),
      violationCount,
      violations: report.violations || [],
      scannedPages: report.scannedPages || [],
      summary: {
        totalPages,
        totalViolations: violationCount,
        passed: violationCount === 0,
      },
    };

    try {
      await fs.writeFile(reportPath, JSON.stringify(finalReport, null, 2), 'utf8');
      console.log('Report saved successfully:', reportPath);
      return reportPath;
    } catch (error) {
      const message = `Failed to save report: ${error instanceof Error ? error.message : String(error)}`;
      console.error(message);
      throw new Error(message);
    }
  }

  displayResults(report: AxeReport): void {
    const violationCount = report.violations?.length || 0;
    const completedChecks = report.completedChecks || 0;
    const failedChecks = report.failedChecks || 0;

    if (failedChecks > 0) {
      console.error(`❌ ${failedChecks} check(s) failed to complete`);
      console.log(
        `\n❌ ${failedChecks} accessibility check(s) failed - see error messages above for details`,
      );
    }

    if (completedChecks === 0) {
      console.error('Accessibility checks could not be completed');
      console.log(
        '\n❌ Accessibility checks could not be completed - no pages were successfully tested',
      );
    } else if (violationCount === 0) {
      // Name the pages on the clean path too. A pass that does not say what it
      // covered is the one result nobody rereads.
      const scanned = (report.scannedPages ?? [])
        .map((page) => `${page.url} (HTTP ${page.httpStatus})`)
        .join(', ');
      console.log(`No accessibility violations found in ${completedChecks} completed check(s)`);
      console.log(
        `\n✅ No accessibility violations found! (${completedChecks} pages tested)` +
          (scanned ? `\n   Scanned: ${scanned}` : ''),
      );
    } else {
      console.warn(
        `Found ${violationCount} accessibility violation(s) in ${completedChecks} completed check(s)`,
      );
      console.log(
        `\n⚠️  Found ${violationCount} accessibility violation(s) in ${completedChecks} pages tested:\n`,
      );

      report.violations?.forEach((violation, index) => {
        console.log(`${index + 1}. ${violation.description}`);
        console.log(`   Impact: ${violation.impact}`);
        console.log(`   Rule: ${violation.id}`);
        console.log(`   Affected elements: ${violation.nodes.length}`);
        console.log('');
      });
    }
  }

  getExitCode(report: AxeReport): number {
    const violationCount = report.violations?.length || 0;
    const completedChecks = report.completedChecks || 0;
    const failedChecks = report.failedChecks || 0;

    if (failedChecks > 0) {
      console.log(
        `❌ Accessibility testing failed - ${failedChecks} check(s) could not complete\n`,
      );
      console.error(
        'Accessibility testing failed - failed checks:',
        failedChecks,
        'completed:',
        completedChecks,
      );
      return 1;
    } else if (completedChecks === 0) {
      console.log('❌ Accessibility testing failed - could not complete any checks\n');
      console.error('Accessibility testing failed - no checks completed');
      return 1;
    } else if (violationCount > 0) {
      console.log('💡 Please fix accessibility issues before deploying.\n');
      console.error(
        'Accessibility check failed - violations:',
        violationCount,
        'completed:',
        completedChecks,
      );
      return 1;
    } else {
      console.log('🎉 Accessibility check passed!\n');
      console.log('Accessibility check passed - completed:', completedChecks);
      return 0;
    }
  }
}
