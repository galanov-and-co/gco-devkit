import * as fs from 'fs/promises';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';

import { FILES, VALIDATION } from './constants.js';

// Zod schemas for validation
const AxeRuleConfigSchema = z.object({
  enabled: z.boolean(),
});

const AxeConfigSchema = z.object({
  timeout: z.number().int().positive().optional(),
  loadDelay: z.number().int().min(0).optional(),
  concurrency: z.number().int().positive().optional(),
  tags: z.array(z.string().regex(VALIDATION.TAG_PATTERN)).optional(),
  rules: z.record(z.string(), AxeRuleConfigSchema).optional(),
  exclude: z.array(z.string()).optional(),
});

const ReportingConfigSchema = z.object({
  outputDir: z.string().optional(),
  filename: z.string().optional(),
});

const UrlConfigSchema = z.object({
  path: z.string(),
  name: z.string(),
  file: z.string().optional(),
});

const AccessibilityConfigSchema = z.object({
  urls: z.array(UrlConfigSchema),
  axe: AxeConfigSchema.optional(),
  reporting: ReportingConfigSchema.optional(),
});

export type AccessibilityConfig = z.infer<typeof AccessibilityConfigSchema>;

export class ConfigManager {
  private config: AccessibilityConfig | null = null;
  private readonly projectRoot: string;

  constructor(scriptPath: string) {
    const __filename = fileURLToPath(scriptPath);
    const __dirname = dirname(__filename);
    this.projectRoot = join(__dirname, '..', '..');
  }

  async loadConfig(): Promise<AccessibilityConfig | null> {
    if (this.config) {
      return this.config;
    }

    try {
      const axeConfigPath = join(this.projectRoot, FILES.AXE_CONFIG);
      console.debug('Attempting to load .axe.json config:', axeConfigPath);

      const configContent = await fs.readFile(axeConfigPath, 'utf8');
      const parsedConfig: unknown = JSON.parse(configContent);

      const result = AccessibilityConfigSchema.safeParse(parsedConfig);
      if (result.success) {
        this.config = result.data;
        console.log('Successfully loaded .axe.json configuration');
      } else {
        console.error('Invalid .axe.json configuration format:', result.error.issues);
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        console.error(
          'No .axe.json configuration file found:',
          join(this.projectRoot, FILES.AXE_CONFIG),
        );
      } else {
        console.error(
          'Could not read accessibility config:',
          error instanceof Error ? error.message : String(error),
        );
      }
    }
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

  getTestUrls(port: number): string[] {
    if (this.config?.urls?.length && this.config.urls.length > 0) {
      const baseUrl = `http://localhost:${port}`;
      return this.config.urls.map((page) => `${baseUrl}${page.path}`);
    }

    console.warn('No URLs configured, falling back to homepage only');
    return [`http://localhost:${port}`];
  }
}
