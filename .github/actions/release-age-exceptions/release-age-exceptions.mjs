#!/usr/bin/env node
/**
 * The one reader of `minimumReleaseAgeExclude` (tech-stack.md §4). It knows one way to write an exception, a line
 * `- name@x.y.z` under the key, and refuses every other, so the weekly cleanup can always read what it finds.
 *
 *   node release-age-exceptions.mjs          check the form of every tracked workspace file; no network
 *   node release-age-exceptions.mjs --fix    also delete each exception whose version has outlived the window
 *
 * No date is written anywhere: an exception expires at its version's npm publish time plus the window. Node built-ins
 * only, so it needs no install.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeOutputs } from '../step-output.mjs';

/** Seven days, in minutes: the only window a workspace file may set. */
const WINDOW = 10080;
const FIRST_PARTY = '@galanov-and-co/*';
/** The one form an exception takes: an exact `name@x.y.z`. */
export const EXACT =
  /^((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const ITEM = /^\s*-\s+(["']?)(.+?)\1\s*(?:\s#.*)?$/;

/** create-gco-app's template for every scaffold's workspace file: its exceptions are checked and expire the same way. */
const SCAFFOLD_TEMPLATE = 'tools/create-gco-app/templates/root/pnpm-workspace.yaml.eta';

/** Workspace files that configure a real install, and the scaffold template: fixtures are test data. */
export const isWorkspaceFile = (file) =>
  file === SCAFFOLD_TEMPLATE ||
  (path.posix.basename(file) === 'pnpm-workspace.yaml' && !file.split('/').includes('fixtures'));

/** `{ entries: [{ entry, name, version, line }], problems: [{ line, message }] }`, with 0-based lines. */
export function read(source) {
  const lines = source.split('\n');
  const entries = [];
  const problems = [];
  // Every line that sets the gate, whatever its spelling, is one of three. Any other could loosen it unread.
  const windows = [];
  const keys = [];
  for (const [line, text] of lines.entries()) {
    if (!/^[^#]*minimumReleaseAge/.test(text)) continue;
    const setting = text.replace(/\s+(#.*)?$/, '');
    if (setting === `minimumReleaseAge: ${WINDOW}`) windows.push(line);
    else if (setting === 'minimumReleaseAgeExclude:') keys.push(line);
    else if (setting !== 'minimumReleaseAgeStrict: true') {
      problems.push({
        line,
        message: `cannot accept \`${setting.trim()}\`. Write \`minimumReleaseAge: ${WINDOW}\`, and \`minimumReleaseAgeExclude:\` with one \`- name@x.y.z\` line per exception`,
      });
    }
  }
  if (windows.length !== 1 && problems.length === 0) {
    problems.push({
      line: windows[1] ?? 0,
      message: `needs exactly one line \`minimumReleaseAge: ${WINDOW}\``,
    });
  }
  if (keys.length > 1) {
    problems.push({ line: keys[1], message: 'needs a single `minimumReleaseAgeExclude:` key' });
  }
  if (keys.length !== 1) return { entries, problems };
  for (let line = keys[0] + 1; line < lines.length; line += 1) {
    const text = lines[line].trim();
    if (text === '' || text.startsWith('#')) continue;
    if (/^[^\s-]/.test(lines[line])) break; // the next top-level key
    const entry = ITEM.exec(lines[line])?.[2];
    if (entry === FIRST_PARTY) continue;
    const [, name, version] = EXACT.exec(entry ?? '') ?? [];
    if (name) entries.push({ entry, name, version, line });
    else {
      problems.push({
        line,
        message: `cannot accept \`${text}\`. Write an exception as \`- name@x.y.z\`, one exact version per line; only \`${FIRST_PARTY}\` may be a glob`,
      });
    }
  }
  return { entries, problems };
}

/** An npm reader: `published(name)` resolves to `{ version: publish time }`, asking for each package once. */
export function registryReader(fetchImpl = fetch) {
  const cache = new Map();
  const load = async (name) => {
    const response = await fetchImpl(`https://registry.npmjs.org/${name.replace('/', '%2f')}`);
    if (!response.ok) throw new Error(`the npm registry answered ${response.status} for ${name}`);
    return (await response.json()).time;
  };
  return (name) => {
    if (!cache.has(name)) cache.set(name, load(name));
    return cache.get(name);
  };
}

/** The entries whose version the gate now admits by itself. */
export async function findExpired(entries, published, now = Date.now()) {
  const expired = [];
  for (const entry of entries) {
    const time = Date.parse((await published(entry.name))?.[entry.version]);
    if (Number.isNaN(time)) throw new Error(`${entry.entry} is not on the npm registry`);
    if (now >= time + WINDOW * 60_000) expired.push(entry);
  }
  return expired;
}

/** `source` without the lines of `expired`, and without a comment block left with no entry under it. */
export function remove(source, expired) {
  const lines = source.split('\n');
  for (let { line } of expired.toReversed()) {
    lines.splice(line, 1);
    if (/^\s*-\s/.test(lines.slice(line).find((text) => text.trim() !== '') ?? '')) continue;
    while (lines[line - 1].trimStart().startsWith('#')) lines.splice((line -= 1), 1);
  }
  return lines.join('\n');
}

/** A workflow command's value: GitHub decodes these three back. */
export const escape = (text) =>
  text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

export async function main(argv, cwd = '.', published = registryReader()) {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8' })
    .split('\0')
    .filter(isWorkspaceFile);
  let failed = false;
  for (const file of files) {
    const source = readFileSync(path.join(cwd, file), 'utf8');
    const { entries, problems } = read(source);
    for (const { line, message } of problems) {
      console.log(
        `::error title=Release-age exception,file=${escape(file).replaceAll(':', '%3A').replaceAll(',', '%2C')},line=${line + 1}::${escape(`${file}: ${message}.`)}`,
      );
    }
    if (problems.length > 0) failed = true;
    else if (argv.includes('--fix')) {
      const expired = await findExpired(entries, published);
      for (const { entry } of expired) console.log(escape(`${file}: removing ${entry}`));
      if (expired.length > 0) writeFileSync(path.join(cwd, file), remove(source, expired));
    }
  }
  console.log(`Read ${files.length} workspace file(s).`);
  return failed ? 1 : 0;
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  process.exitCode = await main(process.argv.slice(2));
  if (process.exitCode === 0) writeOutputs({ checked: true });
}
