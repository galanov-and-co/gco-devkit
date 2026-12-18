#!/usr/bin/env node
/**
 * Packs the acceptance suite's files into CI entries by their measured seconds (`acceptance/durations.json`).
 *
 *   node scripts/acceptance-shards.mjs run --bound <seconds> [--select '<files>']
 *                                                                 the `acceptance` matrix, of the selected files alone
 *   node scripts/acceptance-shards.mjs structure --bound <seconds>  the structure files' entries alone
 *   node scripts/acceptance-shards.mjs parity --bound <seconds> --install <seconds> --checks <seconds>
 *                                                                   the `acceptance-parity` matrix
 *
 * Prints `{"include":[...]}` for a `fromJSON` matrix: each entry has a `name`, its `lane` and its `files`, a
 * space-separated list of paths relative to the package. Every entry's summed seconds are at or under the bound, except
 * that a file heavier than the bound gets an entry of its own; the entry count is the smallest first-fit-decreasing
 * finds.
 *
 * - `run` packs every acceptance file except the `structure-*` files, which `acceptance-parity` runs, the hosted
 *   files (`HOSTED_FILES`): `run-website-visual` and `run-mobile-hermes-export`, which
 *   `acceptance-hosted` runs, and the local files (`LOCAL_FILES`), which no CI job runs. The lanes never share an
 *   entry: a private-lane entry runs with `GCO_SKIP_SHARED_SCAFFOLDS=1` and so cannot hold a file that reads the
 *   shared scaffolds.
 * - `structure` packs the `structure-*` files, all in the shared lane.
 * - `parity` is `acceptance-parity`'s matrix. Its bound is an entry's whole wall time, and every entry pays `--install`
 *   seconds of setup and install before its own work, so a second entry only buys wall time and always costs an
 *   install. The `checks` entry runs the job's guards (`--checks` seconds) and takes the `structure-*` files that fit
 *   beside them; only what does not fit opens `structure-<n>` entries. Each entry carries `checks`, true on the
 *   `checks` entry alone, which its guard steps run on (gco-devkit#1340).
 *
 * `--select` takes a space-separated list of package-relative acceptance files, the planner's selection
 * (`acceptance/selection.ts`), and packs only those; each must be on disk, and an empty list packs no entry. Without it
 * every file is packed.
 *
 * A file on disk with no measurement weighs its group's median, so a new file still runs; a measured file no longer
 * on disk is dropped. The file list is read from `acceptance/tests/`, never from the durations.
 *
 * Runs under plain `node`: it imports `lanes.ts` through Node's type stripping, which needs no loader.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRIVATE_LANE_FILES } from '../acceptance/harness/lanes.ts';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TESTS_DIR = 'acceptance/tests';
export const DURATIONS_FILE = 'acceptance/durations.json';
export const VISUAL_FILE = `${TESTS_DIR}/run-website-visual.acceptance.test.ts`;
export const HERMES_FILE = `${TESTS_DIR}/run-mobile-hermes-export.acceptance.test.ts`;
/** The files the hosted amd64 job runs; the fleet shards leave them out. */
export const HOSTED_FILES = [VISUAL_FILE, HERMES_FILE];
/**
 * The files no CI job runs: each builds images that reserve 30 GB or more of free disk (`reserveImageFile`), more than
 * a GitHub-hosted runner has free, so a person runs them locally when a change selects them. The planner names them
 * (`acceptance-changes.mjs`). A file leaves this list once it passes on a hosted runner.
 */
export const LOCAL_FILES = [
  `${TESTS_DIR}/run-d1-schema-from-source.acceptance.test.ts`,
  `${TESTS_DIR}/run-dev-image-start.acceptance.test.ts`,
  `${TESTS_DIR}/run-e2e-checks.acceptance.test.ts`,
  `${TESTS_DIR}/run-postgres-database.acceptance.test.ts`,
];
const STRUCTURE_PREFIX = `${TESTS_DIR}/structure-`;

/** Every acceptance file in the package, relative to it, sorted. */
export function suiteFiles(root = PACKAGE_ROOT) {
  return readdirSync(path.join(root, TESTS_DIR))
    .filter((name) => name.endsWith('.acceptance.test.ts'))
    .map((name) => `${TESTS_DIR}/${name}`)
    .sort();
}

/**
 * `{ files: { <path>: seconds } }` from `durations.json`, refusing anything that is not a positive number. An optional
 * `unmeasured: { <path>: <reason> }` marks a figure as an estimate, not a measured duration; each of its paths must
 * have a figure under `files` and a reason. The packer weighs both alike.
 */
