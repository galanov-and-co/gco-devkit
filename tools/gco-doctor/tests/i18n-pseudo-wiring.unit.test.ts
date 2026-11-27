/**
 * The pseudo-locale wiring check of the `i18n` rule (decisions.md PD-111 gap 1): on the maxTier shape, a product with
 * a website and no `e2e/i18n-sweep.e2e.test.ts` or no e2e caller to run it, or a component whose CI or deploy calls
 * no gco-devkit reusable with `enable-pseudo-scan: true`, is reported. The fixture's callers are the create-gco-app templates' (Phase 11).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import { readManifest } from '../src/manifest.js';
import { SWEEP_FILE, callersIn, pseudoWiring } from '../src/rules/i18n-pseudo-wiring.js';
import { i18nRule } from '../src/rules/i18n.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const DEVKIT = 'galanov-and-co/gco-devkit/.github/workflows';

/** A thin caller, as the templates render it. */
function caller(reusable: string, inputs: Record<string, string>): string {
  const lines = Object.entries(inputs).map(([key, value]) => `      ${key}: ${value}`);
  return [
    'name: caller',
    'on:',
    '  pull_request:',
    'jobs:',
    '  call:',
    `    uses: ${DEVKIT}/${reusable}@v1`,
    '    with:',
    ...lines,
    '    secrets: inherit',
    '',
  ].join('\n');
}

/** The callers a scaffold with a website `website/web`, a Worker `edge/workers/api` and a mobile app has. */
const WIRED: Record<string, string> = {
  'website-web-ci.yml': caller('gco-website-ci.yml', { 'website-path': 'website/web', 'enable-pseudo-scan': 'true' }),
  'website-web-deploy-production.yml': caller('gco-website-deploy-production.yml', {
    'website-path': 'website/web',
    'enable-pseudo-scan': 'true',
  }),
  'worker-api-ci.yml': caller('gco-workers-ci.yml', {
    'service-path': 'edge/workers/api',
    'service-name': 'api',
    'enable-pseudo-scan': 'true',
  }),
  'worker-deploy.yml': caller('gco-workers-deploy.yml', {
    'service-path': '${{ inputs.service-path }}',
    environment: '${{ inputs.environment }}',
    'enable-pseudo-scan': 'true',
  }),
  'mobile-app-ci.yml': caller('gco-mobile-ci.yml', {
    'service-path': 'mobile/app',
    'service-name': 'app',
    'enable-pseudo-scan': 'true',
  }),
  'e2e-ci.yml': caller('gco-e2e-ci.yml', {}),
};

const COMPONENTS = { 'website/web': 'website', 'edge/workers/api': 'worker', 'mobile/app': 'mobile' };
const NEW_SHAPE = { defaultLocale: 'en', maxTier: 1 };

interface Shape {
  i18n?: unknown;
  components?: Record<string, string>;
  workflows?: Record<string, string>;
  sweep?: boolean;
}

function product({ i18n = NEW_SHAPE, components = COMPONENTS, workflows = WIRED, sweep = true }: Shape = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-doctor-pseudo-wiring-'));
  roots.push(root);
  const spec = {
    name: 'demo',
    org: 'galanov-and-co',
    domain: 'demo.dev',
    i18n,
    // A Worker opts in to i18n with `"i18n": true`, as create-gco-app writes it; `plain-worker` is one without it.
    components: Object.entries(components).map(([p, type]) =>
      type === 'plain-worker'
        ? { name: path.basename(p), type: 'worker', path: p }
        : { name: path.basename(p), type, path: p, ...(type === 'worker' ? { i18n: true } : {}) },
    ),
  };
  fs.writeFileSync(path.join(root, '.gco.spec.json'), JSON.stringify(spec));
  for (const p of Object.keys(components)) {
    fs.mkdirSync(path.join(root, p), { recursive: true });
    fs.writeFileSync(path.join(root, p, 'package.json'), '{}');
  }
  fs.mkdirSync(path.join(root, '.github/workflows'), { recursive: true });
  for (const [name, text] of Object.entries(workflows)) fs.writeFileSync(path.join(root, '.github/workflows', name), text);
  if (sweep) {
    fs.mkdirSync(path.join(root, 'e2e'), { recursive: true });
    fs.writeFileSync(path.join(root, SWEEP_FILE), "test('en-XA', () => {});\n");
  }
  return root;
}

