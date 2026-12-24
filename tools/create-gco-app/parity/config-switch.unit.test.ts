/**
 * The mode switch's config-file half (`templates/components/website/scripts/config-switch.ts`) on a website directory
 * of its own, in both directions: the Worker-name preflight over whichever config files the website has, then step 5.
 * Both mode templates are rendered as the scaffolder renders them and filled in as the switch fills them in.
 *
 * wrangler is a generated-project dependency, so its reader is a stand-in here that reads the TOML as wrangler does
 * for the shapes involved: an env's name is its own `name`, or `<top>-<env>` (wrangler-worker-names.unit.test.ts
 * proves the real one on those shapes in the run tier). The `cloudflare.config.ts` side is the switch's own stand-in
 * loader, the one a static website switching to SSR uses.
 */
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderTemplate, type TemplateContext } from '../src/engine/template.js';
import { standInLoader } from '../templates/components/website/scripts/cloudflare-config-names.js';
import {
  preflightWorkerNames,
  type ReaderLoaders,
  switchConfigFile,
} from '../templates/components/website/scripts/config-switch.js';
import {
  configFilename,
  type Mode,
  SwitchRefusedError,
} from '../templates/components/website/scripts/worker-names.js';
import { renderModeTemplate } from '../templates/components/website/scripts/wrangler-template.js';
import type { WorkerNameReader } from '../templates/components/website/scripts/wrangler-worker-names.js';

const TEMPLATES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../templates/components/website/src/config/templates',
);
const TEMPLATE_SOURCE: Record<Mode, string> = {
  static: 'wrangler.static.template.toml.eta',
  ssr: 'cloudflare.config.ts.eta',
};

const MAIN = { type: 'website', name: 'main', path: 'website/main' } as const;
const CONTEXT: TemplateContext = {
  projectName: 'acme',
  org: 'galanov-and-co',
  orgRepo: 'galanov-and-co/acme',
  domain: 'example.com',
  componentName: MAIN.name,
  componentPath: MAIN.path,
  components: [MAIN],
  databases: [],
  componentDatabases: [],
  hasComponentType: { website: true, worker: false, go: false },
};

/** A mode's config file as the switch writes it, its Worker names from `workerName`. */
async function configText(mode: Mode, workerName: string): Promise<string> {
  const template = await renderTemplate(path.join(TEMPLATES, TEMPLATE_SOURCE[mode]), CONTEXT);
  return renderModeTemplate(template, { workerName, compatibilityDate: '2026-12-01' });
}

interface Toml {
  name?: unknown;
  env?: Record<string, { name?: unknown; vars?: object }>;
  vars?: object;
}

/** wrangler's reading of Worker names and vars, for the shapes here. */
const tomlReader: WorkerNameReader = {
  version: 'toml stand-in',
  envKeys: (file) => Object.keys((parse(readFileSync(file, 'utf8')) as Toml).env ?? {}),
  name: (file, env) => {
    const toml = parse(readFileSync(file, 'utf8')) as Toml;
    if (env === undefined) return toml.name;
    return toml.env?.[env]?.name ?? `${String(toml.name)}-${env}`;
  },
  varKeys: (file) => {
    const toml = parse(readFileSync(file, 'utf8')) as Toml;
    return {
      'top-level': Object.keys(toml.vars ?? {}),
      ...Object.fromEntries(
        Object.entries(toml.env ?? {}).map(([env, table]) => [
          `[env.${env}]`,
          Object.keys(table.vars ?? {}),
        ]),
      ),
    };
  },
};

const LOADERS: ReaderLoaders = {
  wrangler: () => Promise.resolve(tomlReader),
  cloudflare: () => Promise.resolve(standInLoader()),
};

let root: string;
let log: string[];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'config-switch-'));
  log = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void log.push(String(line)));
  vi.spyOn(console, 'warn').mockImplementation((line: unknown) => void log.push(String(line)));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

/** The website's config files, by name. */
async function configFiles(): Promise<string[]> {
  return (await fs.readdir(root))
    .filter((file) => file === 'wrangler.toml' || file.endsWith('.config.ts'))
    .sort();
}

