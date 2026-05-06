import fs from 'node:fs/promises';
import path from 'node:path';
import { stdin as input, stdout as output } from 'node:process';
import readline from 'node:readline/promises';

import {
  loadJsonFile,
  saveJsonFile,
  promptValue,
  confirmProceed,
  isValidGithubName,
  isValidSemver,
  findReleasePleaseComponentConflicts,
  updateReleasePleaseComponent,
} from '../../../utils/setup/setup-utils.js';
import { resolveSetupStatePath } from '../../../utils/setup/state-path.js';

interface CliArgs {
  name?: string;
  projectName?: string;
  githubOrg?: string;
  githubRepo?: string;
  version?: string;
  prodUrl?: string;
  stagingUrl?: string;
  psiUrls?: string[];
  lhciToken?: string;
  psiToken?: string;
  yes?: boolean;
  force?: boolean;
  dryRun?: boolean;
  showState?: boolean;
}

interface BootstrapState {
  name?: string;
  projectName?: string;
  version?: string;
  prodUrl?: string;
  stagingUrl?: string;
  sitemapUrl?: string;
  psiUrls?: string[];
  lhciTokenSet?: boolean;
  psiTokenSet?: boolean;
  updatedAt?: string;
  lastInputs?: Inputs;
}

interface PackageJson {
  name: string;
  version: string;
  config?: {
    PROJECT_NAME?: string;
    PROD_SITE_URL?: string;
    STAGING_SITE_URL?: string;
  };
  [key: string]: unknown;
}

const TEMPLATE_DOMAIN = 'https://new-project-template.com';
const FRONTEND_ROOT = path.resolve(process.env['FRONTEND_ROOT'] || process.cwd());
const MONOREPO_ROOT = process.env['SETUP_MONOREPO_ROOT']
  ? path.resolve(process.env['SETUP_MONOREPO_ROOT'])
  : path.resolve(FRONTEND_ROOT, '..');
const PACKAGE_JSON_PATH = path.join(FRONTEND_ROOT, 'package.json');
const ENV_PATH = path.join(FRONTEND_ROOT, '.env');
const ROBOTS_PATH = path.join(FRONTEND_ROOT, 'public', 'robots.txt');
const PSI_CONFIG_PATH = path.join(FRONTEND_ROOT, 'psi.config.json');
const BOOTSTRAP_STATE_PATH = resolveSetupStatePath({
  facetRoot: FRONTEND_ROOT,
  stateFileName: 'frontend-state.json',
  fallbackStatePath: path.join(FRONTEND_ROOT, '.bootstrap', 'state.json'),
  monorepoRootCandidates: [path.resolve(FRONTEND_ROOT, '..')],
});