export function readDurations(root = PACKAGE_ROOT) {
  const file = path.join(root, DURATIONS_FILE);
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  const files = doc?.files;
  if (files === null || typeof files !== 'object') throw new Error(`${DURATIONS_FILE}: no "files" object`);
  for (const [name, seconds] of Object.entries(files)) {
    if (typeof seconds !== 'number' || !(seconds > 0)) {
      throw new Error(`${DURATIONS_FILE}: ${name} weighs ${JSON.stringify(seconds)}, not a positive number`);
    }
  }
  const unmeasured = doc.unmeasured ?? {};
  if (unmeasured === null || typeof unmeasured !== 'object' || Array.isArray(unmeasured)) {
    throw new Error(`${DURATIONS_FILE}: "unmeasured" is not an object`);
  }
  for (const [name, reason] of Object.entries(unmeasured)) {
    if (!(name in files)) throw new Error(`${DURATIONS_FILE}: ${name} is unmeasured but has no figure under "files"`);
    if (typeof reason !== 'string' || reason.trim() === '') {
      throw new Error(`${DURATIONS_FILE}: ${name} is unmeasured with no reason`);
    }
  }
  return files;
}

/** The median of a non-empty list. */
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Each file with its weight: its measured seconds, or the median of the measured files among `files` when it has none.
 * With no file measured at all, every file weighs 1, so the bound still splits by count.
 */
export function weigh(files, durations) {
  const measured = files.filter((f) => durations[f] !== undefined).map((f) => durations[f]);
  const fallback = measured.length > 0 ? median(measured) : 1;
  return files.map((file) => ({ file, seconds: durations[file] ?? fallback, measured: durations[file] !== undefined }));
}

/**
 * First-fit decreasing under `bound`: heaviest first, each into the first entry it fits, a new entry otherwise. A file
 * heavier than the bound fits no entry and opens its own, which nothing else joins. Ties break by path, so the result
 * is stable. Returns entries heaviest first.
 */
export function pack(weighted, bound) {
  if (!(bound > 0)) throw new Error(`the bound must be a positive number of seconds, not ${bound}`);
  const sorted = [...weighted].sort((a, b) => b.seconds - a.seconds || a.file.localeCompare(b.file));
  const bins = [];
  for (const item of sorted) {
    const bin = item.seconds > bound ? undefined : bins.find((b) => b.seconds + item.seconds <= bound);
    if (bin === undefined) bins.push({ files: [item.file], seconds: item.seconds });
    else {
      bin.files.push(item.file);
      bin.seconds += item.seconds;
    }
  }
  return bins
    .map((b) => ({ files: [...b.files].sort(), seconds: Math.round(b.seconds * 1000) / 1000 }))
    .sort((a, b) => b.seconds - a.seconds || a.files[0].localeCompare(b.files[0]));
}

/** The groups a mode packs: each a lane and its files. */
export function groups(mode, files) {
  const isPrivate = (f) => PRIVATE_LANE_FILES.includes(f);
  if (mode === 'structure') {
    return [{ lane: 'shared', files: files.filter((f) => f.startsWith(STRUCTURE_PREFIX)) }];
  }
  if (mode === 'run') {
    const runFiles = files.filter(
      (f) => !f.startsWith(STRUCTURE_PREFIX) && !HOSTED_FILES.includes(f) && !LOCAL_FILES.includes(f),
    );
    return [
      { lane: 'shared', files: runFiles.filter((f) => !isPrivate(f)) },
      { lane: 'private', files: runFiles.filter(isPrivate) },
    ];
  }
  throw new Error(`unknown mode ${JSON.stringify(mode)}: use "run" or "structure"`);
}

/**
 * The files a full CI run holds: the run mode's groups and the hosted files, sorted. The structure files run in
 * `acceptance-parity`, so a full run is the fleet shards plus `acceptance-hosted`. The local files are not in it: no
 * CI run holds them.
 */
export function fullRunFiles(files) {
  return [...groups('run', files).flatMap((group) => group.files), ...HOSTED_FILES].sort();
}

/** The local files (`LOCAL_FILES`) among `files`, in `files`' order: what a person must run for a selection. */
export function localFiles(files) {
  return files.filter((f) => LOCAL_FILES.includes(f));
}

/**
 * The commands that run the local files among `files` from the repository root, one per lane that holds any, with
 * every capability declared and the live-stack setup timeout CI's acceptance entries set: the e2e file's setup runs
 * past the twenty-minute default on a Docker VM another checkout shares.
 */
export function localRunCommands(files) {
  const local = localFiles(files);
  return ['shared', 'private']
    .map((lane) => [lane, local.filter((f) => PRIVATE_LANE_FILES.includes(f) === (lane === 'private'))])
    .filter(([, laneFiles]) => laneFiles.length > 0)
    .map(
      ([lane, laneFiles]) =>
        `GCO_ACCEPTANCE_LIVE_STACK_TIMEOUT_MINUTES=55 GCO_ACCEPTANCE_CAPS=node,pnpm,go,docker,docker-dind,browsers pnpm -C tools/create-gco-app test:acceptance:${lane} ${laneFiles.join(' ')}`,
    );
}

/** The files the fleet's `acceptance` matrix runs out of `files`: the run mode's groups, both lanes. */
export function fleetFiles(files) {
  return groups('run', files).flatMap((group) => group.files).sort();
}

