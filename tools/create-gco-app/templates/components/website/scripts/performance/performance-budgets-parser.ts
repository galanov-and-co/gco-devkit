#!/usr/bin/env tsx

/**
 * Budget Configuration Parser
 */

import { readFileSync } from 'fs';
import { resolve } from 'path';

// =============================================================================
// TYPE DEFINITIONS
// =============================================================================

/**
 * Represents a budget limit for a specific asset category
 */
export interface AssetBudget {
  /** Maximum allowed size in bytes */
  maxSize: number;
}

/**
 * Configuration for performance budgets of a single page
 * All size values are in bytes
 */
export interface PageBudgetConfig {
  /** Maximum total page size including HTML and all assets */
  totalSize?: number;
  /** Budget for HTML document size */
  html?: AssetBudget;
  /** Budget for JavaScript assets */
  javascript?: AssetBudget;
  /** Budget for CSS assets */
  css?: AssetBudget;
  /** Budget for image assets */
  images?: AssetBudget;
  /** Budget for font assets */
  fonts?: AssetBudget;
  /** Budget for other asset types */
  other?: AssetBudget;
  /** Optional description of the budget configuration */
  description?: string;
}

/**
 * Collection of page budgets including defaults and page-specific overrides
 */
export interface PageBudgets {
  /** Default budget configuration applied to all pages */
  defaults: PageBudgetConfig;
  /** Page-specific budget overrides keyed by path pattern */
  pages: Record<string, PageBudgetConfig>;
}

/**
 * Lighthouse budget format interfaces
 * Based on the standard Lighthouse budget configuration format
 */
export interface LighthouseBudgetItem {
  /** Path pattern (e.g., "/*", "/about", "/products/*") */
  path: string;
  /** Resource size budgets in KB */
  resourceSizes?: {
    resourceType: string;
    budget: number;
  }[];
  /** Resource count budgets */
  resourceCounts?: {
    resourceType: string;
    budget: number;
  }[];
  /** Performance timing budgets in milliseconds */
  timings?: {
    metric: string;
    budget: number;
  }[];
}

/** Array of Lighthouse budget items */
type LighthouseBudget = LighthouseBudgetItem[];

// =============================================================================
// CONSTANTS
// =============================================================================

/** Default configuration file name */
const DEFAULT_CONFIG_FILENAME = 'performance-budgets.json';

/** Conversion factor from KB to bytes */
const KB_TO_BYTES = 1024;

/** Mapping from Lighthouse resource types to internal budget categories */
const RESOURCE_TYPE_MAPPING: Record<string, keyof PageBudgetConfig> = {
  total: 'totalSize',
  document: 'html',
  script: 'javascript',
  stylesheet: 'css',
  image: 'images',
  font: 'fonts',
  other: 'other',
};

// =============================================================================
// CONFIGURATION LOADER
// =============================================================================

/** Default path to the performance budgets configuration file */
const configPath = resolve('./', DEFAULT_CONFIG_FILENAME);

// Simple in-memory cache to avoid repeated I/O and parsing
let cachedConfigText: string | null = null;
let cachedParsedBudget: LighthouseBudget | null = null;

/**
 * Load budget configuration from JSON file
 * @returns Parsed Lighthouse budget configuration
 * @throws Error if a file cannot be read or parsed
 */
function loadLighthouseBudget(): LighthouseBudget {
  if (cachedParsedBudget) {
    return cachedParsedBudget;
  }

  const configFileText = readConfigFile();
  try {
    cachedParsedBudget = JSON.parse(configFileText) as LighthouseBudget;
    return cachedParsedBudget;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('❌ Invalid JSON in lighthouse budget configuration:', message);
    console.error(`   Configuration file: ${configPath}`);
    throw new Error(`Failed to parse ${DEFAULT_CONFIG_FILENAME}: ${message}`);
  }
}

/**
 * Read the configuration file from disk
 * @returns Raw file contents as string
 * @throws Error with a descriptive message if a file cannot be read
 */
