/**
 * Resolve one tool's EXACT version from a pnpm lockfile, and print it as an
 * `npx`-ready `<tool>@<version>` spec.
 *
 * WHY THIS EXISTS. `deploy-workers` deploys a PREBUILT artifact and installs
 * nothing (see that action's own notes for why an install is not available to
 * it). Before this script, the wrangler it ran was a hand-typed literal in the
 * composite: a number nobody could verify against the repository being
 * deployed, kept current by a bespoke Renovate regex and a `<5` cap that
 * existed only because the number was unverifiable. This resolves the version
 * FROM the consuming repository's own lockfile instead, at the commit being
 * deployed, so the deploy runs the version that repository pins.
 *
 * WHY THE LOCKFILE AND NOT `package.json`. In a pnpm-catalog workspace the
 * declared specifier is the literal string `catalog:` — the same string that
 * broke the deploy this replaced (gco-devkit#352). The lockfile is the only
 * file in the checkout carrying a resolved version.
 *
 * WHY pnpm'S OWN READER. `pnpm-lock.yaml` is YAML, but its importer/version
 * encoding is pnpm's, not YAML's: v9 writes peer-suffixed versions
 * (`4.119.0(@cloudflare/workers-types@5.20260804.1)`), and the file format is
 * versioned. `@pnpm/lockfile.fs` is the reader pnpm itself uses, so it tracks
 * every format change by construction. A hand-rolled YAML walk would be a
 * second, private parser for a format we do not own.
 *
 * THE READER IS NEVER INSTALLED INTO THE CHECKOUT. `action.yml` copies this
 * script and its committed manifest/lockfile into `$RUNNER_TEMP` and installs
 * there. Installing it into the workspace would put an `npm install` back
 * inside a `catalog:` workspace, which is the original defect.
 *
 * FAILURE IS LOUD AND NEVER GUESSED. Every unresolvable case throws, naming the
 * tool and the importer. A fallback — "wrangler@4", the previous literal,
 * `latest` — would deploy production with a version nobody chose, which is
 * exactly the failure mode this replaces. `packages/iam` in gco-iam declares no
 * wrangler at all; asking for it there must fail the deploy, not invent one.
 *
 * INPUTS COME FROM THE ENVIRONMENT, not argv: the values are workflow inputs,
 * and every other `run:` block in this repo passes those through `env:` rather
 * than interpolating them into a shell word.
 *
 *   WORKSPACE_ROOT — directory holding `pnpm-lock.yaml` (the repo checkout root)
 *   IMPORTER       — workspace-root-relative path of the package, `.` for the root
 *   TOOL           — package name, e.g. `wrangler`
 *
 * Prints `<TOOL>@<exact>` on stdout. Nothing else goes to stdout: the caller
 * captures it whole.
 */

import { readWantedLockfile } from '@pnpm/lockfile.fs';

/** Read a required input, or throw naming the variable. */
function required(name) {
  const value = process.env[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`resolve-locked-tool: ${name} is required and was empty`);
  }
  return value.trim();
}

/**
 * pnpm keys importers by POSIX path relative to the workspace root, with the
 * root itself as `.` and no leading `./` or trailing slash on the rest. A
 * caller's `service-path` is written for `working-directory:`, where all three
 * spellings work — so normalise rather than miss the importer over a slash.
 */
