import * as fs from 'fs/promises';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';

import { FILES, VALIDATION } from './constants.js';

// Zod schemas for validation. Every object is strict: zod's default strips an
// unknown key, which turns a misspelt one (`check` for `checks`, `rule` for
// `rules`, `Axe` for `axe`) into a silent no-op — the setting the project
// believes it made never reaches axe. A refusal is loud; a strip is not.
const AxeRuleConfigSchema = z.strictObject({
  enabled: z.boolean(),
});

/**
 * One axe check override, handed to axe as `options.checks[<id>]`.
 *
 * Strict, because the loose shape turns a typo into a silent no-op: `option`
 * would be stripped to `{}`, which axe reads as "no override", and a floor the
 * project believes it set would stay at axe's default. axe itself validates
 * neither the check id nor the keys inside `options`.
 */
const AxeCheckConfigSchema = z.strictObject({
  enabled: z.boolean().optional(),
  options: z.record(z.string(), z.unknown()).optional(),
});

const AxeConfigSchema = z.strictObject({
  timeout: z.number().int().positive().optional(),
  loadDelay: z.number().int().min(0).optional(),
  concurrency: z.number().int().positive().optional(),
  tags: z.array(z.string().regex(VALIDATION.TAG_PATTERN)).optional(),
  rules: z.record(z.string(), AxeRuleConfigSchema).optional(),
  checks: z.record(z.string(), AxeCheckConfigSchema).optional(),
  exclude: z.array(z.string()).optional(),
});

const ReportingConfigSchema = z.strictObject({
  outputDir: z.string().optional(),
  filename: z.string().optional(),
});

const UrlConfigSchema = z.strictObject({
  path: z.string(),
  name: z.string(),
  file: z.string().optional(),
});

const AccessibilityConfigSchema = z.strictObject({
  urls: z.array(UrlConfigSchema),
  axe: AxeConfigSchema.optional(),
  reporting: ReportingConfigSchema.optional(),
});

export type AccessibilityConfig = z.infer<typeof AccessibilityConfigSchema>;

/**
 * `.axe.json` is missing, is not JSON, or does not match the schema.
 *
 * Fatal by design. Every scaffolded frontend ships `.axe.json`, so a run
 * without a valid one is a broken project, not a default: falling back to `/`
 * with no tags and no checks would scan a page nobody asked about with a rule
 * set nobody chose, and blame the path when it 404s.
 */
export class ConfigLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigLoadError';
  }
}

export class ConfigManager {
  private config: AccessibilityConfig | null = null;
  private readonly projectRoot: string;

  constructor(scriptPath: string) {
    const __filename = fileURLToPath(scriptPath);
    const __dirname = dirname(__filename);
    this.projectRoot = join(__dirname, '..', '..');
  }

  /** @throws {ConfigLoadError} when `.axe.json` is missing, is not JSON, or fails the schema. */
  async loadConfig(): Promise<AccessibilityConfig> {
    if (this.config) {
      return this.config;
    }

    const axeConfigPath = join(this.projectRoot, FILES.AXE_CONFIG);
    console.debug('Attempting to load .axe.json config:', axeConfigPath);

    let configContent: string;
    try {
      configContent = await fs.readFile(axeConfigPath, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        throw new ConfigLoadError(
          `No .axe.json found at ${axeConfigPath} — every scaffolded frontend ships one`,
        );
      }
      throw new ConfigLoadError(
        `Could not read ${axeConfigPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let parsedConfig: unknown;
    try {
      parsedConfig = JSON.parse(configContent);
    } catch (error) {
      throw new ConfigLoadError(
        `Could not parse ${axeConfigPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const result = AccessibilityConfigSchema.safeParse(parsedConfig);
    if (!result.success) {
      throw new ConfigLoadError(`Invalid ${axeConfigPath}:\n${z.prettifyError(result.error)}`);
    }

    this.config = result.data;
    console.log('Successfully loaded .axe.json configuration');
    return this.config;
  }

  async createReportDirectory(): Promise<string> {
    const outputDir = this.config?.reporting?.outputDir || FILES.DEFAULT_REPORT_DIR;

    try {
      await fs.access(outputDir);
      console.debug('Report directory already exists:', outputDir);
    } catch {
      await fs.mkdir(outputDir, { recursive: true });
      console.log('Created report directory:', outputDir);
    }

    return outputDir;
  }

  /**
   * The pages to check, on the server's own origin.
   *
   * @param origin - where the preview server answers, from `ServerInfo.url`:
   *   `http://127.0.0.1:<port>` for a server this check started, or the URL
   *   recorded by one it adopted.
   */
  getTestUrls(origin: string): string[] {
    const baseUrl = new URL(origin).origin;
    if (this.config?.urls?.length && this.config.urls.length > 0) {
      return this.config.urls.map((page) => `${baseUrl}${page.path}`);
    }

    console.warn('No URLs configured, falling back to homepage only');
    return [baseUrl];
  }
}
