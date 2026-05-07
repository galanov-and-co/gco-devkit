import { exec } from 'child_process';
import { writeFile, mkdir } from 'fs/promises';
import { dirname, join } from 'path';
import { promisify } from 'util';
import type { LicenseInfo, LicenseWarning, ScanResult, LicenseCheckConfig } from './types.js';
import { DEFAULT_CONFIG } from './config.js';

const execAsync = promisify(exec);

async function saveResultsToFile(
  config: Required<LicenseCheckConfig>,
  result: ScanResult,
): Promise<void> {
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- config values are developer-provided, not user input
  const resultsPath = join(config.cwd, config.outputDir, 'license-scan-results.json');
  await mkdir(dirname(resultsPath), { recursive: true });
  await writeFile(resultsPath, JSON.stringify(result, null, 2));
}

function shouldWarnAboutLicense(license: string, warnLicenses: string[]): boolean {
  if (!license || license === 'Unknown') return true;

  return warnLicenses.some((warnLicense) => {
    // Handle wildcards and variations
    if (warnLicense === 'GPL') {
      // Check for GPL but exclude LGPL (which is less restrictive)
      const upperLicense = license.toUpperCase();
      return upperLicense.includes('GPL') && !upperLicense.includes('LGPL');
    }
    if (warnLicense === 'LGPL') {
      // Explicitly check for LGPL licenses
      return license.toUpperCase().includes('LGPL');
    }
    return license.toUpperCase().includes(warnLicense.toUpperCase());
  });
}

function formatLicenseForDisplay(license: string): string {
  if (!license) return 'Unknown';

  // Clean up common license string formats
  return license
    .replace(/[()]/g, '')
    .split(/\s+OR\s+|\s+AND\s+/)
    .map((l) => l.trim())
    .join(' OR ');
}

function normalizePackageName(packageKey: string): string {
  if (packageKey.startsWith('@')) {
    const separatorIndex = packageKey.lastIndexOf('@');
    return separatorIndex > 0 ? packageKey.slice(0, separatorIndex) : packageKey;
  }
  const [name] = packageKey.split('@');
  return name || packageKey;
}

function parseAllowedPackages(input: string | undefined): string[] {
  if (!input) {
    return [];
  }
  return input
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

export async function runLicenseCheck(config: Partial<LicenseCheckConfig> = {}): Promise<void> {
  const envAllowedPackages = parseAllowedPackages(process.env['LICENSE_CHECK_ALLOW_PACKAGES']);
  const configAllowedPackages = config.allowPackages ?? [];

  // Merge with defaults and ensure cwd is always defined
  const finalConfig: Required<LicenseCheckConfig> = {
    ...DEFAULT_CONFIG,
    ...config,
    allowPackages: Array.from(new Set([...configAllowedPackages, ...envAllowedPackages])),
    cwd: config.cwd || process.cwd(),
  };
  const allowedPackages = new Set(finalConfig.allowPackages);

  console.log('🔍 Scanning dependency licenses...\n');

  try {
    const { stdout } = await execAsync('license-checker-rseidelsohn --json', {
      encoding: 'utf8',
      cwd: finalConfig.cwd,
    });

    const packages = JSON.parse(stdout) as Record<string, LicenseInfo>;
    const warnings: LicenseWarning[] = [];

    for (const [pkg, info] of Object.entries(packages)) {
      const packageName = normalizePackageName(pkg);
      if (allowedPackages.has(packageName)) {
        continue;
      }

      const license = info.licenses || 'Unknown';

      if (shouldWarnAboutLicense(license, finalConfig.warnLicenses)) {
        warnings.push({
          package: pkg,
          license: formatLicenseForDisplay(license),
          repository: info.repository,
        });
      }
    }

    const scanResult: ScanResult = {
      timestamp: new Date().toISOString(),
      totalPackages: Object.keys(packages).length,
      warnings,
      hasWarnings: warnings.length > 0,
    };

    // Save results to file for CI artifact
    await saveResultsToFile(finalConfig, scanResult);

    // Display results
    console.log(`✅ Scanned ${scanResult.totalPackages} packages`);

    if (scanResult.hasWarnings) {
      console.warn('\n⚠️  Commercial-use license warnings:');
      console.warn('━'.repeat(60));

      warnings.forEach((warning) => {
        console.warn(`📦 ${warning.package}`);
        console.warn(`   License: ${warning.license}`);
        if (warning.repository) {
          console.warn(`   Repository: ${warning.repository}`);
        }
        console.warn('');
      });

      console.warn('💡 Please review these licenses for commercial use compatibility');
      console.warn('📄 Full results saved to .compliance-reports/license-scan-results.json');
      console.warn(
        `\n⚠️  Found ${warnings.length} package(s) with potentially restrictive licenses`,
      );
    } else {
      console.log('✅ All licenses appear permissive for commercial use');
    }

    console.log('\n📋 License scan completed successfully');

    // Exit with failure code if undesirable licenses found
    if (scanResult.hasWarnings) {
      process.exit(1);
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    if (error instanceof Error && error.message.includes('command not found')) {
      console.error(
        '❌ license-checker-rseidelsohn is not installed. Run: pnpm install -g license-checker-rseidelsohn',
      );
      process.exit(2);
    }

    if (error instanceof Error && error.message.includes('No package.json')) {
      console.error('❌ No package.json found. Please run from a Node.js project directory.');
      process.exit(2);
    }

    console.warn('⚠️  License check encountered an error:', errorMessage);
    console.warn('💡 This may indicate a temporary issue with license-checker-rseidelsohn');

    // Create minimal result file even on error
    const errorResult: ScanResult = {
      timestamp: new Date().toISOString(),
      totalPackages: 0,
      warnings: [],
      hasWarnings: false,
    };

    await saveResultsToFile(finalConfig, errorResult);

    console.warn('📄 Error logged to .compliance-reports/license-scan-results.json');

    // Exit with error code for technical failures
    process.exit(2);
  }
}

// Export types for consumers
export type { LicenseInfo, LicenseWarning, ScanResult, LicenseCheckConfig } from './types.js';
export { DEFAULT_CONFIG } from './config.js';
