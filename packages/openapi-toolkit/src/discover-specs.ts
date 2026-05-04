/**
 * Reads config.yaml and prints the spec name (api.openapi filename without extension)
 * for each component with an api block, one per line.
 *
 * Exported library function used internally by the build pipeline to discover
 * spec names without hardcoding them.
 */
import path from "node:path";

import { parseConfig } from "./config-parser.js";

export function discoverSpecs(packageDir: string): void {
  const configPath = path.join(packageDir, "config.yaml");
  const config = parseConfig(configPath, packageDir);

  for (const component of config.components) {
    if (component.api !== undefined) {
      // Output the bare spec name without extension (e.g. "server" from "server.yaml").
      const specName = path.basename(
        component.api.openapi,
        path.extname(component.api.openapi),
      );
      process.stdout.write(`${specName}\n`);
    }
  }
}
