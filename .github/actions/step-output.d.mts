/** Types for what TypeScript imports from `step-output.mjs`, which the actions run under plain `node`. */
export function writeOutputs(
  values: Readonly<Record<string, string | boolean>>,
  env?: Readonly<Record<string, string | undefined>>,
): void;
