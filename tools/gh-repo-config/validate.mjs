import Ajv from 'ajv';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ownDir = dirname(fileURLToPath(import.meta.url));
const payloadDir = process.argv[2] ?? ownDir;
const schemaDir = process.argv[3] ?? ownDir;
const names = ['main-ruleset.json', 'org-scope.json', 'required-checks.json'];

function fail(message, code) {
  console.error(message);
  process.exitCode = code;
}

function schemaReason(error) {
  if (error.keyword === 'additionalProperties')
    return `${error.instancePath || '/'} has unknown field ${error.params.additionalProperty}`;
  if (error.keyword === 'required')
    return `${error.instancePath || '/'} is missing ${error.params.missingProperty}`;
  if (error.keyword === 'const')
    return `${error.instancePath || '/'} must equal ${JSON.stringify(error.params.allowedValue)}`;
  return `${error.instancePath || '/'} ${error.message}`;
}

async function main() {
  let rawSchemas;
  try {
    rawSchemas = JSON.parse(await readFile(join(schemaDir, 'schemas.json'), 'utf8'));
  } catch (error) {
    fail(`schema load error: schemas.json: ${error.message}`, 2);
    return;
  }

  const ajv = new Ajv({ allErrors: true, strict: true });
  const validators = {};
  try {
    for (const name of names) {
      if (!rawSchemas[name]) throw new Error(`missing schema for ${name}`);
      validators[name] = ajv.compile(rawSchemas[name]);
    }
  } catch (error) {
    fail(`schema load error: schemas.json: ${error.message}`, 2);
    return;
  }

  let checked = 0;
  let invalid = false;
  let unreadable = false;
  for (const name of names) {
    let source;
    try {
      source = await readFile(join(payloadDir, name), 'utf8');
    } catch (error) {
      console.error(`${name}: read error: ${error.message}`);
      unreadable = true;
      continue;
    }
    let payload;
    try {
      payload = JSON.parse(source);
    } catch (error) {
      console.error(`${name}: parse error: ${error.message}`);
      unreadable = true;
      continue;
    }
    checked++;
    const validate = validators[name];
    if (!validate(payload)) {
      invalid = true;
      for (const error of validate.errors) console.error(`${name}: ${schemaReason(error)}`);
    }
    const objectPayload =
      payload !== null && typeof payload === 'object' && !Array.isArray(payload);
    if (objectPayload && name === 'main-ruleset.json' && Array.isArray(payload.rules)) {
      const types = payload.rules.map((rule) => rule?.type);
      for (const type of ['deletion', 'non_fast_forward', 'pull_request']) {
        if (types.filter((item) => item === type).length !== 1) {
          invalid = true;
          console.error(`${name}: rules must contain exactly one ${type}`);
        }
      }
      for (const type of types) {
        if (!['deletion', 'non_fast_forward', 'pull_request'].includes(type)) {
          invalid = true;
          console.error(`${name}: forbidden rule ${type}`);
        }
      }
    }
    if (
      objectPayload &&
      name === 'required-checks.json' &&
      payload.repos &&
      typeof payload.repos === 'object' &&
      !Array.isArray(payload.repos)
    ) {
      for (const [repo, contexts] of Object.entries(payload.repos)) {
        if (!Array.isArray(contexts)) continue;
        const seen = new Set();
        for (const context of contexts) {
          if (typeof context !== 'string') continue;
          if (!context.trim() || context !== context.trim()) {
            invalid = true;
            console.error(`${name}: repos.${repo} has blank or padded context`);
          }
          if (seen.has(context)) {
            invalid = true;
            console.error(
              `${name}: repos.${repo} has duplicate context ${JSON.stringify(context)}`,
            );
          }
          seen.add(context);
        }
      }
    }
    console.log(`checked ${name}`);
  }
  console.log(`checked ${checked} of ${names.length} payloads`);
  if (unreadable) process.exitCode = 2;
  else if (invalid) process.exitCode = 1;
}

await main();
