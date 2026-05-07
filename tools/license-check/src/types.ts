export interface LicenseInfo {
  licenses: string;
  repository?: string;
  publisher?: string;
  email?: string;
  url?: string;
  path?: string;
  licenseFile?: string;
}

export interface LicenseWarning {
  package: string;
  license: string;
  repository?: string;
}

export interface ScanResult {
  timestamp: string;
  totalPackages: number;
  warnings: LicenseWarning[];
  hasWarnings: boolean;
}

export interface LicenseCheckConfig {
  warnLicenses: string[];
  outputDir: string;
  allowPackages: string[];
  cwd?: string;
}