function readConfigFile(): string {
  if (cachedConfigText !== null) {
    return cachedConfigText;
  }

  try {
    cachedConfigText = readFileSync(configPath, 'utf-8');
    return cachedConfigText;
  } catch (error: unknown) {
    const code = (error as { code?: string }).code;
    const message = (error as Error).message;
    if (code === 'ENOENT') {
      console.error(`❌ Lighthouse budget configuration file not found: ${configPath}`);
      console.error(`   Please create the ${DEFAULT_CONFIG_FILENAME} file.`);
    } else {
      console.error('❌ Failed to read lighthouse budget configuration:', message);
      console.error(`   Configuration file: ${configPath}`);
    }
    throw new Error(
      code === 'ENOENT'
        ? `Configuration file not found: ${configPath}`
        : `Failed to read ${configPath}: ${message}`,
    );
  }
}

/**
 * Convert Lighthouse resource type to internal category
 * @param resourceType - Lighthouse resource type string
 * @returns Corresponding internal budget category key
 */
function mapResourceType(resourceType: string): keyof PageBudgetConfig {
  return RESOURCE_TYPE_MAPPING[resourceType] || 'other';
}

/**
 * Validate that a path parameter is a valid URL path
 * @param path - Path to validate
 * @throws Error if a path is invalid
 */
function validatePath(path: string): void {
  if (!path.startsWith('/')) {
    throw new Error(`Invalid path "${path}": paths must start with "/"`);
  }
}

/**
 * Check if a page path matches a Lighthouse budget path pattern
 * @param pagePath - The page path to match (e.g., "/products")
 * @param budgetPath - The budget path pattern (e.g., "/products/*" or "/about")
 * @returns True if the page path matches the budget pattern
 */
function matchesPath(pagePath: string, budgetPath: string): boolean {
  validatePath(pagePath);
  const pathForValidation = budgetPath.endsWith('/*') ? budgetPath.slice(0, -1) : budgetPath;
  validatePath(pathForValidation.replace('/*', '/'));

  // Normalize paths (remove trailing slashes except for root)
  const normalize = (p: string) => (p === '/' ? '/' : p.replace(/\/+$/, ''));
  const normalizedPagePath = normalize(pagePath);
  const normalizedBudgetPath = normalize(budgetPath);

  // Exact match (also handle trailing slashes equivalently)
  if (normalizedBudgetPath === normalizedPagePath) {
    return true;
  }

  // Wildcard match - budget path ends with /*. Like Lighthouse CI's robots.txt-style paths, "/af/*" matches
  // pages below "/af" but not "/af" itself, which takes an exact entry.
  if (normalizedBudgetPath.endsWith('/*')) {
    const basePath = normalizedBudgetPath.slice(0, -2); // Remove /*
    if (basePath === '') return true; // '/*' matches everything
    // Ensure we match segment-wise, not just prefix (so '/pro' doesn't match '/products')
    return normalizedPagePath.startsWith(basePath.endsWith('/') ? basePath : basePath + '/');
  }

  return false;
}

/**
 * Find the best matching budget for a given page path
 * Priority: exact match > the longest matching wildcard > default ("/*")
 * @param pagePath - The page path to find a budget for
 * @param budgets - Array of available budget configurations
 * @returns Best matching budget item or null if no match found
 */
export function findMatchingBudget(
  pagePath: string,
  budgets: LighthouseBudgetItem[],
): LighthouseBudgetItem | null {
  // First, look for exact matches
  for (const budget of budgets) {
    if (budget.path !== '/*' && matchesPath(pagePath, budget.path) && !budget.path.endsWith('/*')) {
      return budget;
    }
  }

  // Second, the most specific wildcard. The default "/*" matches every page, so it is left to the fallback.
  const wildcards = budgets.filter(
    (budget) =>
      budget.path !== '/*' && budget.path.endsWith('/*') && matchesPath(pagePath, budget.path),
  );
  const [wildcard] = wildcards.sort((a, b) => b.path.length - a.path.length);
  if (wildcard !== undefined) return wildcard;

  // Finally, fall back to default
  return budgets.find((budget) => budget.path === '/*') ?? null;
}