/**
 * The files of a `--select` value that are on disk, in suite order. Throws on a file the suite does not hold, so a
 * typo or a stale planner output fails the pack instead of dropping a file.
 */
export function parseSelection(value, suite) {
  const listed = value.split(/\s+/).filter((f) => f !== '');
  const unknown = listed.filter((f) => !suite.includes(f));
  if (unknown.length > 0) throw new Error(`--select names files the suite does not hold: ${unknown.join(', ')}`);
  return suite.filter((f) => listed.includes(f));
}

/** The matrix for `mode`: every group packed on its own under `bound`, entries named `<lane>-<n>`. */
export function matrix(mode, bound, files, durations) {
  const include = [];
  for (const group of groups(mode, files)) {
    pack(weigh(group.files, durations), bound).forEach((entry, i) => {
      include.push({ name: `${group.lane}-${i + 1}`, lane: group.lane, files: entry.files.join(' '), seconds: entry.seconds });
    });
  }
  return { include };
}

/**
 * The `acceptance-parity` matrix. `bound` is an entry's wall time in seconds, `install` what every entry pays before
 * its own work, and `checks` the seconds of the guards the `checks` entry runs. First-fit decreasing, as `pack`, but
 * the first bin is the `checks` entry, already holding the guards: a structure file joins the first entry whose
 * `install + load` stays at or under `bound`, and opens a `structure-<n>` entry otherwise. A file whose
 * `install + seconds` alone exceeds `bound` gets an entry of its own. `seconds` is each entry's file seconds.
 */
export function parityMatrix(bound, files, durations, { install, checks }) {
  for (const [name, value] of Object.entries({ bound, install, checks })) {
    if (!(value >= 0) || !Number.isFinite(value)) throw new Error(`the ${name} must be a number of seconds, not ${value}`);
  }
  const room = bound - install;
  if (!(room >= checks)) {
    throw new Error(`the bound ${bound} s leaves no room for the checks entry: install ${install} s + checks ${checks} s`);
  }
  const [structure] = groups('structure', files);
  const sorted = weigh(structure.files, durations).sort((a, b) => b.seconds - a.seconds || a.file.localeCompare(b.file));
  const bins = [{ checks: true, files: [], seconds: 0, load: checks }];
  for (const item of sorted) {
    const bin = item.seconds > room ? undefined : bins.find((b) => b.load + item.seconds <= room);
    if (bin === undefined) bins.push({ checks: false, files: [item.file], seconds: item.seconds, load: item.seconds });
    else {
      bin.files.push(item.file);
      bin.seconds += item.seconds;
      bin.load += item.seconds;
    }
  }
  const [first, ...rest] = bins;
  const entry = (bin, name) => ({
    name,
    checks: bin.checks,
    lane: 'shared',
    files: [...bin.files].sort().join(' '),
    seconds: Math.round(bin.seconds * 1000) / 1000,
  });
  rest.sort((a, b) => b.seconds - a.seconds || a.files[0].localeCompare(b.files[0]));
  return { include: [entry(first, 'checks'), ...rest.map((bin, i) => entry(bin, `structure-${i + 1}`))] };
}

const USAGE =
  "usage: acceptance-shards.mjs run --bound <seconds> [--select '<files>']\n" +
  '       acceptance-shards.mjs structure --bound <seconds>\n' +
  '       acceptance-shards.mjs parity --bound <seconds> --install <seconds> --checks <seconds>';

/**
 * `<mode> --flag <value> ...`: `--bound` always, for `parity` `--install` and `--checks` too, and for `run` an optional
 * `--select '<files>'`. Each flag at most once.
 */
export function parseArgs(argv) {
  const [mode, ...pairs] = argv;
  const wanted = mode === 'parity' ? ['--bound', '--install', '--checks'] : ['--bound'];
  const optional = mode === 'run' ? ['--select'] : [];
  const values = {};
  for (let i = 0; i < pairs.length; i += 2) {
    const [flag, value] = [pairs[i], pairs[i + 1]];
    if (![...wanted, ...optional].includes(flag) || value === undefined || flag in values) throw new Error(USAGE);
    values[flag] = flag === '--select' ? value : Number(value);
  }
  if (wanted.some((flag) => !(flag in values))) throw new Error(USAGE);
  return {
    mode,
    bound: values['--bound'],
    install: values['--install'],
    checks: values['--checks'],
    select: values['--select'],
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { mode, bound, install, checks, select } = parseArgs(process.argv.slice(2));
    const suite = suiteFiles();
    const files = select === undefined ? suite : parseSelection(select, suite);
    const durations = readDurations();
    const result =
      mode === 'parity' ? parityMatrix(bound, files, durations, { install, checks }) : matrix(mode, bound, files, durations);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (err) {
    process.stderr.write(`acceptance-shards: ${err.message}\n`);
    process.exit(1);
  }
}
