#!/usr/bin/env node
/**
 * The expo-doctor semantics canary.
 *
 * WHAT IT WATCHES, AND WHY IT IS THE ONLY THING WATCHING IT. `expo-doctor`'s
 * check "Check that packages match versions required by installed Expo SDK" is
 * the single mechanism this portfolio relies on to notice that a native pin has
 * drifted off the SDK's own `bundledNativeModules.json`. Its semantics are
 * UNSTABLE across releases — which checks run, what they grade, and whether a
 * mismatch is an error or a warning have all moved — and that instability is
 * recorded as D2 in the plan's decisions log. The sole compensation on record was
 * a MANUAL mutate-restore inside `node_modules`, verified by sha256, run once by
 * hand. A control that runs once is not a control.
 *
 * WHAT IT ASSERTS, IN ORDER. Against an already-scaffolded, already-installed
 * project:
 *
 *   1. the doctor exits 0 on the unmutated tree           — the control
 *   2. one installed blessed package's `package.json` is mutated to a version
 *      `bundledNativeModules.json` does not bless
 *   3. the doctor exits NON-ZERO and NAMES that package   — the semantics hold
 *   4. the file is restored and its sha256 re-asserted    — no residue
 *   5. the doctor exits 0 again                           — the tree is as found
 *
 * Step 3 is the whole point: an `expo-doctor` release that stops grading this,
 * downgrades it to a warning, or renames the check away turns green — and every
 * downstream gate that trusts it goes quiet at the same instant, with nothing to
 * say so. This script goes RED instead.
 *
 * THE SHA256 IS NOT CEREMONY. `security-scanning.md` §1: "Commit the state under
 * test before mutating anything to prove a gate, or mutate a scratch copy", and
 * "verify by inspection after the revert as well as after the mutation — a proof
 * that checks one direction cannot see this". The mutation happens inside
 * `node_modules`, which no `git checkout` restores, so the ONLY evidence the tree
 * is as it was found is a byte-level one. A restore that silently failed would
 * leave a mutated dependency behind for every later step in the same job.
 *
 * OFFLINE AND PINNED, BOTH DELIBERATE.
 *   - `EXPO_OFFLINE=1` — without it the doctor reaches the network, and a
 *     network-dependent canary reports "the semantics changed" on every registry
 *     blip. It is also the mode CI runs the doctor in.
 *   - the version is PINNED below and nowhere else. `pnpm dlx expo-doctor` floats
 *     to whatever is newest, which makes a canary for release-to-release drift
 *     itself drift release to release — it would change what it measures on the
 *     same commit. `configs/renovate/default.json` carries a customManager for
 *     this exact literal, so the pin is visible to Renovate rather than frozen
 *     out of sight (`security-scanning.md` §2).
 *
 * EXIT CODES — the 0/1/2 contract `security-scanning.md` §1 requires.
 *   0  the semantics hold
 *   1  the semantics have CHANGED — read the output; do not silence this
 *   2  the canary DID NOT RUN (no project, no install, no blessed package…)
 *
 * Usage:
 *   node scripts/expo-doctor-canary.mjs --project <scaffolded-project-root>
 *
 * `--project` is required and must point at a project that has already been
 * scaffolded AND installed. Scaffolding is not this script's job: it is minutes
 * of work with its own failure modes, and folding it in would make every one of
 * them read as "the doctor's semantics changed".
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';

/**
 * The pinned doctor. Renovate tracks this literal through the
 * `expo-doctor pin in the semantics canary` customManager in
 * `configs/renovate/default.json`; change it there and here together, never one
 * alone. NOT EXPORTED, and deliberately: batch 4's `gco-mobile-ci.yml` pin is a
 * SECOND literal that the same customManager tracks by pattern, not an import —
 * a `gco-*.yml` cannot import from this package at all, and a re-export would
 * invite somebody to try.
 */
const EXPO_DOCTOR_VERSION = '1.21.9';

/** A mutation no `bundledNativeModules.json` can bless, at any SDK. */
const IMPOSSIBLE_VERSION = '999.0.0';

class DidNotRun extends Error {}

