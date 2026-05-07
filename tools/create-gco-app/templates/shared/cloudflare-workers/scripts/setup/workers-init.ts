import fs from "node:fs/promises";
import path from "node:path";
import { stdin as input, stdout as output } from "node:process";
import readline from "node:readline/promises";

import {
  loadJsonFile,
  saveJsonFile,
  promptValue,
  confirmProceed,
  isValidDomain,
  findReleasePleaseComponentConflicts,
  updateReleasePleaseComponent,
} from "../../../../utils/setup/setup-utils.js";
import { resolveSetupStatePath } from "../../../../utils/setup/state-path.js";

interface CliArgs {
  name?: string;
  domain?: string;
  prodDomain?: string;
  stagingDomain?: string;
  yes?: boolean;
  force?: boolean;
  dryRun?: boolean;
  showState?: boolean;
}

interface WorkersBootstrapState {
  packageName?: string;
  prodDomain?: string;
  stagingDomain?: string;
  updatedAt?: string;
  lastInputs?: Inputs;
}

interface PackageJson {
  name: string;
  [key: string]: unknown;
}

const TEMPLATE_WORKER_NAME = "workers-template";
const TEMPLATE_PACKAGE_NAME = "workers-api-template";
const TEMPLATE_DB_PREFIX = "main-db";

const WORKERS_ROOT = path.resolve(process.env["WORKERS_ROOT"] || process.cwd());
const MONOREPO_ROOT = process.env["SETUP_MONOREPO_ROOT"]
  ? path.resolve(process.env["SETUP_MONOREPO_ROOT"])
  : path.resolve(WORKERS_ROOT, "..", "..");
const WRANGLER_TOML_PATH = path.join(WORKERS_ROOT, "api", "wrangler.toml");
const PACKAGE_JSON_PATH = path.join(WORKERS_ROOT, "api", "package.json");
const BOOTSTRAP_STATE_PATH = resolveSetupStatePath({
  facetRoot: WORKERS_ROOT,
  stateFileName: "workers-state.json",
  fallbackStatePath: path.join(WORKERS_ROOT, ".bootstrap", "state.json"),
  monorepoRootCandidates: [path.resolve(WORKERS_ROOT, "..", "..")],
});
const D1_MAIN_WRANGLER_PATH =
  process.env["D1_MAIN_WRANGLER_PATH"] ??
  path.join(WORKERS_ROOT, "..", "d1", "main", "wrangler.toml");

const NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {};
  for (let i = 0; i < argv.length; i += 1) {
    const current = argv[i]!;
    const next = argv[i + 1];
    const assign = <K extends keyof CliArgs>(key: K, value: CliArgs[K]) => {
      args[key] = value;
    };

    const hasNextValue = Boolean(next && !next.startsWith("-"));
    const maybeValue = hasNextValue ? next : undefined;
    let consumedValue = false;

    const normalized = current.startsWith("--") ? current.slice(2) : current;
    switch (normalized) {
      case "name":
        assign("name", maybeValue ?? "");
        consumedValue = hasNextValue;
        break;
      case "domain":
        assign("domain", maybeValue ?? "");
        consumedValue = hasNextValue;
        break;
      case "prod-domain":
        assign("prodDomain", maybeValue ?? "");
        consumedValue = hasNextValue;
        break;
      case "staging-domain":
        assign("stagingDomain", maybeValue ?? "");
        consumedValue = hasNextValue;
        break;
      case "yes":
        assign("yes", true);
        break;
      case "force":
        assign("force", true);
        break;
      case "dry-run":
        assign("dryRun", true);
        break;
      case "show-state":
        assign("showState", true);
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

function validateName(name: string): string | undefined {
  if (!NAME_PATTERN.test(name)) {
    return `Package name must match /^[a-z][a-z0-9-]*$/. Received: "${name}"`;
  }
  return undefined;
}

async function readWranglerToml(): Promise<string> {
  return fs.readFile(WRANGLER_TOML_PATH, "utf8");
}

function extractWranglerName(content: string): string {
  const match = content.match(/^name\s*=\s*"([^"]+)"/m);
  return match?.[1] ?? "";
}

function updateDatabaseNames(content: string, workerName: string): string {
  return content.replaceAll(
    TEMPLATE_DB_PREFIX,
    `${workerName}-${TEMPLATE_DB_PREFIX}`,
  );
}

function updateRouteDomains(
  content: string,
  prodDomain: string,
  stagingDomain: string,
): string {
  const lines = content.split("\n");
  let currentEnv: "staging" | "production" | null = null;

  const updatedLines = lines.map((line) => {
    if (line.trim() === "[env.staging]") {
      currentEnv = "staging";
      return line;
    }
    if (line.trim() === "[env.production]") {
      currentEnv = "production";
      return line;
    }

    let nextLine = line;
    if (currentEnv === "staging") {
      nextLine = nextLine.replaceAll(
        "staging.your-domain.com/edge/*",
        `${stagingDomain}/edge/*`,
      );
      nextLine = nextLine.replace(
        'zone_name = "your-domain.com"',
        `zone_name = "${stagingDomain}"`,
      );
    }
    if (currentEnv === "production") {
      nextLine = nextLine.replaceAll(
        "your-domain.com/edge/*",
        `${prodDomain}/edge/*`,
      );
      nextLine = nextLine.replace(
        'zone_name = "your-domain.com"',
        `zone_name = "${prodDomain}"`,
      );
    }
    return nextLine;
  });

  return updatedLines.join("\n");
}

async function updateWranglerToml(
  workerName: string,
  prodDomain: string,
  stagingDomain: string,
  dryRun: boolean,
) {
  const content = await readWranglerToml();
  let updated = content.replaceAll(TEMPLATE_WORKER_NAME, workerName);
  updated = updateDatabaseNames(updated, workerName);
  updated = updateRouteDomains(updated, prodDomain, stagingDomain);
  if (!dryRun) {
    await fs.writeFile(WRANGLER_TOML_PATH, updated, "utf8");
  }
}

async function updateD1WranglerToml(
  workerName: string,
  dryRun: boolean,
): Promise<boolean> {
  try {
    const content = await fs.readFile(D1_MAIN_WRANGLER_PATH, "utf8");
    const updated = updateDatabaseNames(content, workerName);
    if (!dryRun) {
      await fs.writeFile(D1_MAIN_WRANGLER_PATH, updated, "utf8");
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      console.log(
        "Note: d1/main/wrangler.toml not found, skipping D1 database name update.",
      );
      return false;
    }
    throw error;
  }
}

async function updatePackageJson(
  pkg: PackageJson,
  packageName: string,
  dryRun: boolean,
) {
  const next: PackageJson = {
    ...pkg,
    name: packageName,
  };
  if (!dryRun) {
    await saveJsonFile(PACKAGE_JSON_PATH, next);
  }
}

async function saveBootstrapState(
  state: WorkersBootstrapState,
  dryRun: boolean,
) {
  if (dryRun) return;
  const datedState: WorkersBootstrapState = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  await saveJsonFile(BOOTSTRAP_STATE_PATH, datedState);
}

interface Inputs {
  packageName: string;
  prodDomain: string;
  stagingDomain: string;
}

function validateInputs(inputs: Inputs): Partial<Record<keyof Inputs, string>> {
  const errors: Partial<Record<keyof Inputs, string>> = {};

  if (!inputs.packageName.trim()) {
    errors.packageName = "Package name is required.";
  }

  const nameError = validateName(inputs.packageName);
  if (nameError) {
    errors.packageName = nameError;
  }

  if (!inputs.prodDomain || !isValidDomain(inputs.prodDomain)) {
    errors.prodDomain = `Production domain must be a valid domain. Received: "${inputs.prodDomain}"`;
  }

  if (!inputs.stagingDomain || !isValidDomain(inputs.stagingDomain)) {
    errors.stagingDomain = `Staging domain must be a valid domain. Received: "${inputs.stagingDomain}"`;
  }

  return errors;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const state = await loadJsonFile<WorkersBootstrapState>(
    BOOTSTRAP_STATE_PATH,
    {},
  );
  const packageJson = await loadJsonFile<PackageJson>(PACKAGE_JSON_PATH, {
    name: TEMPLATE_PACKAGE_NAME,
  });

  if (args.showState) {
    console.log(JSON.stringify(state, null, 2));
    return;
  }

  const wranglerContent = await readWranglerToml();
  const currentWranglerName = extractWranglerName(wranglerContent);

  const rl = readline.createInterface({ input, output });
  const usePrompts = !args.yes;

  const envProdDomain = process.env["SETUP_PROD_DOMAIN"];
  const envStagingDomain = process.env["SETUP_STAGING_DOMAIN"];

  const defaults = {
    packageName:
      state.lastInputs?.packageName ||
      state.packageName ||
      packageJson.name ||
      TEMPLATE_PACKAGE_NAME,
    prodDomain:
      envProdDomain ||
      args.prodDomain ||
      args.domain ||
      state.lastInputs?.prodDomain ||
      state.prodDomain ||
      "",
    stagingDomain:
      envStagingDomain ||
      args.stagingDomain ||
      state.lastInputs?.stagingDomain ||
      state.stagingDomain ||
      "",
  };

  const ask = async (message: string, fallback?: string) => {
    if (!usePrompts) return fallback || "";
    return promptValue(rl, message, fallback);
  };

  let inputs: Inputs = {
    packageName:
      args.name ||
      (await ask("Package name (e.g., my-api)", defaults.packageName)),
    prodDomain: defaults.prodDomain,
    stagingDomain: defaults.stagingDomain,
  };

  inputs.prodDomain =
    envProdDomain ||
    (await ask("Production domain (e.g., example.io)", inputs.prodDomain));
  const stagingFallback =
    inputs.stagingDomain ||
    (inputs.prodDomain ? `staging.${inputs.prodDomain}` : "");
  inputs.stagingDomain =
    envStagingDomain ||
    (await ask("Staging domain (e.g., staging.example.io)", stagingFallback));

  // Save early state with latest answers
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
        case "packageName":
          inputs.packageName = await ask(
            "Package name (e.g., my-api)",
            inputs.packageName,
          );
          break;
        case "prodDomain":
          inputs.prodDomain = await ask(
            "Production domain (e.g., example.io)",
            inputs.prodDomain,
          );
          break;
        case "stagingDomain":
          inputs.stagingDomain = await ask(
            "Staging domain (e.g., staging.example.io)",
            inputs.stagingDomain,
          );
          break;
        default:
          break;
      }
    }
  };

  // Validation loop
  while (true) {
    const errors = validateInputs(inputs);
    const conflicts = await findReleasePleaseComponentConflicts({
      monorepoRoot: MONOREPO_ROOT,
      packagePath: "cloudflare/workers/api",
      component: inputs.packageName,
    });
    if (conflicts.length > 0) {
      errors.packageName = `Package name "${inputs.packageName}" conflicts with ${conflicts.join(", ")} in release-please config. Choose a unique package name.`;
    }
    const errorEntries = Object.entries(errors).filter(([, message]) =>
      Boolean(message),
    );
    const errorFields = errorEntries.map(([key]) => key as keyof Inputs);

    if (!errorFields.length) {
      break;
    }

    if (!usePrompts) {
      const detailed = errorEntries
        .map(([field, message]) => `${field}: ${message}`)
        .join("; ");
      throw new Error(`Validation failed: ${detailed}`);
    }

    console.log("\nPlease correct the following:");
    errorEntries.forEach(([field, message]) => {
      console.log(`- ${field}: ${message}`);
    });
    await rePromptFields(errorFields);
  }

  // Persist the latest (potentially corrected) answers after validation loop
  await saveBootstrapState(
    {
      ...state,
      lastInputs: inputs,
    },
    Boolean(args.dryRun),
  );

  rl.close();

  if (!inputs.packageName) throw new Error("Package name is required.");
  if (!inputs.prodDomain) throw new Error("Production domain is required.");
  if (!inputs.stagingDomain) throw new Error("Staging domain is required.");

  // Template guard: if still using template defaults without --force
  if (
    !args.force &&
    currentWranglerName === TEMPLATE_WORKER_NAME &&
    inputs.packageName === TEMPLATE_WORKER_NAME
  ) {
    throw new Error(
      "Detected template defaults. Provide --name (e.g., my-api), or use --force to override.",
    );
  }

  const dbPrefix = `${inputs.packageName}-${TEMPLATE_DB_PREFIX}`;
  const confirmRl = readline.createInterface({ input, output });
  const shouldProceed = await confirmProceed(
    confirmRl,
    [
      `api/wrangler.toml: name="${inputs.packageName}", database="${dbPrefix}"`,
      `api/wrangler.toml routes: prod=${inputs.prodDomain}, staging=${inputs.stagingDomain}`,
      `api/package.json: name="${inputs.packageName}"`,
      `.github/release-please-config.json: cloudflare/workers/api component="${inputs.packageName}"`,
    ],
    Boolean(args.yes) || Boolean(args.dryRun),
  );
  confirmRl.close();
  if (!shouldProceed) {
    console.log("Aborted.");
    process.exit(0);
  }

  // Apply mutations
  await updateWranglerToml(
    inputs.packageName,
    inputs.prodDomain,
    inputs.stagingDomain,
    Boolean(args.dryRun),
  );
  const d1Updated = await updateD1WranglerToml(
    inputs.packageName,
    Boolean(args.dryRun),
  );
  await updatePackageJson(
    packageJson,
    inputs.packageName,
    Boolean(args.dryRun),
  );
  await updateReleasePleaseComponent(
    MONOREPO_ROOT,
    "cloudflare/workers/api",
    inputs.packageName,
    Boolean(args.dryRun),
  );
  await saveBootstrapState(
    {
      packageName: inputs.packageName,
      prodDomain: inputs.prodDomain,
      stagingDomain: inputs.stagingDomain,
      lastInputs: inputs,
    },
    Boolean(args.dryRun),
  );

  const summary = [
    args.dryRun ? "Dry-run completed." : "Bootstrap completed.",
    "Updated:",
    `- api/wrangler.toml (name: "${inputs.packageName}", database_name: "${dbPrefix}")`,
    ...(d1Updated
      ? [`- d1/main/wrangler.toml (database_name: "${dbPrefix}")`]
      : []),
    `- api/wrangler.toml routes (production: ${inputs.prodDomain}, staging: ${inputs.stagingDomain})`,
    `- api/package.json (name: "${inputs.packageName}")`,
    `- .github/release-please-config.json (cloudflare/workers/api component: "${inputs.packageName}")`,
    `- ${path.relative(WORKERS_ROOT, BOOTSTRAP_STATE_PATH)} (last run inputs)`,
  ];
  console.log(summary.join("\n"));
}

main().catch((error: unknown) => {
  console.error(
    `Setup failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
