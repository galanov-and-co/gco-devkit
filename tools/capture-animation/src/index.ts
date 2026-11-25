#!/usr/bin/env node
import ffmpegPath from 'ffmpeg-static';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext } from 'playwright-core';

export interface ViewportSize {
  width: number;
  height: number;
}

export interface CaptureAnimationConfig {
  url: string;
  trigger?: string;
  focusSelector?: string;
  focusPadding: number;
  durationMs: number;
  fps: number;
  outputDir: string;
  scale: string;
  viewport: ViewportSize;
  headed: boolean;
  waitBeforeTriggerMs: number;
}

export interface FfmpegCommandConfig {
  inputPath: string;
  outputDir: string;
  fps: number;
  scale: string;
}

export interface FfmpegCommand {
  binaryPath: string;
  args: string[];
  outputPattern: string;
}

interface CliArgs {
  url?: string;
  trigger?: string;
  focusSelector?: string;
  focusPadding?: string;
  duration?: string;
  fps?: string;
  output?: string;
  scale?: string;
  viewport?: string;
  headed: boolean;
  waitBeforeTrigger?: string;
}

const DEFAULT_DURATION_MS = 2000;
const DEFAULT_FPS = 5;
const DEFAULT_OUTPUT_DIR = '.visual-validation/animation';
const DEFAULT_SCALE = '640:-1';
const DEFAULT_VIEWPORT = '1280x720';
const DEFAULT_WAIT_BEFORE_TRIGGER_MS = 0;

const FLAG_SET = new Set([
  '--url',
  '--trigger',
  '--focus-selector',
  '--focus-padding',
  '--duration',
  '--fps',
  '--output',
  '--scale',
  '--viewport',
  '--headed',
  '--wait-before-trigger',
]);

export class UsageError extends Error {}

/** `--help` or `-h` was passed: the CLI prints the usage and exits 0. */
export class HelpRequested extends Error {}

export function usageText(): string {
  return [
    'Usage:',
    '  pnpm capture:animation --url <url> [options]',
    '',
    'Options:',
    '  --url <url>                    Full URL to open (required)',
    '  --trigger <selector>           CSS selector to click before capture',
    '  --focus-selector <selector>    CSS selector of element to capture (tracks per-frame instead of full-page video)',
    '  --focus-padding <px>           Padding around focused element in pixels (default: 0)',
    `  --duration <ms>               Recording duration (default: ${DEFAULT_DURATION_MS})`,
    `  --fps <n>                     Frame extraction FPS (default: ${DEFAULT_FPS})`,
    `  --output <dir>                Output directory (default: ${DEFAULT_OUTPUT_DIR})`,
    `  --scale <filter>              FFmpeg scale filter (default: ${DEFAULT_SCALE})`,
    `  --viewport <WxH>              Viewport size (default: ${DEFAULT_VIEWPORT})`,
    '  --headed                      Launch browser in headed mode',
    `  --wait-before-trigger <ms>    Delay before clicking trigger (default: ${DEFAULT_WAIT_BEFORE_TRIGGER_MS})`,
    '  -h, --help                    Print this help and exit',
    '',
    'Browser:',
    '  Chromium is driven through the playwright-core your project resolves for this',
    '  peer dependency. Declare playwright-core at the version of your @playwright/test',
    '  so one installed browser build serves both.',
  ].join('\n');
}

function parseFlagValue(args: string[], index: number): string {
  const flag = args[index] ?? '--unknown';
  const value = args[index + 1];
  if (!value || value.startsWith('--')) {
    throw new UsageError(`Missing value for ${flag}`);
  }
  return value;
}

function parsePositiveInteger(input: string, flagName: string): number {
  const value = Number.parseInt(input, 10);
  if (!Number.isInteger(value) || value <= 0) {
    throw new UsageError(`${flagName} must be a positive integer`);
  }
  return value;
}

function parseNonNegativeInteger(input: string, flagName: string): number {
  const value = Number.parseInt(input, 10);
  if (!Number.isInteger(value) || value < 0) {
    throw new UsageError(`${flagName} must be a non-negative integer`);
  }
  return value;
}

function parseRawArgs(argv: string[]): CliArgs {
  const parsed: CliArgs = { headed: false };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) {
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      throw new HelpRequested();
    }
    if (!arg.startsWith('--')) {
      throw new UsageError(`Unexpected argument: ${arg}`);
    }
    if (!FLAG_SET.has(arg)) {
      throw new UsageError(`Unknown flag: ${arg}`);
    }

    if (arg === '--headed') {
      parsed.headed = true;
      continue;
    }

    const value = parseFlagValue(argv, i);
    i += 1;

    switch (arg) {
      case '--url':
        parsed.url = value;
        break;
      case '--trigger':
        parsed.trigger = value;
        break;
      case '--focus-selector':
        parsed.focusSelector = value;
        break;
      case '--focus-padding':
        parsed.focusPadding = value;
        break;
      case '--duration':
        parsed.duration = value;
        break;
      case '--fps':
        parsed.fps = value;
        break;
      case '--output':
        parsed.output = value;
        break;
      case '--scale':
        parsed.scale = value;
        break;
      case '--viewport':
        parsed.viewport = value;
        break;
      case '--wait-before-trigger':
        parsed.waitBeforeTrigger = value;
        break;
      default:
        break;
    }
  }

  return parsed;
}