const LOGO_PATH = path.join(FRONTEND_ROOT, 'public', 'logo.svg');
const LOGO_FALLBACK_PATTERN = /^logo\.(svg|png|jpg|jpeg|webp)$/i;
const FAVICON_PATHS = [
  path.join(FRONTEND_ROOT, 'public', 'favicon.ico'),
  path.join(FRONTEND_ROOT, 'public', 'apple-touch-icon.png'),
  path.join(FRONTEND_ROOT, 'public', 'android-chrome-192x192.png'),
  path.join(FRONTEND_ROOT, 'public', 'android-chrome-512x512.png'),
];

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {};
  for (let i = 0; i < argv.length; i += 1) {
    const current = argv[i]!;
    const next = argv[i + 1];
    const assign = <K extends keyof CliArgs>(key: K, value: CliArgs[K]) => {
      args[key] = value;
    };

    const hasNextValue = Boolean(next && !next.startsWith('-'));
    const maybeValue = hasNextValue ? next : undefined;
    let consumedValue = false;

    const normalized = current.startsWith('--') ? current.slice(2) : current;
    switch (normalized) {
      case 'name':
        assign('name', maybeValue ?? '');
        consumedValue = hasNextValue;
        break;
      case 'project-name':
        assign('projectName', maybeValue ?? '');
        consumedValue = hasNextValue;
        break;
      case 'github-org':
        assign('githubOrg', maybeValue ?? '');
        consumedValue = hasNextValue;
        break;
      case 'github-repo':
        assign('githubRepo', maybeValue ?? '');
        consumedValue = hasNextValue;
        break;
      case 'version':
        assign('version', maybeValue ?? '');
        consumedValue = hasNextValue;
        break;
      case 'prod-url':
        assign('prodUrl', maybeValue ?? '');
        consumedValue = hasNextValue;
        break;
      case 'staging-url':
        assign('stagingUrl', maybeValue ?? '');
        consumedValue = hasNextValue;
        break;
      case 'psi-urls':
        if (maybeValue) {
          assign('psiUrls', parsePsiInput(maybeValue));
        }
        consumedValue = hasNextValue;
        break;
      case 'lhci-token':
        assign('lhciToken', maybeValue ?? '');
        consumedValue = hasNextValue;
        break;
      case 'psi-token':
        assign('psiToken', maybeValue ?? '');
        consumedValue = hasNextValue;
        break;
      case 'yes':
        assign('yes', true);
        break;
      case 'force':
        assign('force', true);
        break;
      case 'dry-run':
        assign('dryRun', true);
        break;
      case 'show-state':
        assign('showState', true);
        break;
      default:
        break;
    }

    if (consumedValue) {
      i += 1;
    }
  }
  return args;
}

function parsePsiInput(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.map((entry) => (typeof entry === 'string' ? entry : '')).filter(Boolean);
    }
  } catch {
    // fallback to comma-separated
  }
  return trimmed
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function ensureUrl(value: string, field: string): string {
  try {
    new URL(value);
    return value;
  } catch {
    throw new Error(
      `Invalid URL for ${field}: ${value}. Include protocol, e.g., https://example.com`,
    );
  }
}