const wiring = async (root: string) => pseudoWiring(root, (await readManifest(root)).spec.components);
const rows = async (root: string) => (await wiring(root)).map((r) => `${r.resource} ${r.file}: ${r.message}`);
const without = (name: string, extra: Record<string, string> = {}): Record<string, string> => {
  const rest = { ...WIRED, ...extra };
  delete rest[name];
  return rest;
};

describe('pseudoWiring', () => {
  it('passes a product wired as the templates wire it (the control every case below departs from)', async () => {
    expect(await wiring(product())).toEqual([]);
  });

  it('reports a missing sweep once, naming every website', async () => {
    const root = product({ sweep: false, components: { ...COMPONENTS, 'website/admin': 'website' } });
    const results = (await wiring(root)).filter((r) => r.file === SWEEP_FILE);
    expect(results).toEqual([
      {
        resource: 'project',
        file: SWEEP_FILE,
        message: `no pseudo-locale sweep: ${SWEEP_FILE} is missing, so no en-XA or ar-XB page of website/web, website/admin is swept`,
        action: `Restore ${SWEEP_FILE} from the create-gco-app template; the e2e workflow runs it`,
      },
    ]);
  });

  it('reports a missing sweep when other e2e tests remain', async () => {
    const root = product({ sweep: false });
    fs.mkdirSync(path.join(root, 'e2e'), { recursive: true });
    fs.writeFileSync(path.join(root, 'e2e/home.e2e.test.ts'), "test('home', () => {});\n");
    expect((await wiring(root)).map((r) => r.file)).toEqual([SWEEP_FILE]);
  });

  it('does not ask a product with no website for the sweep or its e2e caller', async () => {
    const root = product({ sweep: false, components: { 'edge/workers/api': 'worker' }, workflows: without('e2e-ci.yml') });
    expect(await rows(root)).toEqual([]);
  });

  it('reports no e2e caller on e2e, since the sweep then never runs', async () => {
    const none = 'project .github/workflows: no workflow calls gco-e2e-ci.yml on e2e, so e2e/i18n-sweep.e2e.test.ts never runs';
    expect(await rows(product({ workflows: without('e2e-ci.yml') }))).toEqual([none]);
    const at = (dir: string) => ({ ...WIRED, 'e2e-ci.yml': caller('gco-e2e-ci.yml', { 'e2e-path': dir }) });
    expect(await rows(product({ workflows: at('tests') }))).toEqual([none]);
    expect(await rows(product({ workflows: at('${{ inputs.e2e-path }}') }))).toEqual([none]);
    // The template's caller passes e2e-path: e2e and a matrix website-path.
    const template = caller('gco-e2e-ci.yml', { 'e2e-path': 'e2e', 'website-path': '${{ matrix.website-path }}' });
    expect(await rows(product({ workflows: { ...WIRED, 'e2e-ci.yml': template } }))).toEqual([]);
    expect(await rows(product({ workflows: at('./e2e/') }))).toEqual([]);
  });

  it.each([
    ['website-web-ci.yml', 'website/web', 'gco-website-ci.yml', 'CI'],
    ['website-web-deploy-production.yml', 'website/web', 'gco-website-deploy-production.yml', 'production deploy'],
    ['worker-api-ci.yml', 'edge/workers/api', 'gco-workers-ci.yml', 'CI'],
    ['worker-deploy.yml', 'edge/workers/api', 'gco-workers-deploy.yml', 'deploy'],
    ['mobile-app-ci.yml', 'mobile/app', 'gco-mobile-ci.yml', 'CI'],
  ])('reports %s without enable-pseudo-scan, naming the file; deleted, names none', async (file, resource, reusable, what) => {
    const unarmed = WIRED[file]!.replace('      enable-pseudo-scan: true\n', '');
    expect(unarmed).not.toBe(WIRED[file]);
    expect(await rows(product({ workflows: { ...WIRED, [file]: unarmed } }))).toEqual([
      `${resource} .github/workflows/${file}: .github/workflows/${file} calls ${reusable} for ${resource} without enable-pseudo-scan: true, so its ${what} runs no pseudo-locale scan`,
    ]);
    const results = await wiring(product({ workflows: without(file) }));
    expect(results.map((r) => `${r.resource} ${r.file}: ${r.message}`)).toEqual([
      `${resource} .github/workflows: no workflow calls ${reusable} for ${resource} with enable-pseudo-scan: true, so its ${what} runs no pseudo-locale scan`,
    ]);
    expect(results[0]?.action).toContain(`${DEVKIT}/${reusable}@v1`);
  });

  it('passes a component with one armed caller beside an unarmed one', async () => {
    const unarmed = WIRED['mobile-app-ci.yml']!.replace('      enable-pseudo-scan: true\n', '');
    expect(await rows(product({ workflows: { ...WIRED, 'a-mobile-lint.yml': unarmed } }))).toEqual([]);
    expect(await rows(product({ workflows: { ...WIRED, 'z-mobile-lint.yml': unarmed } }))).toEqual([]);
  });

  it('reads every job of a workflow, not only the first', async () => {
    const lintFirst = WIRED['mobile-app-ci.yml']!.replace(
      'jobs:\n',
      'jobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm lint\n',
    );
    expect(lintFirst).not.toBe(WIRED['mobile-app-ci.yml']);
    expect(await rows(product({ workflows: { ...WIRED, 'mobile-app-ci.yml': lintFirst } }))).toEqual([]);
  });

  it('counts no job whose if is the literal false', async () => {
    const gated = (condition: string) =>
      WIRED['mobile-app-ci.yml']!.replace('    uses:', `    if: ${condition}\n    uses:`);
    for (const condition of ['false', '${{ false }}', "'false'"]) {
      expect((await wiring(product({ workflows: { ...WIRED, 'mobile-app-ci.yml': gated(condition) } }))).map((r) => r.file)).toEqual([
        '.github/workflows',
      ]);
    }
    // The control: a condition that can hold still counts, one that compares with false included.
    for (const condition of ["github.event_name == 'push'", '${{ inputs.dry-run == false }}', "false || github.event_name == 'push'", "github.event_name == 'push' || false"]) {
      expect(await rows(product({ workflows: { ...WIRED, 'mobile-app-ci.yml': gated(condition) } }))).toEqual([]);
    }
  });

  it('accepts a path given as an expression for a deploy only', async () => {
    const expr = (file: string) =>
      WIRED[file]!.replace('website-path: website/web', 'website-path: ${{ matrix.website-path }}');
    const deploy = { ...WIRED, 'website-web-deploy-production.yml': expr('website-web-deploy-production.yml') };
    expect(await rows(product({ workflows: deploy }))).toEqual([]);
    expect(await rows(product({ workflows: { ...WIRED, 'website-web-ci.yml': expr('website-web-ci.yml') } }))).toEqual([
      'website/web .github/workflows: no workflow calls gco-website-ci.yml for website/web with enable-pseudo-scan: true, so its CI runs no pseudo-locale scan',
    ]);
    const workerCi = WIRED['worker-api-ci.yml']!.replace('service-path: edge/workers/api', 'service-path: ${{ inputs.service-path }}');
    expect((await wiring(product({ workflows: { ...WIRED, 'worker-api-ci.yml': workerCi } }))).map((r) => r.message)).toEqual([
      'no workflow calls gco-workers-ci.yml for edge/workers/api with enable-pseudo-scan: true, so its CI runs no pseudo-locale scan',
    ]);
  });

  it('reports a workflow that does not parse, and reads the others', async () => {
    const results = await wiring(product({ workflows: { ...WIRED, 'broken.yml': 'jobs: [\n' } }));
    expect(results.map((r) => `${r.resource} ${r.file}`)).toEqual(['project .github/workflows/broken.yml']);
    expect(results[0]?.message).toMatch(/^cannot parse \.github\/workflows\/broken\.yml: \S/);
    expect(results[0]?.message).not.toContain('\n');
    // The others are read: a caller there without the input is still reported beside it.
    const unarmed = WIRED['mobile-app-ci.yml']!.replace('      enable-pseudo-scan: true\n', '');
    const beside = await wiring(product({ workflows: { ...WIRED, 'broken.yml': 'jobs: [\n', 'mobile-app-ci.yml': unarmed } }));
    expect(beside.map((r) => r.file)).toEqual(['.github/workflows/broken.yml', '.github/workflows/mobile-app-ci.yml']);
  });

  it('asks for no missing caller while a workflow does not parse, since it may be the one', async () => {
    const broken = { ...WIRED, 'mobile-app-ci.yml': `${WIRED['mobile-app-ci.yml']!}  stray: [\n`, 'e2e-ci.yml': 'jobs: [\n' };
    expect((await wiring(product({ workflows: broken }))).map((r) => r.file)).toEqual([
      '.github/workflows/e2e-ci.yml',
      '.github/workflows/mobile-app-ci.yml',
    ]);
    // The control: the same callers absent from well-formed workflows are reported.
    const absent = without('mobile-app-ci.yml');
    delete absent['e2e-ci.yml'];
    expect((await wiring(product({ workflows: absent }))).map((r) => r.message)).toEqual([
      'no workflow calls gco-e2e-ci.yml on e2e, so e2e/i18n-sweep.e2e.test.ts never runs',
      'no workflow calls gco-mobile-ci.yml for mobile/app with enable-pseudo-scan: true, so its CI runs no pseudo-locale scan',
    ]);
  });

  it('writes no YAML warning to stderr: an unresolved tag still reads', async () => {
    const tagged = WIRED['mobile-app-ci.yml']!.replace('service-name: app', 'service-name: !custom app');
    expect(tagged).not.toBe(WIRED['mobile-app-ci.yml']);
    const warnings = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      // The control: the parser's default does warn on this text, on the channel the spies watch.
      parse(tagged);
      expect(warnings.mock.calls.length + stderr.mock.calls.length + warn.mock.calls.length).toBeGreaterThan(0);
      warnings.mockClear();
      stderr.mockClear();
      warn.mockClear();
      expect(await rows(product({ workflows: { ...WIRED, 'mobile-app-ci.yml': tagged } }))).toEqual([]);
      expect([...warnings.mock.calls, ...stderr.mock.calls, ...warn.mock.calls]).toEqual([]);
    } finally {
      warnings.mockRestore();
      stderr.mockRestore();
      warn.mockRestore();
    }
  });

  it('skips a directory or a broken link with a workflow name, and reads the others', async () => {
    const root = product();
    fs.mkdirSync(path.join(root, '.github/workflows/old.yml'));
    fs.symlinkSync(path.join(root, 'nowhere.yml'), path.join(root, '.github/workflows/gone.yaml'));
    expect(await rows(root)).toEqual([]);
    fs.rmSync(path.join(root, '.github/workflows/mobile-app-ci.yml'));
    expect((await wiring(root)).map((r) => r.resource)).toEqual(['mobile/app']);
  });

  it('matches a caller by the reusable and its inputs, not its file name or ref', async () => {
    const renamed = without('website-web-ci.yml', {
      'pr.yaml': WIRED['website-web-ci.yml']!.replace('@v1', '@0123456789abcdef0123456789abcdef01234567'),
    });
    expect(await rows(product({ workflows: renamed }))).toEqual([]);
  });

  it('counts no other reusable passing the input, and no caller of another component', async () => {
    const psi = caller('gco-website-psi.yml', { 'website-path': 'website/web', 'enable-pseudo-scan': 'true' });
    expect(await rows(product({ workflows: without('website-web-ci.yml', { 'psi.yml': psi }) }))).toEqual([
      'website/web .github/workflows: no workflow calls gco-website-ci.yml for website/web with enable-pseudo-scan: true, so its CI runs no pseudo-locale scan',
    ]);
    const other = WIRED['website-web-ci.yml']!.replace('website-path: website/web', 'website-path: website/admin');
    expect(await rows(product({ workflows: { ...WIRED, 'website-web-ci.yml': other } }))).toEqual([
      'website/web .github/workflows: no workflow calls gco-website-ci.yml for website/web with enable-pseudo-scan: true, so its CI runs no pseudo-locale scan',
    ]);
  });

  it('reports a website whose callers still call the gco-frontend-* reusables with frontend-path', async () => {
    const old = (text: string) =>
      text.replaceAll('gco-website-', 'gco-frontend-').replace('website-path: website/web', 'frontend-path: website/web');
    const workflows = {
      ...WIRED,
      'website-web-ci.yml': old(WIRED['website-web-ci.yml']!),
      'website-web-deploy-production.yml': old(WIRED['website-web-deploy-production.yml']!),
    };
    expect(await rows(product({ workflows }))).toEqual([
      'website/web .github/workflows: no workflow calls gco-website-ci.yml for website/web with enable-pseudo-scan: true, so its CI runs no pseudo-locale scan',
      'website/web .github/workflows: no workflow calls gco-website-deploy-production.yml for website/web with enable-pseudo-scan: true, so its production deploy runs no pseudo-locale scan',
    ]);
  });

  it("reads an omitted website-path as the reusable's default, website", async () => {
    const omitted = (text: string) => text.replace('      website-path: website/web\n', '');
    const workflows = {
      ...WIRED,
      'website-web-ci.yml': omitted(WIRED['website-web-ci.yml']!),
      'website-web-deploy-production.yml': omitted(WIRED['website-web-deploy-production.yml']!),
    };
    const at = (p: string) => ({ [p]: 'website', 'edge/workers/api': 'worker', 'mobile/app': 'mobile' });
    expect(await rows(product({ workflows, components: at('website') }))).toEqual([]);
    expect((await wiring(product({ workflows, components: at('website/web') }))).map((r) => r.resource)).toEqual([
      'website/web',
      'website/web',
    ]);
  });

  it('reads ./website/web/ as website/web', async () => {
    const dotted = WIRED['website-web-ci.yml']!.replace('website-path: website/web', 'website-path: ./website/web/');
    expect(await rows(product({ workflows: { ...WIRED, 'website-web-ci.yml': dotted } }))).toEqual([]);
  });

  it('counts only true or \'true\': false, an expression, another string and a commented-out line are reported', async () => {
    for (const value of ['false', "${{ github.event_name == 'push' }}", '"yes"']) {
      const text = WIRED['mobile-app-ci.yml']!.replace('enable-pseudo-scan: true', `enable-pseudo-scan: ${value}`);
      expect((await wiring(product({ workflows: { ...WIRED, 'mobile-app-ci.yml': text } }))).map((r) => r.file)).toEqual([
        '.github/workflows/mobile-app-ci.yml',
      ]);
    }
    const commented = WIRED['mobile-app-ci.yml']!.replace('      enable-pseudo-scan: true', '      # enable-pseudo-scan: true');
    expect((await wiring(product({ workflows: { ...WIRED, 'mobile-app-ci.yml': commented } }))).map((r) => r.file)).toEqual([
      '.github/workflows/mobile-app-ci.yml',
    ]);
    const quoted = WIRED['mobile-app-ci.yml']!.replace('enable-pseudo-scan: true', "enable-pseudo-scan: 'true'");
    expect(await rows(product({ workflows: { ...WIRED, 'mobile-app-ci.yml': quoted } }))).toEqual([]);
  });

  it('reads only .yml and .yaml files: a disabled copy does not count', async () => {
    const workflows = without('mobile-app-ci.yml', { 'mobile-app-ci.yml.disabled': WIRED['mobile-app-ci.yml']! });
    expect((await wiring(product({ workflows }))).map((r) => r.resource)).toEqual(['mobile/app']);
  });

  it('asks a Worker without "i18n": true for no pseudo-scan caller; the i18n Worker beside it is reported', async () => {
    const root = product({
      components: { ...COMPONENTS, 'edge/workers/cron': 'plain-worker' },
      workflows: without('worker-api-ci.yml'),
    });
    expect((await wiring(root)).map((r) => r.resource)).toEqual(['edge/workers/api']);
  });

  it('reports every component when the product has no workflows and no sweep', async () => {
    expect((await wiring(product({ workflows: {}, sweep: false }))).map((r) => r.resource)).toEqual([
      'project',
      'project',
      'website/web',
      'website/web',
      'edge/workers/api',
      'edge/workers/api',
      'mobile/app',
    ]);
  });
});