export function parseViewport(input: string): ViewportSize {
  const match = /^(\d+)x(\d+)$/.exec(input);
  if (!match?.[1] || !match[2]) {
    throw new UsageError('--viewport must use WxH format (for example: 1280x720)');
  }

  const width = Number.parseInt(match[1], 10);
  const height = Number.parseInt(match[2], 10);
  if (width <= 0 || height <= 0) {
    throw new UsageError('--viewport values must be positive integers');
  }

  return { width, height };
}

export function parseArgs(argv: string[]): CaptureAnimationConfig {
  const raw = parseRawArgs(argv);

  if (!raw.url) {
    throw new UsageError('--url is required');
  }

  return {
    url: raw.url,
    trigger: raw.trigger,
    focusSelector: raw.focusSelector,
    focusPadding: parseNonNegativeInteger(raw.focusPadding ?? '0', '--focus-padding'),
    durationMs: parsePositiveInteger(raw.duration ?? String(DEFAULT_DURATION_MS), '--duration'),
    fps: parsePositiveInteger(raw.fps ?? String(DEFAULT_FPS), '--fps'),
    outputDir: raw.output ?? DEFAULT_OUTPUT_DIR,
    scale: raw.scale ?? DEFAULT_SCALE,
    viewport: parseViewport(raw.viewport ?? DEFAULT_VIEWPORT),
    headed: raw.headed,
    waitBeforeTriggerMs: parseNonNegativeInteger(
      raw.waitBeforeTrigger ?? String(DEFAULT_WAIT_BEFORE_TRIGGER_MS),
      '--wait-before-trigger',
    ),
  };
}

export function createFfmpegCommand(config: FfmpegCommandConfig): FfmpegCommand {
  if (!ffmpegPath) {
    throw new Error('FFmpeg binary is unavailable from ffmpeg-static');
  }

  const binaryPath: string = ffmpegPath as unknown as string;
  const outputPattern = path.join(config.outputDir, 'frame-%03d.png');
  const args = [
    '-y',
    '-i',
    config.inputPath,
    '-vf',
    `fps=${config.fps},scale=${config.scale}`,
    outputPattern,
  ];

  return {
    binaryPath,
    args,
    outputPattern,
  };
}

function runFfmpeg(config: FfmpegCommandConfig): void {
  const command = createFfmpegCommand(config);

  execFileSync(command.binaryPath, command.args, {
    stdio: 'pipe',
  });
}

function countExtractedFrames(outputDir: string): number {
  const files = fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : [];
  return files.filter((fileName) => /^frame-\d{3}\.png$/.test(fileName)).length;
}

