/**
 * The mode switch's config-file half: the Worker-name preflight over every config file the website has, and step 5,
 * which writes the next mode's file and deletes the other. `switch-frontend-mode.ts` runs both; they live here, with
 * no dependency outside Node and this directory, so a test can run them against a website directory of its own.
 *
 * Each file is read by its kind's reader: a `wrangler.toml` by wrangler's (`./wrangler-worker-names.ts`), proved on
 * its canary first, and a `cloudflare.config.ts` by `@cloudflare/config`'s loader, or its stand-in in a website that
 * installs no `cf` (`./cloudflare-config-names.ts`). The messages are `./worker-names.ts`'s.
 */

import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  CLOUDFLARE_CONFIG,
  ConfigLoaderUnavailableError,
  loadCloudflareConfigLoader,
  readCloudflareConfigNames,
  readCloudflareConfigVarKeys,
  type CloudflareConfigLoader,
} from './cloudflare-config-names.ts';
import {
  compareConfigNames,
  configFilename,
  decidePreflight,
  diffVarKeys,
  formatLostVars,
  formatReaderFault,
  formatReaderUnavailable,
  modeTemplateFilename,
  SwitchRefusedError,
  type ConfigSide,
  type Mode,
} from './worker-names.ts';
import {
  checkReaderCanary,
  loadWorkerNameReader,
  ReaderUnavailableError,
  wranglerSide,
  type WorkerNameReader,
} from './wrangler-worker-names.ts';

/** How each reader is loaded from the website root: the installed tools, unless a caller passes its own. */
export interface ReaderLoaders {
  readonly wrangler: (websiteRoot: string) => Promise<WorkerNameReader>;
  readonly cloudflare: (websiteRoot: string) => Promise<CloudflareConfigLoader>;
}

const INSTALLED_READERS: ReaderLoaders = {
  wrangler: loadWorkerNameReader,
  cloudflare: loadCloudflareConfigLoader,
};

/** The readers a preflight loads, each once and only when a file of its kind is read. */
class Readers {
  #wrangler: Promise<WorkerNameReader> | undefined;
  #cloudflare: Promise<CloudflareConfigLoader> | undefined;
  readonly websiteRoot: string;
  readonly loaders: ReaderLoaders;

  constructor(websiteRoot: string, loaders: ReaderLoaders) {
    this.websiteRoot = websiteRoot;
    this.loaders = loaders;
  }

  /** wrangler's reader, proved on its canary first: a fault refuses the switch. */
  wrangler(tmpDir: string): Promise<WorkerNameReader> {
    this.#wrangler ??= (async () => {
      let reader: WorkerNameReader;
      try {
        reader = await this.loaders.wrangler(this.websiteRoot);
      } catch (error) {
        if (error instanceof ReaderUnavailableError) {
          throw new SwitchRefusedError(formatReaderUnavailable(this.websiteRoot, error.message));
        }
        throw error;
      }
      const fault = await checkReaderCanary(reader, path.join(tmpDir, 'canary'));
      if (fault !== undefined) throw new SwitchRefusedError(formatReaderFault(fault));
      return reader;
    })();
    return this.#wrangler;
  }

  cloudflare(): Promise<CloudflareConfigLoader> {
    this.#cloudflare ??= this.loaders.cloudflare(this.websiteRoot).catch((error: unknown) => {
      if (error instanceof ConfigLoaderUnavailableError) {
        throw new SwitchRefusedError(
          formatReaderUnavailable(this.websiteRoot, error.message, '@cloudflare/config'),
        );
      }
      throw error;
    });
    return this.#cloudflare;
  }
}

/** One config file as a side of the comparison, read by its kind's reader, its rejections naming `label`. */
async function sideOf(
  readers: Readers,
  file: string,
  configPath: string,
  label: string,
  tmpDir: string,
): Promise<ConfigSide> {
  if (file === 'wrangler.toml')
    return wranglerSide(await readers.wrangler(tmpDir), configPath, label);
  const loader = await readers.cloudflare();
  return {
    names: () => readCloudflareConfigNames(loader, configPath, label),
    varKeys: () => readCloudflareConfigVarKeys(loader, configPath, label),
  };
}

/**
 * Preflight: refuse a switch that would change a Worker name an existing config file deploys to, unless
 * `--retarget-workers` is passed. Throws `SwitchRefusedError` (exit 1, nothing written) or prints the notice. Each
 * config file the website has is compared with the next one, so a website left with both is checked against both.
 *
 * The next file is written where it is read: a `cloudflare.config.ts` imports `cf/config`, which resolves only from
 * inside the website, so it goes under `.cloudflare/` (gitignored), and is removed with the rest of the preflight's
 * files.
 */
export async function preflightWorkerNames(
  websiteRoot: string,
  mode: Mode,
  retargetWorkers: boolean,
  next: { text: string; packageName: unknown },
  loaders: ReaderLoaders = INSTALLED_READERS,
): Promise<void> {
  const currentFiles = ['wrangler.toml', CLOUDFLARE_CONFIG].filter((file) =>
    existsSync(path.join(websiteRoot, file)),
  );
  if (currentFiles.length === 0) {
    return;
  }
  const nextFile = configFilename(mode);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gco-mode-switch-'));
  await fs.mkdir(path.join(websiteRoot, '.cloudflare'), { recursive: true });
  const nextDir = await fs.mkdtemp(path.join(websiteRoot, '.cloudflare', 'mode-switch-'));
  try {
    const nextPath = path.join(nextDir, nextFile);
    await fs.writeFile(nextPath, next.text, 'utf8');
    const readers = new Readers(websiteRoot, loaders);
    for (const currentFile of currentFiles) {
      const result = await compareConfigNames({
        next: await sideOf(
          readers,
          nextFile,
          nextPath,
          `src/config/templates/${modeTemplateFilename(mode)} (rendered)`,
          tmpDir,
        ),
        current: await sideOf(
          readers,
          currentFile,
          path.join(websiteRoot, currentFile),
          currentFile,
          tmpDir,
        ),
      });
      const decision = decidePreflight(result, {
        retargetWorkers,
        mode,
        packageName: next.packageName,
        currentFile,
      });
      if ('refusal' in decision) {
        throw new SwitchRefusedError(decision.refusal);
      }
      console.log(decision.notice);
      if (result.kind === 'compared') {
        const lost = diffVarKeys(result.currentVars ?? {}, result.nextVars ?? {});
        for (const warning of formatLostVars(mode, lost)) console.warn(warning);
      }
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
    await fs.rm(nextDir, { recursive: true, force: true });
  }
}

/** Removes a file, silently ignoring ENOENT. */
export async function removeFileSilent(filePath: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}

/** Step 5: Write the config file the preflight rendered, and delete the other mode's. */
export async function switchConfigFile(
  websiteRoot: string,
  mode: Mode,
  text: string,
): Promise<void> {
  const file = configFilename(mode);
  const other = configFilename(mode === 'static' ? 'ssr' : 'static');
  console.log(`[5/7] Creating ${file} from template, removing ${other}`);
  await fs.writeFile(path.join(websiteRoot, file), text, 'utf8');
  await removeFileSilent(path.join(websiteRoot, other));
}