function normaliseImporter(raw) {
  const trimmed = raw.replace(/^\.\//, '').replace(/\/+$/, '');
  return trimmed === '' || trimmed === '.' ? '.' : trimmed;
}

/**
 * An EXACT semver, which is the only thing worth handing to `npx`.
 *
 * A lockfile entry can hold things that are not versions at all — `link:../x`
 * for a workspace link, a `file:`/`https:` tarball, a git URL. Those resolve to
 * something on the machine that ran `pnpm install`, not to a published package,
 * so `npx <tool>@link:../x` is not a deploy, it is a confusing crash. Refuse
 * them here, where the message can say what was found.
 */
const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const workspaceRoot = required('WORKSPACE_ROOT');
const importerPath = normaliseImporter(required('IMPORTER'));
const tool = required('TOOL');

/**
 * The ONLY lockfile format this reader is being asked to understand.
 *
 * `readWantedLockfile` applies its v9+ conversion UNCONDITIONALLY unless it is
 * told which versions are wanted: in `@pnpm/lockfile.fs/lib/read.js`,
 * `isCompatibleLockfileVersion` accepts any lockfile when `wantedVersions` is
 * empty. Without it `ignoreIncompatible: false` is dead config — the branch
 * that reads it, right after that check, is unreachable — and an older lockfile
 * is converted by a converter that was not written for it, silently.
 *
 * That is not theoretical, and the failure is the bad kind — loud but FALSE.
 * Measured against hand-written fixtures with this reader at 1100.2.4:
 *
 *   lockfileVersion 5.4  (flat `specifiers:` map, `_`-joined peers)
 *     -> importers.frontend === { specifiers: {}, devDependencies: {} }
 *     -> this script would report "importer 'frontend' declares no 'wrangler'"
 *        while the entry is sitting right there in the file, and send whoever
 *        read that message off to add a dependency that already exists.
 *   lockfileVersion '99.0' (a format that does not exist)
 *     -> parsed best-effort, returns 4.119.0, no warning at all.
 *   lockfileVersion '6.0'
 *     -> resolves CORRECTLY. v6 already uses the nested `specifier`/`version`
 *        importer shape, so the v9 converter happens to fit. That is a shape
 *        coincidence, not a contract, and it is exactly why the guard is a
 *        version assertion rather than a shape probe.
 *
 * With `wantedVersions` passed, the reader's own compatibility check runs and
 * `ignoreIncompatible: false` makes it THROW `ERR_PNPM_LOCKFILE_BREAKING_CHANGE`
 * on 5.4, 6.0 and 99.0 alike — measured. The catch below only replaces pnpm's
 * generic message with one naming the tool, the importer and the version found.
 *
 * Every GCO consumer is on pnpm 11 or 12, and both write `9.0`. Raise this — and re-run
 * the fixtures in `devkit-locked-tool-resolution.unit.test.ts` — when pnpm's
 * lockfile format moves, rather than letting a converted-by-accident read
 * decide a production deploy.
 */
const WANTED_LOCKFILE_VERSIONS = ['9.0'];

let lockfile;
try {
  lockfile = await readWantedLockfile(workspaceRoot, {
    ignoreIncompatible: false,
    wantedVersions: WANTED_LOCKFILE_VERSIONS,
  });
} catch (cause) {
  // Re-read WITHOUT the version constraint purely to report what was found;
  // this path is already failing, so the second read costs nothing that matters.
  let found = '(unreadable)';
  try {
    const raw = await readWantedLockfile(workspaceRoot, { ignoreIncompatible: true });
    found = String(raw?.lockfileVersion ?? '(none)');
  } catch {
    /* keep the placeholder — the original error below is the real diagnosis */
  }
  throw new Error(
    `resolve-locked-tool: ${workspaceRoot}/pnpm-lock.yaml is lockfileVersion ${found}, and this ` +
      `action reads ${WANTED_LOCKFILE_VERSIONS.join(', ')} only, so '${tool}' for importer ` +
      `'${importerPath}' was not resolved. Reading an older format through the v9 converter ` +
      `reports a declared dependency as ABSENT rather than failing, so it is refused instead. ` +
      `Run pnpm 11 in that repository, or raise WANTED_LOCKFILE_VERSIONS here once the new ` +
      `format is proved against the fixtures. (${cause instanceof Error ? cause.message : String(cause)})`,
  );
}

if (lockfile === null) {
  throw new Error(
    `resolve-locked-tool: no pnpm-lock.yaml under ${workspaceRoot}, so the version of ` +
      `'${tool}' for importer '${importerPath}' cannot be resolved. This action reads the ` +
      `CONSUMING repository's lockfile: the job must check the repository out before ` +
      `calling it, and must not use a sparse checkout that omits the lockfile.`,
  );
}

const importers = lockfile.importers ?? {};
const importer = importers[importerPath];
if (importer === undefined) {
  throw new Error(
    `resolve-locked-tool: '${importerPath}' is not a workspace importer in ` +
      `${workspaceRoot}/pnpm-lock.yaml, so '${tool}' cannot be resolved for it. ` +
      `Importers present: ${Object.keys(importers).sort().join(', ') || '(none)'}.`,
  );
}

// devDependencies first: a build/deploy tool is a devDependency in every
// scaffolded manifest. The other two fields are read so a project that declares
// it differently still resolves rather than failing on a technicality.
const resolved =
  importer.devDependencies?.[tool] ??
  importer.dependencies?.[tool] ??
  importer.optionalDependencies?.[tool];

if (resolved === undefined) {
  throw new Error(
    `resolve-locked-tool: importer '${importerPath}' declares no '${tool}' in ` +
      `${workspaceRoot}/pnpm-lock.yaml (dependencies, devDependencies or ` +
      `optionalDependencies). Add '${tool}' to that package, or point this action at the ` +
      `importer that declares it — it will never fall back to a guessed version.`,
  );
}

// pnpm v9+ suffixes a version with the peers it was resolved against —
// `4.119.0(@cloudflare/workers-types@5.20260804.1)`. The npm registry knows
// only the part before the parenthesis.
const version = String(resolved).split('(')[0];

if (!EXACT_SEMVER.test(version)) {
  throw new Error(
    `resolve-locked-tool: importer '${importerPath}' resolves '${tool}' to ` +
      `'${String(resolved)}', which is not an exact published version. A link, a local ` +
      `tarball or a git dependency cannot be fetched by '<tool>@<version>' on a runner.`,
  );
}

process.stdout.write(`${tool}@${version}\n`);
