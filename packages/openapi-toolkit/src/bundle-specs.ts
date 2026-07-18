/**
 * Reads config.yaml and runs `redocly bundle` for each spec, outputting to dist/{filename}.
 */
import fs from "node:fs/promises";
import path from "node:path";

import { parseConfig } from "./config-parser.js";
import { runRedocly } from "./redocly.js";

export async function bundleSpecs(packageDir: string): Promise<void> {
  const configPath = path.join(packageDir, "config.yaml");
  const config = parseConfig(configPath, packageDir);

  // Only components with api blocks have source spec files to bundle.
  const apiComponents = config.components.filter((c) => c.api !== undefined);

  // Guarantee dist/ exists even with zero api specs: redocly creates it as a
  // side effect of writing each bundle, so a config that declares no specs
  // would otherwise leave no dist/ at all. An empty dist/ is the correct
  // artifact for a zero-spec config, and keeps --check's snapshot/diff valid.
  await fs.mkdir(path.join(packageDir, "dist"), { recursive: true });

  for (const component of apiComponents) {
    const filename = component.api!.openapi;
    const args = [
      "bundle",
      filename,
      "-o",
      `dist/${filename}`,
      "--ext",
      "yaml",
    ];
    await runRedocly(args, packageDir);
  }
}
