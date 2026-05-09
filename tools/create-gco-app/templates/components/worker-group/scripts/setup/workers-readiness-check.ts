import fs from "node:fs/promises";
import path from "node:path";

interface PackageJson {
  name: string;
}

const TEMPLATE_WORKER_NAME = "workers-template";
const TEMPLATE_PACKAGE_NAME = "workers-api-template";
const TEMPLATE_DB_NAMES = ["main-db", "main-db-staging", "main-db-production"];

const WORKERS_ROOT = path.resolve(process.env["WORKERS_ROOT"] || process.cwd());
const WRANGLER_TOML_PATH = path.join(WORKERS_ROOT, "api", "wrangler.toml");
const PACKAGE_JSON_PATH = path.join(WORKERS_ROOT, "api", "package.json");
const D1_MAIN_WRANGLER_PATH =
  process.env["D1_MAIN_WRANGLER_PATH"] ??
  path.join(WORKERS_ROOT, "..", "d1", "main", "wrangler.toml");

async function readWranglerToml(): Promise<string> {
  return fs.readFile(WRANGLER_TOML_PATH, "utf8");
}

async function readD1WranglerToml(): Promise<string | null> {
  try {
    return await fs.readFile(D1_MAIN_WRANGLER_PATH, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function readPackageJson(): Promise<PackageJson> {
  const raw = await fs.readFile(PACKAGE_JSON_PATH, "utf8");
  return JSON.parse(raw) as PackageJson;
}

function containsNameBinding(content: string, name: string): boolean {
  return content.includes(`name = "${name}"`);
}

function containsPlaceholderId(content: string): boolean {
  return content.includes("placeholder-replace-with-");
}

function containsTemplateDatabaseName(content: string): boolean {
  return TEMPLATE_DB_NAMES.some((dbName) =>
    content.includes(`database_name = "${dbName}"`),
  );
}

function containsTemplateRouteDomain(content: string): boolean {
  return (
    content.includes("staging.your-domain.com/edge/*") ||
    /pattern\s*=\s*"your-domain\.com\/edge\/\*"/.test(content) ||
    content.includes('zone_name = "your-domain.com"')
  );
}

function hasTemplateRouteDefaults(content: string): boolean {
  const hasTemplateStagingPattern = /pattern\s*=\s*"staging\.your-domain\.com\/edge\/\*"/.test(content);
  const hasTemplateProdPattern = /pattern\s*=\s*"your-domain\.com\/edge\/\*"/.test(content);
  const templateZoneNameMatches = content.match(/zone_name\s*=\s*"your-domain\.com"/g) ?? [];
  const hasTemplateZoneNames = templateZoneNameMatches.length >= 2;

  return hasTemplateStagingPattern && hasTemplateProdPattern && hasTemplateZoneNames;
}

async function main() {
  const errors: string[] = [];
  const wranglerContent = await readWranglerToml();
  const d1Content = await readD1WranglerToml();
  const pkg = await readPackageJson();

  // Detect template defaults for skip logic
  const hasTemplateWranglerName = containsNameBinding(
    wranglerContent,
    TEMPLATE_WORKER_NAME,
  );
  const hasTemplatePackageName = pkg.name === TEMPLATE_PACKAGE_NAME;
  const hasTemplateDatabaseNames =
    containsTemplateDatabaseName(wranglerContent);
  const hasPlaceholderIds = containsPlaceholderId(wranglerContent);
  const hasD1TemplateDatabaseNames =
    d1Content !== null && containsTemplateDatabaseName(d1Content);
  const hasD1PlaceholderIds =
    d1Content !== null && containsPlaceholderId(d1Content);
  const hasTemplateRouteDomains = containsTemplateRouteDomain(wranglerContent);
  const hasAllTemplateRouteDefaults = hasTemplateRouteDefaults(wranglerContent);

  // Template skip logic: skip only when ALL values are template defaults
  const allWorkerNamesAreTemplate =
    hasTemplateWranglerName && hasTemplatePackageName;
  const allDatabaseValuesAreTemplate =
    hasTemplateDatabaseNames &&
    hasPlaceholderIds &&
    (d1Content === null || (hasD1TemplateDatabaseNames && hasD1PlaceholderIds));
  const allRouteValuesAreTemplate = hasAllTemplateRouteDefaults;

  if (allWorkerNamesAreTemplate && allDatabaseValuesAreTemplate && allRouteValuesAreTemplate) {
    console.log(
      "Readiness check skipped: template defaults detected (workers-template). Enable this check in downstream projects.",
    );
    process.exit(2);
  }

  // Check 1: wrangler.toml must not contain the root template name
  if (hasTemplateWranglerName) {
    errors.push(
      `api/wrangler.toml contains name = "${TEMPLATE_WORKER_NAME}". Run workers-init to customize.`,
    );
  }

  // Check 2: wrangler.toml must not contain the staging template name
  if (containsNameBinding(wranglerContent, `${TEMPLATE_WORKER_NAME}-staging`)) {
    errors.push(
      `api/wrangler.toml contains name = "${TEMPLATE_WORKER_NAME}-staging". Run workers-init to customize.`,
    );
  }

  // Check 3: wrangler.toml must not contain the production template name
  if (
    containsNameBinding(wranglerContent, `${TEMPLATE_WORKER_NAME}-production`)
  ) {
    errors.push(
      `api/wrangler.toml contains name = "${TEMPLATE_WORKER_NAME}-production". Run workers-init to customize.`,
    );
  }

  // Check 4: package.json name must not be the template default
  if (hasTemplatePackageName) {
    errors.push(
      `api/package.json name is "${TEMPLATE_PACKAGE_NAME}". Run workers-init to customize.`,
    );
  }

  // Check 5: api/wrangler.toml must not contain placeholder database IDs
  if (hasPlaceholderIds) {
    errors.push(
      "api/wrangler.toml contains placeholder database IDs (placeholder-replace-with-*). Replace with actual D1 database IDs.",
    );
  }

  // Check 6: api/wrangler.toml must not contain unrenamed database names
  if (hasTemplateDatabaseNames) {
    errors.push(
      "api/wrangler.toml contains template database names (main-db). Run workers-init to customize.",
    );
  }

  // Check 7: api/wrangler.toml routes must not contain template domains
  if (hasTemplateRouteDomains) {
    errors.push(
      "api/wrangler.toml routes still contain template domains (your-domain.com). Run workers-init to customize.",
    );
  }

  // Check 8: d1/main/wrangler.toml must not contain placeholder database IDs
  if (hasD1PlaceholderIds) {
    errors.push(
      "d1/main/wrangler.toml contains placeholder database IDs (placeholder-replace-with-*). Replace with actual D1 database IDs.",
    );
  }

  // Check 9: d1/main/wrangler.toml must not contain unrenamed database names
  if (hasD1TemplateDatabaseNames) {
    errors.push(
      "d1/main/wrangler.toml contains template database names (main-db). Run workers-init to customize.",
    );
  }

  if (errors.length) {
    console.error("Readiness check failed:");
    errors.forEach((error) => console.error(`- ${error}`));
    process.exit(1);
  } else {
    console.log("Readiness check passed.");
  }
}

main().catch((error: unknown) => {
  console.error(
    `Readiness check errored: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
