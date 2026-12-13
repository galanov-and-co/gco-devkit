#!/usr/bin/env node
/**
 * Release-age exceptions check (tech-stack.md §4). Every third-party `minimumReleaseAgeExclude` entry in a pnpm
 * workspace file must pin exact versions, and it expires on its own: once the newest of its versions is older than
 * that file's `minimumReleaseAge`, the gate admits the version unaided and the entry must go. The expiry is read from
 * the npm registry's publish time, so no date is written anywhere. The first-party scope glob stays exempt.
 *
 * Plain Node, no install: `--all` reads every repository the org App token reaches, `--local <repo>` reads this
 * checkout's tracked workspace files.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { escapeValue, githubReader, readAll } from './deferred-updates.mjs';

export const FIRST_PARTY = '@galanov-and-co/*';
const REGISTRY = 'https://registry.npmjs.org';
/** pnpm 11's own window when a workspace file declares none, in minutes. */
export const PNPM_DEFAULT_AGE = 1440;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ENTRY = /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)@(.+)$/;

/** Workspace files that configure a real install: fixtures are test data. */
export function isWorkspaceFile(file) {
  return path.posix.basename(file) === 'pnpm-workspace.yaml' && !file.split('/').includes('fixtures');
}

/** A scalar with its quotes and trailing comment removed, or null when it does not read as one. */
function scalar(text) {
  const value = text.trim();
  const quoted = /^(['"])(.*)\1(?:\s+#.*)?$/.exec(value);
  if (quoted) return quoted[2];
  if (/^['"]/.test(value)) return null;
  return value.replace(/(?:^|\s+)#.*$/, '').trim();
}

/**
 * Read `minimumReleaseAge` and the `minimumReleaseAgeExclude` block from a workspace file. Returns
 * `{ age, entries }`, or `{ problem }` when the file cannot be read the way pnpm reads it.
 */
export function readWorkspace(source) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  // A top-level key, bare or quoted, and the rest of its line.
  const keyLines = (key) =>
    lines.flatMap((line, index) => {
      const match = new RegExp(`^(["']?)${key}\\1:(.*)$`).exec(line);
      return match ? [{ index, rest: match[2] }] : [];
    });
  const ageLines = keyLines('minimumReleaseAge');
  const excludeLines = keyLines('minimumReleaseAgeExclude');
  if (ageLines.length > 1 || excludeLines.length > 1) return { problem: 'duplicate release-age keys' };
  let age = PNPM_DEFAULT_AGE;
  if (ageLines.length === 1) {
    const raw = scalar(ageLines[0].rest);
    if (raw === null || !/^\d+$/.test(raw)) return { problem: 'minimumReleaseAge is not integer minutes' };
    age = Number(raw);
  }
  const entries = [];
  if (excludeLines.length === 1) {
    const { index: start, rest } = excludeLines[0];
    const inline = scalar(rest);
    if (inline === '[]') return { age, entries };
    if (inline !== '') return { problem: 'minimumReleaseAgeExclude is not in block form' };
    for (const line of lines.slice(start + 1)) {
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      // YAML lets a block sequence sit at its key's own column, so a `- ` at column 0 is still an item.
      if (!/^\s/.test(line) && !/^-(?:\s|$)/.test(line)) break;
      const item = /^\s*-\s+(.*)$/.exec(line);
      const entry = item ? scalar(item[1]) : null;
      if (!entry) return { problem: `cannot read minimumReleaseAgeExclude line: ${line.trim()}` };
      entries.push(entry);
    }
  }
  return { age, entries };
}

/** `{ name, versions }` for an exact entry, or null when the entry is a name, glob or range. */
export function parseEntry(entry) {
  const match = ENTRY.exec(entry);
  if (!match) return null;
  const versions = match[2].split('||').map((version) => version.trim());
  if (!versions.every((version) => SEMVER.test(version))) return null;
  return { name: match[1], versions: versions.map((version) => version.replace(/\+.*$/, '')) };
}

/** Fetch publish times per package name, once each. */
export function registryReader(fetchImpl = fetch) {
  const cache = new Map();
  return async function published(name) {
    if (!cache.has(name)) {
      cache.set(
        name,
        (async () => {
          const response = await fetchImpl(`${REGISTRY}/${name.replace('/', '%2f')}`, {
            headers: { accept: 'application/json' },
          });
          if (response.status === 404) return null;
          if (!response.ok) throw new Error(`npm registry answered ${response.status} for ${name}`);
          return (await response.json()).time ?? {};
        })(),
      );
    }
    return cache.get(name);
  };
}

/**
 * Grade the files: `files` is `[{ repo, label, source }]`. Returns `{ errors, notes, checked }`; `checked` counts the
 * third-party entries graded. With `org`, a matured entry's error links the open issues that name it in its
 * repository, where its removal is tracked when it cannot go at once.
 */
export async function check({ files, published, org, now = Date.now() }) {
  const errors = [];
  const notes = [];
  let checked = 0;
  for (const { repo, label, source } of files) {
    const read = readWorkspace(source);
    if (read.problem) {
      errors.push(`${label}: ${read.problem}; this check reads the file the way pnpm does and could not.`);
      continue;
    }
    for (const entry of read.entries) {
      if (entry === FIRST_PARTY) continue;
      checked += 1;
      const exact = parseEntry(entry);
      if (!exact) {
        errors.push(
          `${label}: \`${entry}\` is not an exact version. Pin each third-party exception as name@x.y.z (several as name@x.y.z || a.b.c); only ${FIRST_PARTY} is a glob.`,
        );
        continue;
      }
      const times = await published(exact.name);
      const missing = exact.versions.filter((version) => !times?.[version]);
      if (missing.length > 0) {
        errors.push(`${label}: \`${entry}\`: ${exact.name}@${missing.join(', ')} is not on the npm registry.`);
        continue;
      }
      const newest = Math.max(...exact.versions.map((version) => Date.parse(times[version])));
      const expires = newest + read.age * 60_000;
      const when = new Date(expires).toISOString();
      if (now >= expires) {
        const tracked = org
          ? ` Open issues naming it: https://github.com/${org}/${repo}/issues?q=${encodeURIComponent(`is:open "${entry}"`)}`
          : '';
        errors.push(
          `${label}: \`${entry}\` matured on ${when} (publish time plus ${read.age} minutes). The gate admits it now: delete the entry.${tracked}`,
        );
      } else {
        notes.push(`${label}: \`${entry}\` expires ${when}.`);
      }
    }
  }
  return { errors, notes, checked };
}

async function remoteFiles(get, org, repo) {
  const tree = await get(`/repos/${org}/${repo}/git/trees/HEAD?recursive=1`);
  if (tree.status === 409) return []; // an empty repository: nothing to read. A 404 is a repository the token cannot read.
  if (tree.status !== 200) throw new Error(`cannot list ${org}/${repo}: HTTP ${tree.status}`);
  if (tree.body.truncated) throw new Error(`the file tree of ${org}/${repo} is truncated`);
  const files = [];
  for (const { path: file } of tree.body.tree.filter((item) => item.type === 'blob' && isWorkspaceFile(item.path))) {
    const blob = await get(`/repos/${org}/${repo}/contents/${file.split('/').map(encodeURIComponent).join('/')}`);
    if (blob.status !== 200) throw new Error(`cannot read ${org}/${repo}/${file}: HTTP ${blob.status}`);
    files.push({ repo, label: `${repo}/${file}`, source: Buffer.from(blob.body.content, 'base64').toString('utf8') });
  }
  return files;
}

function localFiles(repo, cwd) {
  return execFileSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8' })
    .split('\0')
    .filter(isWorkspaceFile)
    .map((file) => ({ repo, label: `${repo}/${file}`, source: readFileSync(path.join(cwd, file), 'utf8') }));
}

export async function main(argv, env, get = env.GH_TOKEN ? githubReader(env.GH_TOKEN) : undefined, cwd = '.', published = registryReader()) {
  const all = argv.includes('--all');
  const localIndex = argv.indexOf('--local');
  const local = localIndex >= 0 ? argv[localIndex + 1] : undefined;
  if (all === Boolean(local) || (all && (!get || !env.ORG))) {
    console.log('::error::usage: release-age-exceptions.mjs --all (with GH_TOKEN and ORG set) | --local <repo>');
    return 2;
  }
  const files = [];
  if (local) {
    files.push(...localFiles(local, cwd));
  } else {
    // Filter after paging: readAll stops on a short page, so the page itself must be whole.
    const installed = await readAll(get, '/installation/repositories', (body) => body?.repositories ?? []);
    const names = installed.filter((repo) => !repo.archived).map((repo) => repo.name);
    for (const name of names.sort()) files.push(...(await remoteFiles(get, env.ORG, name)));
  }
  // Every org repository with a pnpm install has a workspace file, gco-devkit's own first: a run that read none read
  // nothing, whatever it would report.
  if (all && !files.some((file) => file.label === 'gco-devkit/pnpm-workspace.yaml')) {
    throw new Error('read no gco-devkit/pnpm-workspace.yaml: the token reached no repositories, or not gco-devkit');
  }
  const { errors, notes, checked } = await check({ files, published, org: env.ORG });
  for (const note of notes) console.log(escapeValue(note));
  for (const error of errors) console.log(`::error title=Release-age exception::${escapeValue(error)}`);
  console.log(
    `Checked ${checked} third-party release-age exception(s) in ${files.length} workspace file(s): ${errors.length} problem(s).`,
  );
  return errors.length > 0 ? 1 : 0;
}

const invoked = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invoked) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (error) => {
      console.log(`::error title=Release-age exception::check did not run: ${escapeValue(error.message)}`);
      process.exit(2);
    },
  );
}
