import fs from "node:fs/promises";
import path from "node:path";
import { stdin as input, stdout as output } from "node:process";
import readline from "node:readline/promises";

import {
  loadJsonFile,
  saveJsonFile,
  promptValue,
  confirmProceed,
  isValidGithubName,
  isValidSlug,
  findReleasePleaseComponentConflicts,
  updateReleasePleaseComponent,
} from "../../../../utils/setup/setup-utils.js";
import { resolveSetupStatePath } from "../../../../utils/setup/state-path.js";

interface CliArgs {
  githubOrg?: string;
  githubRepo?: string;
  packageName?: string;
  yes?: boolean;
  force?: boolean;
  dryRun?: boolean;
  showState?: boolean;
}

interface BackendInputs {
  githubOrg: string;
  githubRepo: string;
  packageName: string;
}

interface BackendBootstrapState {
  modulePath?: string;
  packageName?: string;
  updatedAt?: string;
  lastInputs?: BackendInputs;
}

const TEMPLATE_MODULE_PATH =
  "github.com/galanov-and-co/new-project-template/backend/api";
const DEFAULT_PACKAGE_NAME = "backend-api";

const BACKEND_ROOT = path.resolve(process.env["BACKEND_ROOT"] || process.cwd());
const MONOREPO_ROOT = process.env["SETUP_MONOREPO_ROOT"]
  ? path.resolve(process.env["SETUP_MONOREPO_ROOT"])
  : path.resolve(BACKEND_ROOT, "..", "..");
const GO_MOD_PATH = path.join(BACKEND_ROOT, "go.mod");
const BOOTSTRAP_STATE_PATH = resolveSetupStatePath({
  facetRoot: BACKEND_ROOT,
  stateFileName: "backend-state.json",
  fallbackStatePath: path.join(BACKEND_ROOT, ".bootstrap", "state.json"),
  monorepoRootCandidates: [path.resolve(BACKEND_ROOT, "..", "..")],
});

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {};
  for (let i = 0; i < argv.length; i += 1) {
    const current = argv[i]!;
    const next = argv[i + 1];
    const hasNextValue = Boolean(next && !next.startsWith("-"));
    const maybeValue = hasNextValue ? next : undefined;
    let consumedValue = false;

    switch (current) {
      case "--github-org":
        args.githubOrg = maybeValue ?? "";
        consumedValue = hasNextValue;
        break;
      case "--github-repo":
        args.githubRepo = maybeValue ?? "";
        consumedValue = hasNextValue;
        break;
      case "--package-name":
        args.packageName = maybeValue ?? "";
        consumedValue = hasNextValue;
        break;
      case "--yes":
        args.yes = true;
        break;
      case "--force":
        args.force = true;
        break;
      case "--dry-run":
        args.dryRun = true;
        break;
      case "--show-state":
        args.showState = true;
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

async function findGoFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (
      entry.isDirectory() &&
      entry.name !== "vendor" &&
      entry.name !== ".bootstrap"
    ) {
      results.push(...(await findGoFiles(fullPath)));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".go")) {
      results.push(fullPath);
    }
  }

  return results;
}

async function replaceInFile(
  filePath: string,
  oldValue: string,
  newValue: string,
  dryRun: boolean,
): Promise<boolean> {
  const content = await fs.readFile(filePath, "utf8");
  if (!content.includes(oldValue)) {
    return false;
  }
  const updated = content.replaceAll(oldValue, newValue);
  if (!dryRun) {
    await fs.writeFile(filePath, updated, "utf8");
  }
  return true;
}

async function collectInputs(
  args: CliArgs,
  state: BackendBootstrapState,
): Promise<BackendInputs> {
  const usePrompts = !args.yes;
  const rl = usePrompts ? readline.createInterface({ input, output }) : null;

  const envOrg = process.env["SETUP_GITHUB_ORG"];
  const envRepo = process.env["SETUP_GITHUB_REPO"];

  let inputs: BackendInputs = {
    githubOrg: envOrg || args.githubOrg || state.lastInputs?.githubOrg || "",
    githubRepo:
      envRepo || args.githubRepo || state.lastInputs?.githubRepo || "",
    packageName:
      args.packageName ||
      state.lastInputs?.packageName ||
      state.packageName ||
      DEFAULT_PACKAGE_NAME,
  };

  const ask = async (label: string, defaultValue: string): Promise<string> => {
    if (!rl) {
      return defaultValue;
    }
    return promptValue(rl, label, defaultValue);
  };

  if (usePrompts) {
    inputs.githubOrg =
      envOrg || (await ask("GitHub account/org", inputs.githubOrg));
    inputs.githubRepo =
      envRepo || (await ask("GitHub repository", inputs.githubRepo));
    inputs.packageName = await ask("Package name", inputs.packageName);
  }

  const rePromptFields = async (
    fields: (keyof BackendInputs)[],
  ): Promise<void> => {
    for (const field of fields) {
      switch (field) {
        case "githubOrg":
          inputs.githubOrg = await ask("GitHub account/org", inputs.githubOrg);
          break;
        case "githubRepo":
          inputs.githubRepo = await ask("GitHub repository", inputs.githubRepo);
          break;
        case "packageName":
          inputs.packageName = await ask("Package name", inputs.packageName);
          break;
        default:
          break;
      }
    }
  };

  while (true) {
    const errors = validateInputs(inputs);
    const conflicts = await findReleasePleaseComponentConflicts({
      monorepoRoot: MONOREPO_ROOT,
      packagePath: "backend/api",
      component: inputs.packageName,
    });
    if (conflicts.length > 0) {
      errors.packageName = `Package name "${inputs.packageName}" conflicts with ${conflicts.join(", ")} in release-please config. Choose a unique package name.`;
    }

    const errorEntries = Object.entries(errors).filter(([, message]) =>
      Boolean(message),
    );
    const errorFields = errorEntries.map(
      ([field]) => field as keyof BackendInputs,
    );
    if (!errorFields.length) {
      break;
    }

    if (!usePrompts) {
      const detailed = errorEntries
        .map(([field, message]) => `${field}: ${message}`)
        .join("; ");
      rl?.close();
      throw new Error(`Validation failed: ${detailed}`);
    }

    console.log("\nPlease correct the following:");
    errorEntries.forEach(([field, message]) => {
      console.log(`- ${field}: ${message}`);
    });
    await rePromptFields(errorFields);
  }

  rl?.close();
  return inputs;
}