/** Runs the preflight, then step 5, as `switch-frontend-mode.ts` does. */
async function switchTo(mode: Mode, workerName: string, retargetWorkers = false): Promise<string> {
  const text = await configText(mode, workerName);
  await preflightWorkerNames(
    root,
    mode,
    retargetWorkers,
    { text, packageName: workerName },
    LOADERS,
  );
  await switchConfigFile(root, mode, text);
  return text;
}

/** The website as a switch to `mode` with `workerName` left it. */
async function websiteIn(mode: Mode, workerName: string): Promise<void> {
  await fs.writeFile(path.join(root, configFilename(mode)), await configText(mode, workerName));
}

const OTHER: Record<Mode, Mode> = { static: 'ssr', ssr: 'static' };

describe.each(['static', 'ssr'] as const)('a switch from %s', (from) => {
  const to = OTHER[from];

  it(`to ${to} with the same Worker names leaves exactly one config, ${configFilename(to)}`, async () => {
    await websiteIn(from, 'main');
    const text = await switchTo(to, 'main');

    expect(await configFiles()).toEqual([configFilename(to)]);
    expect(await fs.readFile(path.join(root, configFilename(to)), 'utf8')).toBe(text);
    expect(log[0]).toMatch(
      /^\[0\/7\] Worker names unchanged: top-level=acme-main, staging=acme-main-staging/,
    );
    // The next file is read inside the website, and nothing of the preflight's is left there.
    expect(await fs.readdir(path.join(root, '.cloudflare'))).toEqual([]);
  });

  it(`to ${to} refuses a Worker-name change and writes nothing`, async () => {
    await websiteIn(from, 'main');
    const before = await fs.readFile(path.join(root, configFilename(from)), 'utf8');

    const error = await switchTo(to, 'renamed').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SwitchRefusedError);
    const message = (error as Error).message;
    expect(message).toContain(`Mode switch refused: ${configFilename(from)} declares Worker names`);
    expect(message).toContain('top-level: "acme-main" -> "acme-renamed"');
    expect(message).toContain(
      '[env.production]: "acme-main-production" -> "acme-renamed-production"',
    );
    expect(message).toContain(`pnpm mode:${to} --retarget-workers`);
    expect(await configFiles()).toEqual([configFilename(from)]);
    expect(await fs.readFile(path.join(root, configFilename(from)), 'utf8')).toBe(before);
  });

  it(`to ${to} with --retarget-workers prints what it moves and switches`, async () => {
    await websiteIn(from, 'main');
    await switchTo(to, 'renamed', true);

    expect(log[0]).toContain('[0/7] Retargeting Workers (--retarget-workers):');
    expect(log[0]).toContain('[env.staging]: "acme-main-staging" -> "acme-renamed-staging"');
    expect(log[0]).toContain(
      '"acme-main", "acme-main-staging", "acme-main-production" stay deployed',
    );
    expect(await configFiles()).toEqual([configFilename(to)]);
  });
});

describe('a website left with both config files', () => {
  it('compares the next file with each, refusing on either', async () => {
    await websiteIn('static', 'main');
    await websiteIn('ssr', 'older');

    const error = await switchTo('ssr', 'main').catch((caught: unknown) => caught);

    expect(log).toEqual([
      expect.stringMatching(/^\[0\/7\] Worker names unchanged: top-level=acme-main/),
    ]);
    expect((error as Error).message).toContain(
      'Mode switch refused: cloudflare.config.ts declares Worker names',
    );
    expect(await configFiles()).toEqual(['cloudflare.config.ts', 'wrangler.toml']);
  });

  it('keeps one config file once both agree', async () => {
    await websiteIn('static', 'main');
    await websiteIn('ssr', 'main');

    await switchTo('static', 'main');

    expect(await configFiles()).toEqual(['wrangler.toml']);
    expect(existsSync(path.join(root, 'cloudflare.config.ts'))).toBe(false);
  });
});

describe('a fresh website, with no config file', () => {
  it('has nothing to compare, and the switch writes the one file', async () => {
    await switchTo('ssr', 'main');
    expect(log).toEqual([
      '[5/7] Creating cloudflare.config.ts from template, removing wrangler.toml',
    ]);
    expect(await configFiles()).toEqual(['cloudflare.config.ts']);
  });
});