function say(message) {
  process.stdout.write(`${message}\n`);
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function parseArgs(argv) {
  const project = argv[argv.indexOf('--project') + 1];
  if (!argv.includes('--project') || project === undefined || project.startsWith('--')) {
    throw new DidNotRun(
      'usage: node scripts/expo-doctor-canary.mjs --project <scaffolded-project-root>',
    );
  }
  return { project: path.resolve(project) };
}

/**
 * The project's one mobile importer.
 *
 * A project with none is not a failure of this canary — it is a project the
 * canary has nothing to say about — but it is still a could-not-run, because a
 * caller that scaffolded the wrong shape must not read silence as a pass.
 */
function findMobileDir(project) {
  const mobileRoot = path.join(project, 'mobile');
  if (!existsSync(mobileRoot)) {
    throw new DidNotRun(`${project} has no mobile/ directory — nothing to run the doctor against.`);
  }
  const apps = readdirSync(mobileRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(mobileRoot, entry.name))
    .filter((dir) => existsSync(path.join(dir, 'package.json')));
  if (apps.length !== 1) {
    throw new DidNotRun(
      `expected exactly one mobile importer under ${mobileRoot}, found ${String(apps.length)}.`,
    );
  }
  return apps[0];
}

/**
 * Node's `node_modules` walk upward from `fromDir`, BOUNDED AT `projectRoot`.
 *
 * The bound is not tidiness. This walk picks the file the canary then MUTATES,
 * and an unbounded one does not stop at the scaffold: run from a temp dir nested
 * anywhere inside a checkout, it will happily resolve `expo` out of an ancestor's
 * `node_modules` and the canary will rewrite a package manifest in a tree nobody
 * asked it to touch. Under CI that ancestor is the devkit checkout itself.
 *
 * Stops after checking `projectRoot` — which must be checked, since a pnpm
 * workspace hoists to exactly there — and never one directory above it.
 */
function resolvePackageJson(name, fromDir, projectRoot) {
  const inside = path.relative(projectRoot, fromDir);
  if (inside.startsWith('..') || path.isAbsolute(inside)) {
    throw new DidNotRun(
      `${fromDir} is not inside ${projectRoot}; refusing to resolve — and later mutate — ` +
        'a manifest outside the project under test.',
    );
  }

  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name, 'package.json');
    if (existsSync(candidate)) return candidate;
    // The boundary. `path.dirname('/')` is `/`, so the second guard is only a
    // belt for a projectRoot that is somehow not an ancestor after all.
    if (dir === projectRoot) return null;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * A last check before anything is written: the file the canary is about to
 * mutate must REALLY live inside the project. pnpm links `node_modules/<name>`
 * into a store, so the path that passed the walk above can still point somewhere
 * else once the symlinks are followed.
 */
function assertInsideProject(manifest, projectRoot) {
  const real = realpathSync(manifest);
  const root = realpathSync(projectRoot);
  const inside = path.relative(root, real);
  if (inside.startsWith('..') || path.isAbsolute(inside)) {
    throw new DidNotRun(
      `${manifest} resolves to ${real}, which is outside ${root}. The canary mutates the file ` +
        'it picks, so it will not pick one it cannot also guarantee it is restoring.',
    );
  }
  return manifest;
}

/**
 * The package to mutate: installed, blessed by the pinned SDK, and chosen
 * DETERMINISTICALLY so two runs on the same tree mutate the same file.
 *
 * It must be blessed — the check under test grades the blessed set, so mutating
 * anything else would prove nothing and read as "the semantics changed" the
 * first time the tree shifted.
 */
function pickSubject(mobileDir, projectRoot) {
  const expoPkgPath = resolvePackageJson('expo', mobileDir, projectRoot);
  if (expoPkgPath === null) {
    throw new DidNotRun(
      `\`expo\` is not installed under ${mobileDir} — run \`pnpm install\` before the canary.`,
    );
  }
  const bundledPath = path.join(path.dirname(expoPkgPath), 'bundledNativeModules.json');
  if (!existsSync(bundledPath)) {
    throw new DidNotRun(`no bundledNativeModules.json beside ${expoPkgPath}.`);
  }
  const blessed = Object.keys(readJson(bundledPath)).sort();
  for (const name of blessed) {
    const manifest = resolvePackageJson(name, mobileDir, projectRoot);
    if (manifest === null) continue;
    assertInsideProject(manifest, projectRoot);
    return { name, manifest, expoVersion: readJson(expoPkgPath).version };
  }
  throw new DidNotRun(
    `none of the ${String(blessed.length)} packages expo blesses is installed under ${mobileDir} ` +
      '— the doctor has nothing to grade and the canary cannot mutate anything.',
  );
}

/** One `expo-doctor` run. Returns its exit status and combined output. */
function runDoctor(mobileDir) {
  const result = spawnSync(
    'pnpm',
    ['dlx', `expo-doctor@${EXPO_DOCTOR_VERSION}`],
    {
      cwd: mobileDir,
      encoding: 'utf8',
      env: { ...process.env, EXPO_OFFLINE: '1', CI: '1' },
      // A doctor that hangs is a doctor that never reports; 10 minutes is far
      // over a cold `dlx` fetch and far under a CI job timeout.
      timeout: 600_000,
    },
  );
  if (result.error !== undefined) {
    throw new DidNotRun(`could not run expo-doctor: ${result.error.message}`);
  }
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function main() {
  const { project } = parseArgs(process.argv.slice(2));
  const mobileDir = findMobileDir(project);
  const subject = pickSubject(mobileDir, project);

  say(`canary: expo@${subject.expoVersion} in ${mobileDir}`);
  say(`canary: subject ${subject.name} (${path.relative(project, subject.manifest)})`);
  say(`canary: doctor pinned at expo-doctor@${EXPO_DOCTOR_VERSION}, EXPO_OFFLINE=1`);

  const originalBytes = readFileSync(subject.manifest);
  const originalHash = sha256(subject.manifest);

  // [1] The control. Without it a doctor that fails for an unrelated reason
  //     would satisfy [3] and the canary would report green semantics over a
  //     broken tree.
  const control = runDoctor(mobileDir);
  if (control.status !== 0) {
    say(control.output);
    throw new DidNotRun(
      `the doctor exits ${String(control.status)} on the UNMUTATED tree, so the canary has no ` +
        'baseline. Fix the tree first — this is not a semantics change.',
    );
  }
  say('canary: [1] control — doctor exits 0 on the unmutated tree');

  let mutated = false;
  let verdict = 0;
  try {
    // [2] Mutate.
    const manifest = readJson(subject.manifest);
    manifest.version = IMPOSSIBLE_VERSION;
    writeFileSync(subject.manifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    mutated = true;
    say(`canary: [2] mutated ${subject.name} to ${IMPOSSIBLE_VERSION}`);

    // [3] The assertion the canary exists for.
    const probe = runDoctor(mobileDir);
    if (probe.status === 0) {
      say(probe.output);
      say(
        `canary: FAILED — expo-doctor@${EXPO_DOCTOR_VERSION} exits 0 with ${subject.name} at ` +
          `${IMPOSSIBLE_VERSION}, which expo@${subject.expoVersion} does not bless. The check ` +
          'that grades installed versions against the SDK no longer fails on a drifted native. ' +
          'Every gate downstream of it is now vacuous.',
      );
      verdict = 1;
    } else if (!probe.output.includes(subject.name)) {
      say(probe.output);
      say(
        `canary: FAILED — the doctor exits ${String(probe.status)} but never names ` +
          `${subject.name}. A non-zero exit that does not identify the drifted package is not ` +
          'the signal CI reads; the check may have been renamed or replaced.',
      );
      verdict = 1;
    } else {
      say(`canary: [3] doctor exits ${String(probe.status)} and names ${subject.name}`);
    }
  } finally {
    if (mutated) {
      writeFileSync(subject.manifest, originalBytes);
      const restoredHash = sha256(subject.manifest);
      if (restoredHash !== originalHash) {
        say(
          `canary: DID NOT RUN CLEANLY — ${subject.manifest} did not restore ` +
            `(${originalHash} -> ${restoredHash}). The tree is NOT as it was found.`,
        );
        process.exit(2);
      }
      say('canary: [4] restored, sha256 re-asserted');
    }
  }

  if (verdict !== 0) process.exit(verdict);

  // [5] The tree is as found, and the doctor agrees.
  const after = runDoctor(mobileDir);
  if (after.status !== 0) {
    say(after.output);
    throw new DidNotRun(
      `the doctor exits ${String(after.status)} AFTER the restore, so the mutation left residue ` +
        'the sha256 could not see. Do not trust this tree.',
    );
  }
  say('canary: [5] doctor exits 0 after the restore');
  say('canary: OK — expo-doctor still fails on a native the pinned SDK does not bless');
}

try {
  main();
} catch (error) {
  if (error instanceof DidNotRun) {
    process.stderr.write(`expo-doctor-canary: DID NOT RUN — ${error.message}\n`);
    process.exit(2);
  }
  // EVERY other throw is also a could-not-run, and it must not be allowed to
  // exit 1. In this canary's contract 1 means "the semantics CHANGED" — the one
  // signal that says an expo-doctor release stopped grading native drift. A
  // rethrow here exits 1 by Node's default, so an ENOENT, a JSON parse error or
  // a typo in this file would raise that alarm and send someone hunting an
  // upstream regression that never happened. `security-scanning.md` §1: 0 pass,
  // 1 fail, 2 COULD NOT RUN. The stack still prints; only the code changes.
  process.stderr.write(
    'expo-doctor-canary: DID NOT RUN — unexpected error, which is a could-not-run and NOT a ' +
      'semantics change:\n' +
      (error instanceof Error ? (error.stack ?? error.message) : String(error)) +
      '\n',
  );
  process.exit(2);
}