/**
 * Merge page-specific budget with default budget
 * Page-specific values override defaults, unspecified values use defaults
 * @param defaults - Default budget configuration
 * @param pageSpecific - Page-specific budget overrides
 * @returns Merged budget configuration
 */
function mergeBudgets(
  defaults: PageBudgetConfig,
  pageSpecific: PageBudgetConfig,
): PageBudgetConfig {
  return {
    totalSize: pageSpecific.totalSize ?? defaults.totalSize,
    html: pageSpecific.html ?? defaults.html,
    javascript: pageSpecific.javascript ?? defaults.javascript,
    css: pageSpecific.css ?? defaults.css,
    images: pageSpecific.images ?? defaults.images,
    fonts: pageSpecific.fonts ?? defaults.fonts,
    other: pageSpecific.other ?? defaults.other,
    description: pageSpecific.description ?? defaults.description,
  };
}

/**
 * Convert Lighthouse budget item to internal PageBudgetConfig
 * @param budgetItem - Lighthouse budget configuration item
 * @returns Internal page budget configuration
 */
function convertLighthouseBudget(budgetItem: LighthouseBudgetItem): PageBudgetConfig {
  const config: PageBudgetConfig = {};

  if (!budgetItem.resourceSizes) {
    return config;
  }

  for (const resource of budgetItem.resourceSizes) {
    const category = mapResourceType(resource.resourceType);
    const sizeInBytes = resource.budget * KB_TO_BYTES; // Convert KB to bytes

    if (category === 'totalSize') {
      config.totalSize = sizeInBytes;
    } else {
      // Handle asset categories (html, javascript, css, images, fonts, other)
      const assetCategory = category as
        'html' | 'javascript' | 'css' | 'images' | 'fonts' | 'other';
      config[assetCategory] = { maxSize: sizeInBytes };
    }
  }

  return config;
}

/**
 * Get all page budgets including defaults and page-specific overrides
 * @returns Object containing default budgets and page-specific overrides, or null if no default budget found
 */
export function getPageBudgets(): PageBudgets | null {
  const lighthouseBudgets = loadLighthouseBudget();

  // Find the default budget (path: "/*")
  const defaultBudgetItem = lighthouseBudgets.find((budget) => budget.path === '/*');

  if (!defaultBudgetItem) {
    return null;
  }

  const defaults = convertLighthouseBudget(defaultBudgetItem);
  const pages: Record<string, PageBudgetConfig> = {};

  // Process all page-specific budgets
  for (const budgetItem of lighthouseBudgets) {
    if (budgetItem.path !== '/*') {
      pages[budgetItem.path] = convertLighthouseBudget(budgetItem);
    }
  }

  return {
    defaults,
    pages,
  };
}

/**
 * Get budget configuration for a specific page path
 * Resolves page-specific budgets with fallback to defaults
 * @param pagePath - The page path to get budget for (must start with "/")
 * @returns Budget configuration for the specified page
 * @throws Error if no default budget is configured or a path is invalid
 */
export function getPageBudget(pagePath: string): PageBudgetConfig {
  validatePath(pagePath);

  const lighthouseBudgets = loadLighthouseBudget();

  // Find the default budget
  const defaultBudgetItem = lighthouseBudgets.find((budget) => budget.path === '/*');
  if (!defaultBudgetItem) {
    throw new Error(`No default budget configuration found in ${configPath}`);
  }

  const defaultBudget = convertLighthouseBudget(defaultBudgetItem);

  // Find the best matching page-specific budget
  const matchingBudgetItem = findMatchingBudget(pagePath, lighthouseBudgets);

  // If no specific match or the match is the default, return default
  if (!matchingBudgetItem || matchingBudgetItem.path === '/*') {
    return defaultBudget;
  }

  // Merge page-specific budget with defaults
  const pageSpecificBudget = convertLighthouseBudget(matchingBudgetItem);
  return mergeBudgets(defaultBudget, pageSpecificBudget);
}
