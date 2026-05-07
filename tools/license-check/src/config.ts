import type { LicenseCheckConfig } from './types.js';

export const DEFAULT_CONFIG: Omit<LicenseCheckConfig, 'cwd'> = {
  warnLicenses: ['GPL', 'AGPL', 'LGPL', 'Commercial', 'Proprietary', 'CC BY-NC'],
  allowPackages: [],
  outputDir: '.compliance-reports',
};
