// Our tools' arguments: coerced and checked against their JSON Schema before a handler runs, the same under every
// harness (D13, W10). TypeBox's `Value.Convert` acts only on TypeBox-built schemas, so a JSON-Schema coercion follows
// it, as pi-ai's own validation does (Convert, then its coercion, then Check).
import { Value } from 'typebox/value';

import type { JsonSchema } from './contracts.js';
import { defaults } from './declarations/defaults.js';

/** The keywords TypeBox evaluates, and the annotations it ignores by design. Any other keyword is refused. */
const SUPPORTED = new Set([
  'additionalItems',
  'additionalProperties',
  'allOf',
  'anyOf',
  'const',
  'contains',
  'dependencies',
  'dependentRequired',
  'dependentSchemas',
  'enum',
  'exclusiveMaximum',
  'exclusiveMinimum',
  'format',
  'if',
  'then',
  'else',
  'items',
  'maxContains',
  'maxItems',
  'maxLength',
  'maxProperties',
  'maximum',
  'minContains',
  'minItems',
  'minLength',
  'minProperties',
  'minimum',
  'multipleOf',
  'not',
  'oneOf',
  'pattern',
  'patternProperties',
  'prefixItems',
  'properties',
  'propertyNames',
  '$ref',
  '$dynamicRef',
  '$recursiveRef',
  'required',
  'type',
  'unevaluatedItems',
  'unevaluatedProperties',
  'uniqueItems',
  '$schema',
  '$id',
  '$comment',
  '$anchor',
  '$dynamicAnchor',
  '$recursiveAnchor',
  '$defs',
  'definitions',
  '$vocabulary',
  'title',
  'description',
  'default',
  'examples',
  'readOnly',
  'writeOnly',
  'deprecated',
]);

/** Keywords whose value is a map of subschemas. */
const SCHEMA_MAPS = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'];
/** Keywords whose value is a subschema or a list of them. */
const SCHEMA_VALUES = [
  'items',
  'prefixItems',
  'allOf',
  'anyOf',
  'oneOf',
  'additionalProperties',
  'additionalItems',
  'contains',
  'not',
  'if',
  'then',
  'else',
  'propertyNames',
  'unevaluatedItems',
  'unevaluatedProperties',
];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The first keyword in `schema` that TypeBox cannot evaluate, with its path, or undefined. */
export function unsupportedKeyword(schema: unknown, path = '#'): string | undefined {
  if (!isObject(schema)) return undefined;
  for (const keyword of Object.keys(schema)) {
    if (!SUPPORTED.has(keyword)) return `${keyword} (at ${path})`;
  }
  for (const keyword of SCHEMA_MAPS) {
    const map = schema[keyword];
    if (!isObject(map)) continue;
    for (const [name, sub] of Object.entries(map)) {
      const found = unsupportedKeyword(sub, `${path}/${keyword}/${name}`);
      if (found) return found;
    }
  }
  for (const keyword of SCHEMA_VALUES) {
    const value = schema[keyword];
    const subs = Array.isArray(value) ? value : [value];
    for (const [i, sub] of subs.entries()) {
      const found = unsupportedKeyword(
        sub,
        Array.isArray(value) ? `${path}/${keyword}/${i}` : `${path}/${keyword}`,
      );
      if (found) return found;
    }
  }
  return undefined;
}

const typesOf = (schema: Record<string, unknown>): string[] => {
  const type = schema['type'];
  if (typeof type === 'string') return [type];
  return Array.isArray(type) ? type.filter((t): t is string => typeof t === 'string') : [];
};

/** Coerces a primitive to the schema's primitive type where the conversion is lossless, as Pi does (W10). */
function coerce(schema: unknown, value: unknown): unknown {
  if (!isObject(schema)) return value;
  const types = typesOf(schema);
  if (isObject(value) && isObject(schema['properties'])) {
    const properties = schema['properties'];
    return Object.fromEntries(
      Object.entries(value).map(([name, inner]) => [name, coerce(properties[name], inner)]),
    );
  }
  if (Array.isArray(value)) {
    const items = schema['items'];
    return isObject(items) ? value.map((inner) => coerce(items, inner)) : value;
  }
  if (types.length !== 1) return value;
  const [type] = types;
  if (type === 'string' && (typeof value === 'number' || typeof value === 'boolean'))
    return String(value);
  if (
    (type === 'number' || type === 'integer') &&
    typeof value === 'string' &&
    value.trim() !== ''
  ) {
    const number = Number(value);
    return Number.isFinite(number) ? number : value;
  }
  if (type === 'boolean' && (value === 'true' || value === 'false')) return value === 'true';
  return value;
}

export type ArgsCheck = { ok: true; value: unknown } | { ok: false; message: string };

/** Coerces `args` to `schema`, then checks them; a failure is text the model reads. */
export function checkArgs(schema: JsonSchema, args: unknown): ArgsCheck {
  const value = coerce(schema, Value.Convert(schema, structuredClone(args)));
  if (Value.Check(schema, value)) return { ok: true, value };
  const errors = Value.Errors(schema, value)
    .slice(0, 5)
    .map((error) => `${error.instancePath || '/'}: ${error.message}`);
  return { ok: false, message: `invalid arguments: ${errors.join('; ')}` };
}

/** `maxResultTokens` as a character cap: 4 characters per token, capped at 500,000 (D13). */
export function resultChars(maxResultTokens: number | undefined): number | undefined {
  if (maxResultTokens === undefined) return undefined;
  return Math.min(maxResultTokens * defaults.charsPerToken, defaults.maxResultChars);
}
