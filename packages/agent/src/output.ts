// The core's check of the final answer against the caller's `output` schema, the same for every harness (D12).
import { Value } from 'typebox/value';

import type { JsonSchema } from './contracts.js';

export type OutputCheck = { ok: true; value: unknown } | { ok: false; message: string };

/** Checks the answer: the adapter's parsed `output`, else the text parsed as JSON. No coercion, no re-roll. */
export function checkOutput(
  schema: JsonSchema,
  answer: { text: string; output?: unknown },
): OutputCheck {
  let value = answer.output;
  if (value === undefined) {
    try {
      value = JSON.parse(answer.text) as unknown;
    } catch {
      return { ok: false, message: 'output: the final answer is not JSON' };
    }
  }
  if (Value.Check(schema, value)) return { ok: true, value };
  const errors = Value.Errors(schema, value)
    .slice(0, 5)
    .map((error) => `${error.instancePath || '/'}: ${error.message}`);
  return { ok: false, message: `output does not match the schema: ${errors.join('; ')}` };
}