function validateName(name: string) {
  if (!name.trim()) {
    throw new Error('Package name is required.');
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function findLogoFile(): Promise<boolean> {
  const publicDir = path.join(FRONTEND_ROOT, 'public');
  const entries = await fs.readdir(publicDir).catch<string[]>(() => []);
  if (entries.includes('logo.svg')) {
    return true;
  }
  return entries.some((entry) => LOGO_FALLBACK_PATTERN.test(entry));
}

function buildPsiUrlObjects(urls: string[]): { url: string; label: string }[] {
  return urls.map((url, index) => {
    try {
      const parsed = new URL(url);
      const pathLabel = parsed.pathname === '/' ? '' : parsed.pathname;
      const label = `${parsed.hostname}${pathLabel || ''}`;
      return { url, label: label || `url-${index + 1}` };
    } catch {
      return { url, label: `url-${index + 1}` };
    }
  });
}

async function updateRobots(sitemapUrl: string, dryRun: boolean) {
  const contents = await fs.readFile(ROBOTS_PATH, 'utf8');
  const lines = contents.split('\n');
  const sitemapLineIndex = lines.findIndex((line) => line.toLowerCase().startsWith('sitemap:'));
  const newLine = `Sitemap: ${sitemapUrl}`;
  if (sitemapLineIndex >= 0) {
    lines[sitemapLineIndex] = newLine;
  } else {
    lines.push(newLine);
  }
  const nextValue = `${lines.join('\n').trim()}\n`;
  if (!dryRun) {
    await fs.writeFile(ROBOTS_PATH, nextValue, 'utf8');
  }
}

async function updateEnv(lhciToken: string, psiToken: string, dryRun: boolean) {
  const lines = [
    `LHCI_GITHUB_APP_TOKEN=${lhciToken}`,
    `GOOGLE_PSI_API_KEY=${psiToken}`,
    '',
    '# Optional Branding (omit if not needed)',
    '# AUTHOR_NAME=Your Name',
    '# TWITTER_SITE=@yoursite',
    '# TWITTER_CREATOR=@yourcreator',
    '# THEME_COLOR=#ffffff',
  ];
  if (!dryRun) {
    await fs.writeFile(ENV_PATH, `${lines.join('\n')}\n`, 'utf8');
  }
}

async function updatePackageJson(
  pkg: PackageJson,
  updates: {
    name: string;
    projectName: string;
    version: string;
    prodUrl: string;
    stagingUrl?: string;
  },
  dryRun: boolean,
) {
  const next: PackageJson = {
    ...pkg,
    name: updates.name,
    version: updates.version,
    config: {
      ...pkg.config,
      PROJECT_NAME: updates.projectName,
      PROD_SITE_URL: updates.prodUrl,
      STAGING_SITE_URL: updates.stagingUrl ?? pkg.config?.STAGING_SITE_URL,
    },
  };
  if (!dryRun) {
    await saveJsonFile(PACKAGE_JSON_PATH, next);
  }
}

async function updatePsiConfig(urls: string[], dryRun: boolean) {
  const current = await loadJsonFile(PSI_CONFIG_PATH, {});
  const next = {
    ...current,
    urls: buildPsiUrlObjects(urls),
  };
  if (!dryRun) {
    await saveJsonFile(PSI_CONFIG_PATH, next);
  }
}

async function updateTemplateFiles(
  updates: {
    projectName: string;
    githubOrg: string;
    githubRepo: string;
    prodUrl: string;
  },
  dryRun: boolean,
) {
  const indexPath = path.join(FRONTEND_ROOT, 'src', 'pages', 'index.astro');
  const astroConfigPath = path.join(FRONTEND_ROOT, 'astro.config.ts');
  const baseLayoutPath = path.join(FRONTEND_ROOT, 'src', 'layouts', 'BaseLayout.astro');

  const indexContent = await fs.readFile(indexPath, 'utf8');
  const nextIndex = indexContent
    .replace(/title:\s*'[^']*',/, `title: '${updates.projectName}',`)
    .replace(/<h1([^>]*)>[^<]*<\/h1>/, `<h1$1>${updates.projectName}</h1>`)
    .replace(
      /href="https:\/\/github\.com\/[^"]+"/,
      `href="https://github.com/${updates.githubOrg}/${updates.githubRepo}"`,
    );

  const astroConfig = await fs.readFile(astroConfigPath, 'utf8');
  const nextAstroConfig = astroConfig.replace(
    /return productionUrl \|\| 'https:\/\/[^']+';/,
    `return productionUrl || '${updates.prodUrl}';`,
  );

  const baseLayout = await fs.readFile(baseLayoutPath, 'utf8');
  const nextBaseLayout = baseLayout.replace(
    /const siteUrl = pkg\.config\.PROD_SITE_URL \|\| 'https:\/\/[^']+';/,
    `const siteUrl = pkg.config.PROD_SITE_URL || '${updates.prodUrl}';`,
  );

  if (!dryRun) {
    await fs.writeFile(indexPath, nextIndex, 'utf8');
    await fs.writeFile(astroConfigPath, nextAstroConfig, 'utf8');
    await fs.writeFile(baseLayoutPath, nextBaseLayout, 'utf8');
  }
}

async function saveBootstrapState(state: BootstrapState, dryRun: boolean) {
  if (dryRun) return;
  const datedState: BootstrapState = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  await saveJsonFile(BOOTSTRAP_STATE_PATH, datedState);
}

function detectWarnings(hasLogo: boolean, hasFavicons: boolean): string[] {
  const warnings: string[] = [];
  if (!hasLogo) {
    warnings.push('Missing logo (expected public/logo.svg or public/logo.{png,jpg,jpeg,webp})');
  }
  if (!hasFavicons) {
    warnings.push(
      'Missing favicon set (e.g., favicon.ico, apple-touch-icon.png, android-chrome-*).',
    );
  }
  return warnings;
}

interface Inputs {
  name: string;
  projectName: string;
  githubOrg: string;
  githubRepo: string;
  version: string;
  prodUrl: string;
  stagingUrl?: string;
  sitemapUrl: string;
  psiUrls: string[];
  lhciToken: string;
  psiToken: string;
}

