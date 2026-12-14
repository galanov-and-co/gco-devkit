#!/usr/bin/env node
/**
 * Guard devkit's seven-day pnpm release-age gate and its temporary exact
 * security exceptions. gco-portfolio#170 owns their removal after maturity.
 * This uses only Node built-ins so CI can run it before pnpm install.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspacePath = resolve(dirname(fileURLToPath(import.meta.url)), 'pnpm-workspace.yaml');
// Temporary exact exceptions, as [name@version, Date.parse(maturity instant)]: security fixes, or an
// owner-dated exemption. Remove an entry here and in pnpm-workspace.yaml once it matures.
// Security fixes every scaffold needs too: create-gco-app's guard ships the same list, and its test
// holds the two equal.
export const sharedExceptions = new Map([]);
// Exemptions for devkit's own packages, which no scaffold installs.
const devkitExceptions = new Map([
  // Owner 2026-12-13, finish pi upgrade without waiting (gco-devkit#1884), in place of an advisory:
  // pi 1.10.0's own @earendil-works closure for packages/agent-pi, each at its publish time plus seven days.
  ['@earendil-works/pi-telemetry@1.10.0', Date.parse('2026-12-18T22:19:54Z')],
  ['@earendil-works/pi-ai@1.10.0', Date.parse('2026-12-18T22:20:00Z')],
  ['@earendil-works/pi-codemode@1.10.0', Date.parse('2026-12-18T22:20:07Z')],
  ['@earendil-works/pi-durable@1.10.0', Date.parse('2026-12-18T22:20:22Z')],
  ['@earendil-works/chord@1.10.0', Date.parse('2026-12-18T22:21:50Z')],
  ['@earendil-works/pi-schema@1.10.0', Date.parse('2026-12-18T22:22:41Z')],
]);
export const temporaryExceptions = new Map([...sharedExceptions, ...devkitExceptions]);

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

export function validateWorkspace(source, now = Date.now(), temporary = temporaryExceptions) {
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
  const allowed = new Set([required]);
  for (const [name, maturity] of temporary) {
    // An unparseable instant is NaN, which no comparison admits: stop without a verdict
    // rather than let a typo decide the entry's fate.
    if (Number.isNaN(maturity)) throw new GuardError(`unparseable maturity instant for ${name}`, 2);
    if (now < maturity) allowed.add(name);
    else if (entries.includes(name))
      throw new GuardError(`${name} matured and must be removed (gco-portfolio#170)`);
  }
  const extra = entries.filter((entry) => !allowed.has(entry));
  const missing = entries.includes(required) ? [] : [required];
  if (extra.length || missing.length) {
    throw new GuardError(
      `unexpected maturity exemptions: extra [${extra.join(', ')}], missing [${missing.join(', ')}]`,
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
