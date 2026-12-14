#!/usr/bin/env node
/**
 * Guard devkit's seven-day pnpm release-age gate: the first-party scope glob is
 * listed, and every other exception pins exact versions. The weekly release-age
 * check (tools/create-gco-app/scripts/release-age-exceptions.mjs) fails once an
 * exact exception has matured, from its registry publish time.
 * This uses only Node built-ins so CI can run it before pnpm install.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspacePath = resolve(dirname(fileURLToPath(import.meta.url)), 'pnpm-workspace.yaml');
// `name@x.y.z`, or several exact versions joined by `||`, as pnpm reads them.
const EXACT =
  /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?(?:\s*\|\|\s*\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)*$/;

class GuardError extends Error {
  constructor(message, status = 1) {
    super(message);
    this.status = status;
  }
}

/** Parse only the block form this repository uses; refuse other syntax. */
function block(source, key) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const matches = lines.flatMap((line, index) =>
    line.startsWith(`${key}:`) ? [{ index, rest: line.slice(key.length + 1).trim() }] : [],
  );
  if (matches.length !== 1) throw new GuardError(`expected exactly one top-level ${key} key`, 2);
  const { index, rest } = matches[0];
  if (rest !== '' && !rest.startsWith('#')) {
    throw new GuardError(`${key} must use block form`, 2);
  }
  const items = [];
  for (const line of lines.slice(index + 1)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) break;
    const item = /^  - (?:"([^"]+)"|'([^']+)'|([^\s#\[\]{},]+))(?:[ \t]+#.*)?[ \t]*$/.exec(line);
    if (!item) throw new GuardError(`cannot parse ${key} entry: ${line}`, 2);
    items.push(item[1] ?? item[2] ?? item[3]);
  }
  return items;
}

export function validateWorkspace(source) {
  const age = [
    ...source.replace(/\r\n/g, '\n').matchAll(/^minimumReleaseAge:[ \t]*(.*?)[ \t]*$/gm),
  ];
  if (age.length !== 1 || !/^10080(?:[ \t]+#.*)?$/.test(age[0][1])) {
    throw new GuardError('minimumReleaseAge must be exactly 10080 minutes', 2);
  }
  const entries = block(source, 'minimumReleaseAgeExclude');
  if (new Set(entries).size !== entries.length) {
    throw new GuardError('minimumReleaseAgeExclude contains duplicates');
  }
  const required = '@galanov-and-co/*';
  const extra = entries.filter((entry) => entry !== required && !EXACT.test(entry));
  const missing = entries.includes(required) ? [] : [required];
  if (extra.length || missing.length) {
    throw new GuardError(
      `unexpected maturity exemptions: extra [${extra.join(', ')}], missing [${missing.join(', ')}]; ` +
        `only ${required} may be a glob, every other exception pins exact versions`,
    );
  }
  return entries;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) {
    console.error('maturity gate DID NOT RUN: no CLI arguments are accepted');
    process.exit(2);
  }
  try {
    const entries = validateWorkspace(readFileSync(workspacePath, 'utf8'));
    console.log(`maturity gate PASS: 10080 minutes; ${entries.join(', ')}`);
  } catch (error) {
    const status = error instanceof GuardError ? error.status : 2;
    console.error(`maturity gate ${status === 2 ? 'DID NOT RUN' : 'FAILED'}: ${error.message}`);
    process.exit(status);
  }
}