function buildDefaultSitemapUrl(prodUrl: string): string {
  const base = prodUrl?.trim() || TEMPLATE_DOMAIN;
  const normalizedProdUrl = base.endsWith('/') ? base : `${base}/`;
  try {
    const url = new URL('sitemap-index.xml', normalizedProdUrl);
    return url.toString();
  } catch {
    // Fallback to template domain if an invalid URL was provided
    return `${TEMPLATE_DOMAIN}/sitemap-index.xml`;
  }
}

function validateInputs(inputs: Inputs): Record<keyof Inputs, string> {
  const errors: Partial<Record<keyof Inputs, string>> = {};
  try {
    validateName(inputs.name);
  } catch (error) {
    errors.name = (error as Error).message;
  }

  try {
    ensureUrl(inputs.prodUrl, 'prod-url');
  } catch (error) {
    errors.prodUrl = (error as Error).message;
  }

  if (inputs.stagingUrl) {
    try {
      ensureUrl(inputs.stagingUrl, 'staging-url');
    } catch (error) {
      errors.stagingUrl = (error as Error).message;
    }
  }

  try {
    ensureUrl(inputs.sitemapUrl, 'sitemap-url');
  } catch (error) {
    errors.sitemapUrl = (error as Error).message;
  }

  if (!inputs.githubOrg.trim()) {
    errors.githubOrg = 'GitHub account/org is required.';
  } else if (!isValidGithubName(inputs.githubOrg)) {
    errors.githubOrg = `GitHub account/org must be alphanumeric with hyphens (no spaces). Received: "${inputs.githubOrg}"`;
  }
  if (!inputs.githubRepo.trim()) {
    errors.githubRepo = 'GitHub repository is required.';
  } else if (!isValidGithubName(inputs.githubRepo)) {
    errors.githubRepo = `GitHub repository must be alphanumeric with hyphens (no spaces). Received: "${inputs.githubRepo}"`;
  }

  if (inputs.version && !isValidSemver(inputs.version)) {
    errors.version = `Version must be semver format (e.g., 1.0.0). Received: "${inputs.version}"`;
  }

  if (!inputs.psiUrls.length) {
    errors.psiUrls = 'At least one PSI URL is required.';
  } else {
    const psiErrors = inputs.psiUrls
      .map((url) => {
        try {
          ensureUrl(url, 'psi-url');
          return '';
        } catch (error) {
          return (error as Error).message;
        }
      })
      .filter(Boolean);
    if (psiErrors.length) {
      errors.psiUrls = psiErrors.join('; ');
    }
  }

  return errors as Record<keyof Inputs, string>;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const packageJson = await loadJsonFile<PackageJson>(PACKAGE_JSON_PATH, {
    name: 'frontend-template',
    version: '0.0.0',
  });
  const state = await loadJsonFile<BootstrapState>(BOOTSTRAP_STATE_PATH, {});
  if (args.showState) {
    console.log(
      JSON.stringify(
        {
          ...state,
          lhciTokenSet: state.lhciTokenSet ?? false,
          psiTokenSet: state.psiTokenSet ?? false,
        },
        null,
        2,
      ),
    );
    return;
  }

  const rl = readline.createInterface({ input, output });
  const usePrompts = !args.yes;
  const isFirstRun = !state.lastInputs;

  const defaultVersion =
    packageJson.name === 'frontend-template' && packageJson.version === '1.1.2'
      ? '0.0.1'
      : packageJson.version;
  const envProjectName = process.env['SETUP_PROJECT_NAME'];
  const envGithubOrg = process.env['SETUP_GITHUB_ORG'];
  const envGithubRepo = process.env['SETUP_GITHUB_REPO'];
  const setupProdUrl = process.env['SETUP_PROD_DOMAIN']
    ? `https://${process.env['SETUP_PROD_DOMAIN']}`
    : undefined;
  const setupStagingUrl = process.env['SETUP_STAGING_DOMAIN']
    ? `https://${process.env['SETUP_STAGING_DOMAIN']}`
    : undefined;

  const defaults = {
    name: state.lastInputs?.name || packageJson.name,
    projectName:
      process.env['SETUP_PROJECT_NAME'] ||
      state.lastInputs?.projectName ||
      packageJson.config?.PROJECT_NAME ||
      state.projectName,
    githubOrg:
      process.env['SETUP_GITHUB_ORG'] || state.lastInputs?.githubOrg || args.githubOrg || '',
    githubRepo:
      process.env['SETUP_GITHUB_REPO'] || state.lastInputs?.githubRepo || args.githubRepo || '',
    version: state.lastInputs?.version || defaultVersion || state.version || '0.0.1',
    prodUrl:
      setupProdUrl ||
      state.lastInputs?.prodUrl ||
      packageJson.config?.PROD_SITE_URL ||
      state.prodUrl ||
      TEMPLATE_DOMAIN,
    stagingUrl:
      setupStagingUrl ||
      state.lastInputs?.stagingUrl ||
      packageJson.config?.STAGING_SITE_URL ||
      state.stagingUrl ||
      `${TEMPLATE_DOMAIN}/staging`,
    psiUrls: state.lastInputs?.psiUrls ||
      state.psiUrls ||
      (await loadJsonFile<{ urls?: { url: string }[] }>(PSI_CONFIG_PATH, {})).urls?.map(
        (entry) => entry.url,
      ) || [`${TEMPLATE_DOMAIN}/`],
    lhciToken: state.lastInputs?.lhciToken || '',
    psiToken: state.lastInputs?.psiToken || '',
    sitemapUrl: buildDefaultSitemapUrl(
      state.lastInputs?.prodUrl ||
        packageJson.config?.PROD_SITE_URL ||
        state.prodUrl ||
        TEMPLATE_DOMAIN,
    ),
  };

  const ask = async (message: string, fallback?: string) => {
    if (!usePrompts) return fallback || '';
    return promptValue(rl, message, fallback);
  };

  let inputs: Inputs = {
    name: args.name || (await ask('Package name (e.g., my-app)', defaults.name)),
    projectName:
      envProjectName ||
      args.projectName ||
      (await ask(
        'Project display name (e.g., My Awesome Frontend Project)',
        defaults.projectName || 'Your Project',
      )),
    githubOrg:
      envGithubOrg || args.githubOrg || (await ask('GitHub account/org', defaults.githubOrg)),
    githubRepo:
      envGithubRepo || args.githubRepo || (await ask('GitHub repository', defaults.githubRepo)),
    version: isFirstRun ? '0.0.1' : args.version || (await ask('Version', defaults.version)),
    prodUrl:
      setupProdUrl ||
      args.prodUrl ||
      (await ask(
        'Production URL (e.g., https://your-domain.com)',
        defaults.prodUrl === TEMPLATE_DOMAIN ? '' : defaults.prodUrl,
      )),
    stagingUrl:
      setupStagingUrl ||
      args.stagingUrl ||
      (await ask(
        'Staging URL (optional, e.g., https://staging.your-domain.com)',
        defaults.stagingUrl === `${TEMPLATE_DOMAIN}/staging` ? '' : defaults.stagingUrl,
      )),
    sitemapUrl: buildDefaultSitemapUrl(args.prodUrl || defaults.prodUrl || TEMPLATE_DOMAIN),
    psiUrls: isFirstRun
      ? [] // Auto-derived after prodUrl is known
      : args.psiUrls ||
        parsePsiInput(
          await ask(
            'PSI URLs (JSON array or comma-separated, e.g., https://your-domain.com/)',
            (defaults.psiUrls || []).join(','),
          ),
        ),
    lhciToken: isFirstRun
      ? ''
      : (args.lhciToken ?? (usePrompts ? await ask('LHCI GitHub App Token (optional)', '') : '')),
    psiToken: isFirstRun
      ? ''
      : (args.psiToken ??
        (usePrompts ? await ask('PageSpeed Insights API Key (optional)', '') : '')),
  };

  // Auto-infer sitemap and PSI URLs from production URL
  inputs = {
    ...inputs,
    sitemapUrl: buildDefaultSitemapUrl(inputs.prodUrl),
    ...(isFirstRun && inputs.prodUrl && !inputs.psiUrls.length
      ? { psiUrls: [`${inputs.prodUrl.replace(/\/$/, '')}/`] }
      : {}),
  };

  if (isFirstRun) {
    console.log(
      '\nNote: CI settings (version, PSI URLs, LHCI token, PSI API key) were auto-defaulted.',
    );
    console.log('Re-run setup or edit .env / psi.config.json to customize.\n');
  }

  await saveBootstrapState(
    {
      ...state,
      lastInputs: inputs,
    },
    Boolean(args.dryRun),
  );

  const rePromptFields = async (fields: (keyof Inputs)[]) => {
    for (const field of fields) {
      switch (field) {
        case 'name':
          inputs.name = await ask('Package name', inputs.name);
          break;
        case 'projectName':
          inputs.projectName = await ask('Project display name', inputs.projectName);
          break;
        case 'githubOrg':
          inputs.githubOrg = await ask('GitHub account/org', inputs.githubOrg);
          break;
        case 'githubRepo':
          inputs.githubRepo = await ask('GitHub repository', inputs.githubRepo);
          break;
        case 'version':
          inputs.version = await ask('Version', inputs.version);
          break;
        case 'prodUrl':
          inputs.prodUrl = await ask('Production URL', inputs.prodUrl);
          inputs.sitemapUrl = buildDefaultSitemapUrl(inputs.prodUrl);
          break;
        case 'stagingUrl':
          inputs.stagingUrl = await ask('Staging URL (optional)', inputs.stagingUrl);
          break;
        case 'psiUrls':
          inputs.psiUrls = parsePsiInput(
            await ask(
              'PSI URLs (JSON array or comma-separated)',
              inputs.psiUrls ? inputs.psiUrls.join(',') : '',
            ),
          );
          break;
        case 'lhciToken':
          inputs.lhciToken = await ask('LHCI GitHub App Token (optional)', inputs.lhciToken);
          break;
        case 'psiToken':
          inputs.psiToken = await ask('PageSpeed Insights API Key (optional)', inputs.psiToken);
          break;
        default:
          break;
      }
    }
  };

  const runValidationLoop = async () => {
    while (true) {
      const errors = validateInputs(inputs);
      const conflicts = await findReleasePleaseComponentConflicts({
        monorepoRoot: MONOREPO_ROOT,
        packagePath: 'frontend',
        component: inputs.name,
      });
      if (conflicts.length > 0) {
        errors.name = `Package name "${inputs.name}" conflicts with ${conflicts.join(', ')} in release-please config. Choose a unique package name.`;
      }
      const errorEntries = Object.entries(errors).filter(([, message]) => Boolean(message));
      const errorFields = errorEntries.map(([key]) => key as keyof Inputs);

      if (!errorFields.length) {
        break;
      }

      if (!usePrompts) {
        const detailed = errorEntries.map(([field, message]) => `${field}: ${message}`).join('; ');
        throw new Error(`Validation failed: ${detailed}`);
      }

      console.log('\nPlease correct the following:');
      errorEntries.forEach(([field, message]) => {
        console.log(`- ${field}: ${message}`);
      });
      await rePromptFields(errorFields);
    }
  };

  await runValidationLoop();

  // Persist the latest (potentially corrected) answers after validation loop.
  await saveBootstrapState(
    {
      ...state,
      lastInputs: inputs,
    },
    Boolean(args.dryRun),
  );

  rl.close();

  if (!inputs.name) throw new Error('Package name is required.');
  if (!inputs.prodUrl) throw new Error('Production URL is required.');
  if (!inputs.psiUrls.length) throw new Error('At least one PSI URL is required.');

  if (
    !args.force &&
    packageJson.name === 'frontend-template' &&
    inputs.prodUrl === TEMPLATE_DOMAIN
  ) {
    throw new Error(
      'Detected template defaults. Provide --prod-url (e.g., https://your-domain.com) and a custom --name, or use --force to override.',
    );
  }

  const confirmRl = readline.createInterface({ input, output });
  const shouldProceed = await confirmProceed(
    confirmRl,
    [
      `package.json: name="${inputs.name}", version="${inputs.version}"`,
      `.github/release-please-config.json: frontend component="${inputs.name}"`,
      `Production URL: ${inputs.prodUrl}`,
      ...(inputs.stagingUrl ? [`Staging URL: ${inputs.stagingUrl}`] : []),
      `index.astro: title="${inputs.projectName}", repo=${inputs.githubOrg}/${inputs.githubRepo}`,
    ],
    Boolean(args.yes) || Boolean(args.dryRun),
  );
  confirmRl.close();
  if (!shouldProceed) {
    console.log('Aborted.');
    process.exit(0);
  }

  const hasLogo = (await fileExists(LOGO_PATH)) || (await findLogoFile());
  const hasFavicons =
    (await Promise.all(FAVICON_PATHS.map((filePath) => fileExists(filePath)))).filter(Boolean)
      .length > 0;

  await updatePackageJson(
    packageJson,
    {
      name: inputs.name,
      projectName: inputs.projectName,
      version: inputs.version,
      prodUrl: inputs.prodUrl,
      stagingUrl: inputs.stagingUrl || undefined,
    },
    Boolean(args.dryRun),
  );
  await updateReleasePleaseComponent(MONOREPO_ROOT, 'frontend', inputs.name, Boolean(args.dryRun));
  await updateEnv(inputs.lhciToken, inputs.psiToken, Boolean(args.dryRun));
  await updateRobots(inputs.sitemapUrl, Boolean(args.dryRun));
  await updatePsiConfig(inputs.psiUrls, Boolean(args.dryRun));
  await updateTemplateFiles(
    {
      projectName: inputs.projectName,
      githubOrg: inputs.githubOrg,
      githubRepo: inputs.githubRepo,
      prodUrl: inputs.prodUrl,
    },
    Boolean(args.dryRun),
  );
  await saveBootstrapState(
    {
      name: inputs.name,
      projectName: inputs.projectName,
      version: inputs.version,
      prodUrl: inputs.prodUrl,
      stagingUrl: inputs.stagingUrl,
      sitemapUrl: inputs.sitemapUrl,
      psiUrls: inputs.psiUrls,
      lhciTokenSet: Boolean(inputs.lhciToken),
      psiTokenSet: Boolean(inputs.psiToken),
      lastInputs: inputs,
    },
    Boolean(args.dryRun),
  );

  const warnings = detectWarnings(hasLogo, hasFavicons);
  const summary = [
    args.dryRun ? 'Dry-run completed.' : 'Bootstrap completed.',
    'Updated:',
    `- package.json (name, version, config.PROJECT_NAME, config.PROD_SITE_URL, config.STAGING_SITE_URL)`,
    `- .github/release-please-config.json (frontend component: "${inputs.name}")`,
    `- .env (LHCI_GITHUB_APP_TOKEN, GOOGLE_PSI_API_KEY)`,
    `- public/robots.txt (Sitemap)`,
    `- psi.config.json (urls)`,
    `- src/pages/index.astro (project title + repository link)`,
    `- astro.config.ts + src/layouts/BaseLayout.astro (production URL fallback)`,
    `- ${path.relative(FRONTEND_ROOT, BOOTSTRAP_STATE_PATH)} (last run inputs, tokens flagged as set/empty)`,
  ];
  if (warnings.length) {
    summary.push('Warnings:', ...warnings.map((w) => `- ${w}`));
  }
  console.log(summary.join('\n'));
}

main().catch((error: unknown) => {
  console.error(`Setup failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