/** The playwright-core this module resolved: its version and its directory. */
export function resolvedPlaywrightCore(): { version: string; dir: string } {
  const manifestPath = createRequire(import.meta.url).resolve('playwright-core/package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { version: string };
  return { version: manifest.version, dir: path.dirname(manifestPath) };
}

/**
 * The error to raise when Playwright reports its browser executable missing, or undefined for any other launch error.
 * Playwright's own hint (`npx playwright install`) installs the browser of whichever `playwright` that command finds,
 * which in a consumer is often not the playwright-core this tool resolved, so the hint names that one's CLI by path.
 */
export function missingBrowserError(
  error: unknown,
  core: { version: string; dir: string },
): Error | undefined {
  const message = error instanceof Error ? error.message : String(error);
  if (!message.includes("Executable doesn't exist")) {
    return undefined;
  }
  const cli = path.join(core.dir, 'cli.js');
  return new Error(
    [
      `capture-animation: playwright-core ${core.version} has no Chromium build installed.`,
      `It is the playwright-core your project resolves for capture-animation (${core.dir}).`,
      'Install its browser:',
      `  node ${cli} install chromium`,
      'Or declare playwright-core in your package.json at the version of your @playwright/test,',
      'so the browser build that version installs serves both.',
    ].join('\n'),
  );
}

async function launchBrowser(config: CaptureAnimationConfig): Promise<Browser> {
  try {
    return await chromium.launch({ headless: !config.headed });
  } catch (error) {
    let core: { version: string; dir: string };
    try {
      core = resolvedPlaywrightCore();
    } catch {
      // Without the resolved playwright-core there is no better hint than Playwright's own.
      throw error;
    }
    throw missingBrowserError(error, core) ?? error;
  }
}

async function recordVideo(config: CaptureAnimationConfig, videoDir: string): Promise<string> {
  const browser = await launchBrowser(config);
  let context: BrowserContext | undefined;

  try {
    context = await browser.newContext({
      viewport: config.viewport,
      recordVideo: {
        dir: videoDir,
        size: config.viewport,
      },
    });

    const page = await context.newPage();
    const video = page.video();

    try {
      await page.goto(config.url, { waitUntil: 'load' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to load '${config.url}': ${message}`);
    }

    if (config.waitBeforeTriggerMs > 0) {
      await page.waitForTimeout(config.waitBeforeTriggerMs);
    }

    if (config.trigger) {
      try {
        await page.click(config.trigger);
      } catch {
        throw new Error(`Trigger element '${config.trigger}' not found on page`);
      }
    }

    await page.waitForTimeout(config.durationMs);
    const recordedPath = await video?.path();
    if (!recordedPath) {
      throw new Error('Video recording path is unavailable');
    }

    return recordedPath;
  } finally {
    if (context) {
      await context.close().catch(() => undefined);
    }
    await browser.close().catch(() => undefined);
  }
}

async function captureElementFrames(
  config: CaptureAnimationConfig,
  outputDir: string,
): Promise<number> {
  const browser = await launchBrowser(config);
  try {
    const context = await browser.newContext({ viewport: config.viewport });
    const page = await context.newPage();

    try {
      await page.goto(config.url, { waitUntil: 'load' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to load '${config.url}': ${message}`);
    }

    if (config.waitBeforeTriggerMs > 0) {
      await page.waitForTimeout(config.waitBeforeTriggerMs);
    }

    if (config.trigger) {
      try {
        await page.click(config.trigger);
      } catch {
        throw new Error(`Trigger element '${config.trigger}' not found on page`);
      }
    }

    // Dynamic tracking: re-resolve boundingBox() every frame so the capture
    // follows the element wherever it moves (scale, translate, layout shift).
    // We use page.screenshot({ clip }) instead of locator.screenshot() to avoid
    // Playwright's stability actionability check, which hangs indefinitely on
    // continuously animated elements. boundingBox() has no such check (~5ms).
    const locator = page.locator(config.focusSelector!);

    // Verify the element exists before entering the capture loop.
    const initialBox = await locator.boundingBox({ timeout: 5000 });
    if (!initialBox) {
      throw new Error(`Focus element '${config.focusSelector}' not found or not visible on page`);
    }

    const pad = config.focusPadding;
    const { width: vw, height: vh } = config.viewport;
    const intervalMs = Math.round(1000 / config.fps);
    let frameIndex = 0;
    const startTime = Date.now();

    while (Date.now() - startTime < config.durationMs) {
      const box = await locator.boundingBox();
      if (!box) {
        // Element disappeared mid-animation (e.g., display:none transition).
        // Skip this frame rather than crashing — the gap is visible in output.
        frameIndex++;
        continue;
      }

      const clip = {
        x: Math.max(0, box.x - pad),
        y: Math.max(0, box.y - pad),
        width: 0,
        height: 0,
      };
      clip.width = Math.min(box.x + box.width + pad, vw) - clip.x;
      clip.height = Math.min(box.y + box.height + pad, vh) - clip.y;

      const frameNumber = String(frameIndex + 1).padStart(3, '0');
      const framePath = path.join(outputDir, `frame-${frameNumber}.png`);
      await page.screenshot({ path: framePath, clip });

      frameIndex++;
      const elapsed = Date.now() - startTime;
      const nextFrameTime = frameIndex * intervalMs;
      const delay = nextFrameTime - elapsed;
      if (delay > 0) {
        await page.waitForTimeout(delay);
      }
    }

    return frameIndex;
  } finally {
    await browser.close().catch(() => undefined);
  }
}

export async function captureAnimation(config: CaptureAnimationConfig): Promise<number> {
  const outputDir = path.resolve(config.outputDir);
  fs.mkdirSync(outputDir, { recursive: true });

  if (config.focusSelector) {
    const frameCount = await captureElementFrames(config, outputDir);
    if (frameCount < 1) {
      throw new Error('No frames captured — recording may be too short');
    }
    return frameCount;
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-animation-'));
  const tempVideoDir = path.join(tempRoot, 'video');
  fs.mkdirSync(tempVideoDir, { recursive: true });

  try {
    const videoPath = await recordVideo(config, tempVideoDir);
    runFfmpeg({
      inputPath: videoPath,
      outputDir,
      fps: config.fps,
      scale: config.scale,
    });

    const frameCount = countExtractedFrames(outputDir);
    if (frameCount < 1) {
      throw new Error('No frames extracted — recording may be too short or FFmpeg failed');
    }

    return frameCount;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

/**
 * Whether this module is the process entry point: `node dist/index.js`, or a bin shim to it. A package manager's
 * shim runs the file through a `node_modules` symlink, so `argv[1]` and this module's URL differ until both sides
 * are resolved to their real paths.
 */
export function isDirectExecution(entry: string | undefined = process.argv[1]): boolean {
  if (entry === undefined) {
    return false;
  }
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function runCli(): Promise<void> {
  try {
    const config = parseArgs(process.argv.slice(2));
    const frameCount = await captureAnimation(config);
    console.log(`Captured ${frameCount} frames in ${path.resolve(config.outputDir)}`);
  } catch (error) {
    if (error instanceof HelpRequested) {
      console.log(usageText());
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    if (error instanceof UsageError) {
      console.error('');
      console.error(usageText());
    }
    process.exitCode = 1;
  }
}

if (isDirectExecution()) {
  await runCli();
}
