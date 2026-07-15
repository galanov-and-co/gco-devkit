/**
 * Reads config.yaml and runs `redocly bundle` for each spec, outputting to dist/{filename}.
 */
import path from "node:path";

import { parseConfig } from "./config-parser.js";
import { runRedocly } from "./redocly.js";

export async function bundleSpecs(packageDir: string): Promise<void> {
  const configPath = path.join(packageDir, "config.yaml");
  const config = parseConfig(configPath, packageDir);

  // Only components with api blocks have source spec files to bundle.
  const apiComponents = config.components.filter((c) => c.api !== undefined);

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
