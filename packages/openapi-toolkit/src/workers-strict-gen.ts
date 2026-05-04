/**
 * CLI runner for the Workers strict contract generator.
 *
 * Usage:
 *   node workers-strict-gen.ts \
 *     --spec <path-to-openapi-yaml> \
 *     --zod-import <zod-import-path> \
 *     --env-import <env-import-path> \
 *     --output <output-file-path>
 */

import fs from "node:fs";

import {
  generateStrictContract,
  parseOperations,
} from "./workers-strict-gen-lib.js";

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseArgs(argv: string[]): {
  spec: string;
  zodImport: string;
  envImport: string;
  output: string;
} {
  const args = argv.slice(2);
  let spec = "";
  let zodImport = "";
  let envImport = "";
  let output = "";

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = args[i + 1];
    if (arg === "--spec" && next !== undefined) {
      spec = next;
      i++;
    } else if (arg === "--zod-import" && next !== undefined) {
      zodImport = next;
      i++;
    } else if (arg === "--env-import" && next !== undefined) {
      envImport = next;
      i++;
    } else if (arg === "--output" && next !== undefined) {
      output = next;
      i++;
    }
  }

  if (!spec) throw new Error("Missing required argument: --spec");
  if (!zodImport) throw new Error("Missing required argument: --zod-import");
  if (!envImport) throw new Error("Missing required argument: --env-import");
  if (!output) throw new Error("Missing required argument: --output");

  return { spec, zodImport, envImport, output };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const { spec, zodImport, envImport, output } = parseArgs(process.argv);

const specContent = fs.readFileSync(spec, "utf8");
const { strict, manual } = parseOperations(specContent);
const source = generateStrictContract(
  strict,
  {
    zodImportPath: zodImport,
    envImportPath: envImport,
  },
  manual,
);

fs.mkdirSync(
  output.includes("/") ? output.substring(0, output.lastIndexOf("/")) : ".",
  {
    recursive: true,
  },
);
fs.writeFileSync(output, source, "utf8");

if (manual.length > 0) {
  console.log(
    `workers-strict-gen: skipped ${manual.length} manual operation(s): ${manual.map((op) => op.operationId).join(", ")}`,
  );
}
console.log(
  `workers-strict-gen: wrote ${strict.length} strict operation(s) to ${output}`,
);