describe('callersIn', () => {
  it('reads the called reusable and its inputs', () => {
    expect(callersIn('f.yml', WIRED['worker-api-ci.yml']!)).toEqual([
      {
        file: 'f.yml',
        reusable: 'gco-workers-ci.yml',
        with: { 'service-path': 'edge/workers/api', 'service-name': 'api', 'enable-pseudo-scan': true },
      },
    ]);
  });

  it('reads only a whole galanov-and-co/gco-devkit/.github/workflows/<file>@<ref> reference', () => {
    const uses = (ref: string) => `jobs:\n  a:\n    uses: '${ref}'\n`;
    expect(callersIn('f.yml', uses(`https://github.com/${DEVKIT}/gco-website-ci.yml@v1`))).toEqual([]);
    expect(callersIn('f.yml', uses(`${DEVKIT}/gco-website-ci.yml@v1 extra`))).toEqual([]);
    expect(callersIn('f.yml', uses(`${DEVKIT}/gco-website-ci.yml@`))).toEqual([]);
    expect(callersIn('f.yml', uses('./.github/workflows/gco-website-ci.yml'))).toEqual([]);
    expect(callersIn('f.yml', uses('someone/gco-devkit/.github/workflows/gco-website-ci.yml@v1'))).toEqual([]);
    expect(callersIn('f.yml', uses('galanov-and-co/gco-devkit-fork/.github/workflows/gco-website-ci.yml@v1'))).toEqual([]);
    expect(callersIn('f.yml', uses(`x${DEVKIT}/gco-website-ci.yml@v1`))).toEqual([]);
    expect(callersIn('f.yml', uses(`${DEVKIT}/gco-website-ci.yml@v1`)).map((c) => c.reusable)).toEqual([
      'gco-website-ci.yml',
    ]);
  });

  it('throws on a workflow that does not parse; reads nothing from one with no jobs or that runs steps', () => {
    expect(() => callersIn('f.yml', 'jobs: [\n')).toThrow();
    expect(callersIn('f.yml', 'name: x\n')).toEqual([]);
    expect(callersIn('f.yml', '')).toEqual([]);
    expect(callersIn('f.yml', 'jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps: []\n  b: null\n')).toEqual([]);
  });
});

describe('i18n rule and the pseudo wiring', () => {
  it('checks it on the maxTier shape', async () => {
    const root = product({ sweep: false });
    const results = await i18nRule.run(root, await readManifest(root));
    expect(results.map((r) => r.file)).toContain(SWEEP_FILE);
  });

  // A block without maxTier, no sweep and no pseudo-scan caller: the rule reports the block alone.
  it.each([
    ['a website and a Worker', { defaultLocale: 'en', locales: ['en', 'en-XA'] }, { website: 'website', 'cloudflare/workers/iam': 'worker' }],
    [
      'a mobile app, a Worker and a website',
      { defaultLocale: 'en', locales: ['en'] },
      { 'mobile/nightale': 'mobile', 'edge/workers/api': 'worker', 'website/nightale': 'website' },
    ],
  ])('does not check it on a block without maxTier (%s)', async (_name, i18n, components) => {
    const root = product({ i18n, components, workflows: {}, sweep: false });
    const results = await i18nRule.run(root, await readManifest(root));
    expect(results.map((r) => r.file)).toEqual(['.gco.spec.json']);
    // The control: the same product on the maxTier shape is reported.
    expect((await wiring(root)).length).toBeGreaterThan(0);
  });
});