function validateInputs(
  inputs: BackendInputs,
): Partial<Record<keyof BackendInputs, string>> {
  const errors: Partial<Record<keyof BackendInputs, string>> = {};
  if (!inputs.githubOrg.trim()) {
    errors.githubOrg = "GitHub account/org is required.";
  } else if (!isValidGithubName(inputs.githubOrg)) {
    errors.githubOrg = `GitHub account/org must be alphanumeric with hyphens (no spaces). Received: "${inputs.githubOrg}"`;
  }
  if (!inputs.githubRepo.trim()) {
    errors.githubRepo = "GitHub repository is required.";
  } else if (!isValidGithubName(inputs.githubRepo)) {
    errors.githubRepo = `GitHub repository must be alphanumeric with hyphens (no spaces). Received: "${inputs.githubRepo}"`;
  }
  if (!inputs.packageName.trim()) {
    errors.packageName = "Package name is required.";
  } else if (!isValidSlug(inputs.packageName)) {
    errors.packageName = `Package name must be kebab-case (lowercase, starts with letter). Received: "${inputs.packageName}"`;
  }

  return errors;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const state = await loadJsonFile<BackendBootstrapState>(
    BOOTSTRAP_STATE_PATH,
    {},
  );

  if (args.showState) {
    console.log(JSON.stringify(state, null, 2));
    return;
  }

  const inputs = await collectInputs(args, state);
  const newModulePath = `github.com/${inputs.githubOrg}/${inputs.githubRepo}/backend/api`;

  const goMod = await fs.readFile(GO_MOD_PATH, "utf8");
  if (
    !args.force &&
    goMod.includes(TEMPLATE_MODULE_PATH) &&
    newModulePath === TEMPLATE_MODULE_PATH
  ) {
    throw new Error(
      "Detected template defaults. Provide a custom GitHub account/org and repo, or use --force to override.",
    );
  }

  const confirmRl = readline.createInterface({ input, output });
  const shouldProceed = await confirmProceed(
    confirmRl,
    [
      `go.mod module: "${newModulePath}"`,
      "All .go files: import paths updated",
      `.github/release-please-config.json: backend/api component="${inputs.packageName}"`,
    ],
    Boolean(args.yes) || Boolean(args.dryRun),
  );
  confirmRl.close();
  if (!shouldProceed) {
    console.log("Aborted.");
    process.exit(0);
  }

  const goModUpdated = await replaceInFile(
    GO_MOD_PATH,
    TEMPLATE_MODULE_PATH,
    newModulePath,
    Boolean(args.dryRun),
  );

  const goFiles = await findGoFiles(BACKEND_ROOT);
  let filesUpdated = 0;
  for (const goFile of goFiles) {
    const updated = await replaceInFile(
      goFile,
      TEMPLATE_MODULE_PATH,
      newModulePath,
      Boolean(args.dryRun),
    );
    if (updated) {
      filesUpdated += 1;
    }
  }

  await updateReleasePleaseComponent(
    MONOREPO_ROOT,
    "backend/api",
    inputs.packageName,
    Boolean(args.dryRun),
  );

  if (!args.dryRun) {
    await saveJsonFile(BOOTSTRAP_STATE_PATH, {
      modulePath: newModulePath,
      packageName: inputs.packageName,
      lastInputs: inputs,
      updatedAt: new Date().toISOString(),
    } satisfies BackendBootstrapState);
  }

  const summary = [
    args.dryRun ? "Dry-run completed." : "Bootstrap completed.",
    "Updated:",
    ...(goModUpdated ? [`- go.mod (module: "${newModulePath}")`] : []),
    `- ${filesUpdated} .go file(s) (import paths)`,
    `- .github/release-please-config.json (backend/api component: "${inputs.packageName}")`,
    ...(!args.dryRun
      ? [
          `- ${path.relative(BACKEND_ROOT, BOOTSTRAP_STATE_PATH)} (last run inputs)`,
        ]
      : []),
  ];
  console.log(summary.join("\n"));
}

main().catch((error: unknown) => {
  console.error(
    `Setup failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
