import fs from 'node:fs/promises';
import path from 'node:path';

interface PackageJson {
  name: string;
  config?: {
    PROJECT_NAME?: string;
    PROD_SITE_URL?: string;
    STAGING_SITE_URL?: string;
  };
}

const FRONTEND_ROOT = path.resolve(process.env['FRONTEND_ROOT'] || process.cwd());
const PACKAGE_JSON_PATH = path.join(FRONTEND_ROOT, 'package.json');
const ROBOTS_PATH = path.join(FRONTEND_ROOT, 'public', 'robots.txt');
const PSI_CONFIG_PATH = path.join(FRONTEND_ROOT, 'psi.config.json');
const INDEX_PATH = path.join(FRONTEND_ROOT, 'src', 'pages', 'index.astro');
const ASTRO_CONFIG_PATH = path.join(FRONTEND_ROOT, 'astro.config.ts');
const BASE_LAYOUT_PATH = path.join(FRONTEND_ROOT, 'src', 'layouts', 'BaseLayout.astro');
const LOGO_PATH = path.join(FRONTEND_ROOT, 'public', 'logo.svg');
const FAVICON_PATHS = [
  path.join(FRONTEND_ROOT, 'public', 'favicon.ico'),
  path.join(FRONTEND_ROOT, 'public', 'apple-touch-icon.png'),
  path.join(FRONTEND_ROOT, 'public', 'android-chrome-192x192.png'),
  path.join(FRONTEND_ROOT, 'public', 'android-chrome-512x512.png'),
];

const TEMPLATE_DOMAIN = 'new-project-template.com';
const TEMPLATE_NAME = 'frontend-template';

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readPackageJson(): Promise<PackageJson> {
  const raw = await fs.readFile(PACKAGE_JSON_PATH, 'utf8');
  return JSON.parse(raw) as PackageJson;
}

async function readRobots(): Promise<string> {
  return fs.readFile(ROBOTS_PATH, 'utf8');
}

async function readPsiConfig(): Promise<unknown> {
  const raw = await fs.readFile(PSI_CONFIG_PATH, 'utf8');
  return JSON.parse(raw);
}

function containsTemplateDomain(value: string | undefined) {
  return Boolean(value?.includes(TEMPLATE_DOMAIN));
}

async function main() {
  const errors: string[] = [];
  const pkg = await readPackageJson();

  const hasTemplateDomains =
    containsTemplateDomain(pkg.config?.PROD_SITE_URL) ||
    containsTemplateDomain(pkg.config?.STAGING_SITE_URL);

  if (pkg.name === TEMPLATE_NAME && hasTemplateDomains) {
    console.log(
      'Readiness check skipped: template defaults detected (frontend-template). Enable this check in downstream projects.',
    );
    process.exit(2);
  }

  if (containsTemplateDomain(pkg.config?.PROD_SITE_URL)) {
    errors.push('PROD_SITE_URL still points to template domain.');
  }
  if (containsTemplateDomain(pkg.config?.STAGING_SITE_URL)) {
    errors.push('STAGING_SITE_URL still points to template domain.');
  }
  if (pkg.config?.PROJECT_NAME === 'New Project Template') {
    errors.push('PROJECT_NAME still uses the template default.');
  }

  const robots = await readRobots();
  if (containsTemplateDomain(robots)) {
    errors.push('robots.txt sitemap still points to template domain.');
  }

  const psi = (await readPsiConfig()) as { urls?: { url: string }[] };
  const psiDefaults = psi.urls?.some((entry) => containsTemplateDomain(entry.url));
  if (psiDefaults) {
    errors.push('psi.config.json urls still point to template domain.');
  }

  const indexContent = await fs.readFile(INDEX_PATH, 'utf8');
  if (indexContent.includes('New Project Template')) {
    errors.push('src/pages/index.astro still contains "New Project Template".');
  }
  if (indexContent.includes('galanov-and-co/new-project-template')) {
    errors.push('src/pages/index.astro still points to template GitHub repository.');
  }

  const astroConfig = await fs.readFile(ASTRO_CONFIG_PATH, 'utf8');
  if (astroConfig.includes("'https://your-domain.com'")) {
    errors.push('astro.config.ts still uses template fallback URL https://your-domain.com.');
  }

  const baseLayout = await fs.readFile(BASE_LAYOUT_PATH, 'utf8');
  if (baseLayout.includes("'https://your-domain.com'")) {
    errors.push('BaseLayout.astro still uses template fallback URL https://your-domain.com.');
  }

  const hasLogo = await fileExists(LOGO_PATH);
  const hasFavicons =
    (await Promise.all(FAVICON_PATHS.map((filePath) => fileExists(filePath)))).filter(Boolean)
      .length > 0;

  if (!hasLogo) {
    errors.push('Missing public/logo.svg');
  }
  if (!hasFavicons) {
    errors.push('Missing favicon assets (favicon.ico, apple-touch-icon.png, android-chrome-*).');
  }

  if (errors.length) {
    console.error('Readiness check failed:');
    errors.forEach((error) => console.error(`- ${error}`));
    process.exit(1);
  } else {
    console.log('Readiness check passed.');
  }
}

main().catch((error: unknown) => {
  console.error(
    `Readiness check errored: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
