/**
 * run — the website mode switch keeps the project's Worker names
 * (gco-devkit#229).
 *
 * `pnpm mode:static` writes `wrangler.toml` and `pnpm mode:ssr` writes `cloudflare.config.ts`, each from its mode
 * template, and deletes the other mode's file. Before it writes anything it compares the Worker names of each config
 * file the website has with the ones the next file would deploy, and refuses a change unless `--retarget-workers` is
 * passed. wrangler reads a `wrangler.toml`; `@cloudflare/config`'s loader, from the `cf` SSR mode installs, reads a
 * `cloudflare.config.ts` (a website without `cf` reads the next one through a stand-in that validates nothing, so a
 * template only `@cloudflare/config` would reject is a unit case, `parity/config-switch.unit.test.ts`). These rows run
 * that preflight in the real tool, on `withMutatedCopy` copies of the shared `fullMultiStack` scaffold's
 * `website/main` (the shared scaffold itself is never touched):
 *
 *  | row    | what                                                  |
 *  |--------|-------------------------------------------------------|
 *  | fresh  | no config file: no preflight output, and a website    |
 *  |        | without wrangler still switches (it is not loaded)    |
 *  | (i)    | pinned names, SSR to static and static to SSR:        |
 *  |        | refused whole, tree byte-identical                    |
 *  | (ii)   | the flag, after pnpm's `--`, retargets to the derived |
 *  |        | names                                                 |
 *  | (iii)  | from green, a `package.json` rename is refused        |
 *  | (iv)   | an env only in the current file: refused, then moved  |
 *  | (v)    | a `[vars]` key only wrangler.toml has is warned of;   |
 *  |        | SSR's deploy scripts run `cf deploy --prebuilt`,      |
 *  |        | static's `wrangler deploy --env`                      |
 *  | (vi)   | an env only in the static template passes and is     |
 *  |        | written                                               |
 *  | (vii)  | the reader rejects the current file: refused, or      |
 *  |        | overwritten with the flag                             |
 *  | (viii) | wrangler rejects the rendered template, flag or not,  |
 *  |        | and also when the current file is rejected too        |
 *  | (ix)   | unparseable `package.json`, missing template          |
 *  | (x)    | wrangler not installed for the website               |
 *  | (xi)   | both modes' configs pass `gco-doctor --rule deploy`;  |
 *  |        | a published workers.dev host fails it, in each mode   |
 *  | (xii)  | website code importing `cloudflare:workers`: a switch |
 *  |        | to static is refused, flag or not, tree byte-identical|
 *  | (xiii) | the catalog lacks a package SSR mode installs: the    |
 *  |        | switch fails, tree byte-identical; `add website` then |
 *  |        | writes it; the website it made switches, and passes   |
 *  |        | lint:all in both modes                                |
 *
 * Every switch leaves exactly one config file. A `cloudflare.config.ts` answers only for the `development`, `staging`
 * and `production` modes, so the static env kept across a switch in the earlier `wrangler.toml`-only form of (v) has
 * no SSR counterpart: (iv) shows it refused and then dropped.
 *
 * A wrangler that answers wrongly stays at unit level
 * (`wrangler-worker-names.unit.test.ts`, case (k)): no wrongly-answering
 * wrangler can be installed in a copy without a test hook. The two-website
 * static → SSR → static round-trip in `run-i18n-website-runtime` is the
 * positive case on derived names.
 *
 * Every refusal is compared whole against stderr, with pnpm's `$ <command>`
 * echo removed. "Byte-identical" compares every file the switch writes.
 */

import { existsSync } from 'node:fs';
import { readFile, readlink, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { addComponent } from '../../src/add.js';
import {
  websiteDir,
  loadSharedScaffolds,
  requireTier,
  runCommand,
  Tier,
  withMutatedCopy,
  withoutCommandEcho,
  type CommandResult,
  type GeneratedScaffold,
} from '../harness/index.js';

const gate = requireTier(Tier.Run);

const WEBSITE = 'main';
const SWITCH_TIMEOUT = 10 * 60_000;
const TEMPLATES = 'src/config/templates';
const STATIC_TEMPLATE = `${TEMPLATES}/wrangler.static.template.toml`;
const SSR_TEMPLATE = `${TEMPLATES}/cloudflare.config.ts`;
const WRANGLER = 'wrangler.toml';
const CLOUDFLARE_CONFIG = 'cloudflare.config.ts';
const PREVIEW_BLOCK = '\n[env.preview]\nname = "acme-preview"\n';
const NAME_5_LINES = [
  '  - Expected "name" to be of type string, alphanumeric and lowercase with dashes only but got 5.',
];

/** Every file a switch writes, relative to the website root. */
const SWITCH_WRITES = [
  WRANGLER,
  CLOUDFLARE_CONFIG,
  'package.json',
  'src/config/frontend-mode.ts',
  'src/i18n/server-t.ts',
  '../../pnpm-lock.yaml',
];

async function switchMode(cwd: string, args: string[]): Promise<CommandResult> {
  return runCommand('pnpm', ['run', ...args], { cwd, timeout: SWITCH_TIMEOUT });
}

/** The switch run directly, for states in which `pnpm run` cannot start or would relink. */
async function switchModeDirectly(cwd: string, mode: string): Promise<CommandResult> {
  return runCommand('./node_modules/.bin/tsx', ['scripts/switch-frontend-mode.ts', mode], {
    cwd,
    timeout: SWITCH_TIMEOUT,
  });
}

/** Every directory up the tree with a `node_modules/wrangler`: where the switch looks. */
function wranglerReachableFrom(website: string): string[] {
  const reachable: string[] = [];
  for (let dir = website; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'node_modules', 'wrangler'))) reachable.push(dir);
    if (dir === path.dirname(dir)) break;
  }
  return reachable;
}

function succeeded(result: CommandResult, what: string): void {
  expect(result.exitCode, `${what} failed:\n${result.output.slice(-4000)}`).toBe(0);
}

/** The refusal, whole, as the switch prints it to stderr: without the line pnpm adds there after a failed script. */
function stderrOf(result: CommandResult): string {
  return withoutCommandEcho(result.stderr).replace(
    /^\[ELIFECYCLE\] Command failed with exit code \d+\.\n/m,
    '',
  );
}

/** Each `[0/7]` line on stdout: the preflight's one-line verdict or notice head. */
function preflightLines(result: CommandResult): string[] {
  return result.stdout.split('\n').filter((line) => line.startsWith('[0/7]'));
}

/** Every file a switch writes, and the catalog its install reads, which no switch may change. */
async function snapshot(website: string): Promise<Record<string, string | null>> {
  const files: Record<string, string | null> = {};
  for (const file of [...SWITCH_WRITES, '../../pnpm-workspace.yaml']) {
    const full = path.join(website, file);
    files[file] = existsSync(full) ? await readFile(full, 'utf-8') : null;
  }
  return files;
}

/** The one config file a switch to `mode` leaves: present, and the other mode's gone. */
function expectOneConfig(website: string, mode: 'static' | 'ssr', what: string): void {
  const [kept, gone] =
    mode === 'static' ? [WRANGLER, CLOUDFLARE_CONFIG] : [CLOUDFLARE_CONFIG, WRANGLER];
  expect(existsSync(path.join(website, kept)), `${what}: ${kept} written`).toBe(true);
  expect(existsSync(path.join(website, gone)), `${what}: ${gone} deleted`).toBe(false);
}

/**
 * The Worker-name target a line leaves the reader in: a `[env.<env>]` header
 * opens `<env>`, any other header a table with no Worker name (`undefined`).
 */
function targetAfter(line: string, current: string | undefined): string | undefined {
  const header = /^\[(.+)\]\s*$/.exec(line);
  if (!header) return current;
  return /^env\.([\w-]+)$/.exec(header[1] ?? '')?.[1];
}

/** The Worker name of the top level and of each `[env.<name>]` table, in file order. */
function namesIn(toml: string): Record<string, string> {
  const names: Record<string, string> = {};
  let target: string | undefined = 'top-level';
  for (const line of toml.split('\n')) {
    target = targetAfter(line, target);
    const name = /^name = "(.*)"$/.exec(line);
    if (name && target !== undefined) names[target] = name[1] ?? '';
  }
  return names;
}

async function wranglerNames(website: string): Promise<Record<string, string>> {
  return namesIn(await readFile(path.join(website, WRANGLER), 'utf-8'));
}

/** The `name:` line of each mode's case in a `cloudflare.config.ts`, in file order: development, staging, production. */
const CF_NAME_LINE = /^(\s+name: )'(.*)',$/gm;
const CF_TARGETS = ['top-level', 'staging', 'production'];

/** The Worker name of each mode's case, keyed as `wrangler.toml`'s targets. */
async function cloudflareNames(website: string): Promise<Record<string, string>> {
  const text = await readFile(path.join(website, CLOUDFLARE_CONFIG), 'utf-8');
  const names = [...text.matchAll(CF_NAME_LINE)].map((match) => match[2] ?? '');
  expect(names.length, 'cloudflare.config.ts names one Worker per mode').toBe(CF_TARGETS.length);
  return Object.fromEntries(CF_TARGETS.map((target, i) => [target, names[i] ?? '']));
}

/** Rewrites the Worker names of `wrangler.toml`; asserts every target it names was found. */
async function pinNames(website: string, pins: Record<string, string>): Promise<void> {
  const file = path.join(website, WRANGLER);
  let target: string | undefined = 'top-level';
  let rewritten = 0;
  const lines = (await readFile(file, 'utf-8')).split('\n').map((line) => {
    target = targetAfter(line, target);
    const pin = target === undefined ? undefined : pins[target];
    if (pin !== undefined && /^name = ".*"$/.test(line)) {
      rewritten += 1;
      return `name = "${pin}"`;
    }
    return line;
  });
  expect(rewritten, 'pinNames rewrote one name per target').toBe(Object.keys(pins).length);
  await writeFile(file, lines.join('\n'), 'utf-8');
}

/** Rewrites the Worker name of each mode's case of `cloudflare.config.ts`, in development, staging, production order. */
async function pinCloudflareNames(website: string, pins: readonly string[]): Promise<void> {
  let i = 0;
  await edit(path.join(website, CLOUDFLARE_CONFIG), (text) =>
    text.replace(CF_NAME_LINE, (_, head: string) => `${head}'${pins[i++] ?? ''}',`),
  );
  expect(i, 'pinCloudflareNames rewrote one name per mode').toBe(pins.length);
}

async function edit(file: string, change: (text: string) => string): Promise<void> {
  const before = await readFile(file, 'utf-8');
  const after = change(before);
  expect(after, `edit of ${file} changed nothing`).not.toBe(before);
  await writeFile(file, after, 'utf-8');
}

/** The top-level `name` line of a template or `wrangler.toml` becomes `name = 5`. */
function topLevelNameFive(text: string): string {
  return text.replace(/^name = ".*"$/m, 'name = 5');
}

function refusal(options: {
  changes: string[];
  mode: 'static' | 'ssr';
  packageName: string;
  oldNames: string;
}): string {
  const template = options.mode === 'static' ? STATIC_TEMPLATE : SSR_TEMPLATE;
  const currentFile = options.mode === 'static' ? CLOUDFLARE_CONFIG : WRANGLER;
  return [
    `Mode switch refused: ${currentFile} declares Worker names this switch would change.`,
    ...options.changes,
    `The new names come from package.json "name" ("${options.packageName}") through ${template}.`,
    `To keep these deploy targets: write the current names into BOTH ${STATIC_TEMPLATE} and ${SSR_TEMPLATE}, then run the switch again.`,
    `To move them: pnpm mode:${options.mode} --retarget-workers`,
    `  The next deploy then creates the new Workers and leaves ${options.oldNames} deployed and serving their last version until you delete them in Cloudflare.`,
    'Nothing was changed.',
    '',
  ].join('\n');
}

const DERIVED = {
  'top-level': 'acceptance-app-main',
  staging: 'acceptance-app-main-staging',
  production: 'acceptance-app-main-production',
};
const PINNED = ['acme-web', 'acme-web-staging', 'acme-web-production'];
const PINNED_CHANGES = [
  '  top-level: "acme-web" -> "acceptance-app-main"',
  '  [env.staging]: "acme-web-staging" -> "acceptance-app-main-staging"',
  '  [env.production]: "acme-web-production" -> "acceptance-app-main-production"',
];
const PINNED_OLD_NAMES = '"acme-web", "acme-web-staging", "acme-web-production"';
const UNCHANGED_DERIVED =
  '[0/7] Worker names unchanged: top-level=acceptance-app-main, staging=acceptance-app-main-staging, production=acceptance-app-main-production';

describe('run — the website mode switch keeps Worker names [gco-devkit#229]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = (await loadSharedScaffolds()).fullMultiStack;
  });

  it.skipIf(gate.skip)(
    `pinned names: refusals (i), (vii), (viii), (ix), (x), (xii) leave the tree byte-identical; the flag retargets (ii), (vii) (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const website = path.join(copy, websiteDir(WEBSITE));
          const initial = await switchMode(website, ['mode:ssr']);
          succeeded(initial, 'initial mode:ssr');
          expect(preflightLines(initial), 'fresh: no preflight output').toEqual([]);
          expectOneConfig(website, 'ssr', 'initial mode:ssr');
          expect(await cloudflareNames(website), 'initial names').toEqual(DERIVED);

          // (i) names pinned and committed, as a deployed SSR project has them: read by @cloudflare/config.
          await pinCloudflareNames(website, PINNED);
          const pinnedConfig = await readFile(path.join(website, CLOUDFLARE_CONFIG), 'utf-8');
          const pinned = await snapshot(website);
          const refused = await switchMode(website, ['mode:static']);
          expect(refused.exitCode, '(i) exit').toBe(1);
          expect(stderrOf(refused), '(i) refusal').toBe(
            refusal({
              changes: PINNED_CHANGES,
              mode: 'static',
              packageName: '@website/main',
              oldNames: PINNED_OLD_NAMES,
            }),
          );
          expect(await snapshot(website), '(i) tree').toEqual(pinned);

          // (xii) website code imports what only SSR mode provides: refused before the Worker names, flag or not.
          const ssrOnly = path.join(website, 'src/ssr-only.ts');
          await writeFile(ssrOnly, "export { env } from 'cloudflare:workers';\n", 'utf-8');
          for (const args of [['mode:static'], ['mode:static', '--retarget-workers']]) {
            const importRefused = await switchMode(website, args);
            expect(importRefused.exitCode, `(xii) ${args.join(' ')} exit`).toBe(1);
            expect(stderrOf(importRefused), `(xii) ${args.join(' ')} refusal`).toBe(
              [
                'Refusing to switch to static mode: these files import what only SSR mode provides, and the static build could',
                'not resolve it:',
                '  src/ssr-only.ts: cloudflare:workers',
                'Remove the imports, or keep the website in SSR mode. --retarget-workers does not bypass this check.',
                'Nothing was changed.',
                '',
              ].join('\n'),
            );
            expect(await snapshot(website), `(xii) ${args.join(' ')} tree`).toEqual(pinned);
          }
          await unlink(ssrOnly);

          // (vii) @cloudflare/config rejects the current file.
          await edit(path.join(website, CLOUDFLARE_CONFIG), (text) =>
            text.replace(/^(\s+name: )'acme-web',$/m, '$15,'),
          );
          const rejected = await snapshot(website);
          const currentRejected = await switchMode(website, ['mode:static']);
          expect(currentRejected.exitCode, '(vii) exit').toBe(1);
          expect(stderrOf(currentRejected), '(vii) text').toBe(
            [
              'Mode switch refused: @cloudflare/config rejects the existing cloudflare.config.ts, so its Worker names cannot be compared:',
              '    Invalid `cloudflare.config.ts`:',
              '    ✖ Invalid input: expected string, received number',
              '      → at worker.name',
              'Fix the file, or pass --retarget-workers to overwrite it.',
              'Nothing was changed.',
              '',
            ].join('\n'),
          );
          expect(await snapshot(website), '(vii) tree').toEqual(rejected);
          await writeFile(path.join(website, CLOUDFLARE_CONFIG), pinnedConfig, 'utf-8');

          // (viii) the rendered static template is rejected; the flag does not bypass it.
          const staticTemplate = await readFile(path.join(website, STATIC_TEMPLATE), 'utf-8');
          await edit(path.join(website, STATIC_TEMPLATE), topLevelNameFive);
          const nextRejectedText = [
            `Mode switch refused: ${STATIC_TEMPLATE} renders a wrangler.toml that wrangler rejects:`,
            `    Processing ${STATIC_TEMPLATE} (rendered) configuration:`,
            ...NAME_5_LINES.map((line) => `    ${line}`),
            'Nothing was changed.',
            '',
          ].join('\n');
          for (const args of [['mode:static'], ['mode:static', '--retarget-workers']]) {
            const nextRejected = await switchMode(website, args);
            expect(nextRejected.exitCode, `(viii) ${args.join(' ')} exit`).toBe(1);
            expect(stderrOf(nextRejected), `(viii) ${args.join(' ')} text`).toBe(nextRejectedText);
            expect(await snapshot(website), `(viii) ${args.join(' ')} tree`).toEqual(pinned);
          }
          // (viii) both files rejected: the template fault is
          // reported first, so the flag cannot write a file wrangler rejects.
          await edit(path.join(website, CLOUDFLARE_CONFIG), (text) =>
            text.replace(/^(\s+name: )'acme-web',$/m, '$15,'),
          );
          const bothRejected = await snapshot(website);
          const both = await switchMode(website, ['mode:static', '--retarget-workers']);
          expect(both.exitCode, '(viii) both rejected exit').toBe(1);
          expect(stderrOf(both), '(viii) both rejected text').toBe(nextRejectedText);
          expect(await snapshot(website), '(viii) both rejected tree').toEqual(bothRejected);
          await writeFile(path.join(website, CLOUDFLARE_CONFIG), pinnedConfig, 'utf-8');
          await writeFile(path.join(website, STATIC_TEMPLATE), staticTemplate, 'utf-8');

          // (ix) an unparseable package.json. pnpm cannot start the
          // script on one, so the switch runs directly — and Node's own
          // loader refuses first (ERR_INVALID_PACKAGE_CONFIG: it reads the
          // nearest package.json for the module type), so the switch's
          // `Mode switch failed:` handler is never reached. Its text is
          // Node's stack, not ours; what the row owns is exit 1 and nothing
          // written.
          const root = await realpath(website);
          const packageJson = pinned['package.json'] ?? '';
          await writeFile(path.join(website, 'package.json'), '{', 'utf-8');
          const badPackageJson = await switchModeDirectly(website, 'static');
          expect(badPackageJson.exitCode, '(ix) exit').toBe(1);
          expect(await snapshot(website), '(ix) tree').toEqual({
            ...pinned,
            'package.json': '{',
          });
          await writeFile(path.join(website, 'package.json'), packageJson, 'utf-8');

          // (ix) the mode template is missing.
          await rm(path.join(website, STATIC_TEMPLATE));
          const noTemplate = await switchMode(website, ['mode:static']);
          expect(noTemplate.exitCode, '(ix) exit').toBe(1);
          expect(stderrOf(noTemplate), '(ix) text').toBe(
            `Mode switch failed: ENOENT: no such file or directory, open '${path.join(root, STATIC_TEMPLATE)}'\n`,
          );
          expect(await snapshot(website), '(ix) tree').toEqual(pinned);
          await writeFile(path.join(website, STATIC_TEMPLATE), staticTemplate, 'utf-8');

          // (x) the website has no wrangler of its own, which reads the next wrangler.toml. The copy carries
          // node_modules with its links verbatim, so removing the website's link removes its wrangler. Run
          // directly: `pnpm run` would relink.
          const link = path.join(website, 'node_modules', 'wrangler');
          const target = await readlink(link);
          await unlink(link);
          // Positive control: no `node_modules/wrangler` is left anywhere up
          // the tree — the only place the switch looks. (`require.resolve`
          // is no control here: this runner inherits a pnpm-shim NODE_PATH
          // that can resolve a hoisted wrangler from anywhere.)
          expect(
            wranglerReachableFrom(website),
            '(x) control: a wrangler is still reachable',
          ).toEqual([]);
          const noWrangler = await switchModeDirectly(website, 'static');
          expect(noWrangler.exitCode, '(x) exit').toBe(1);
          expect(noWrangler.stderr, '(x) text').toBe(
            `Mode switch refused: cannot load wrangler's config reader from ${root} ("wrangler" does not resolve). Run pnpm install.\nNothing was changed.\n`,
          );
          expect(await snapshot(website), '(x) tree').toEqual(pinned);
          await symlink(target, link);

          // (ii) the flag moves the pinned names to the derived ones.
          // Written the `pnpm run x -- --flag` way: pnpm passes the `--` on.
          const moved = await switchMode(website, ['mode:static', '--', '--retarget-workers']);
          succeeded(moved, '(ii) mode:static -- --retarget-workers');
          const notice = [
            '[0/7] Retargeting Workers (--retarget-workers):',
            ...PINNED_CHANGES,
            `  ${PINNED_OLD_NAMES} stay deployed and serving their last version until you delete them in Cloudflare.`,
          ];
          const out = moved.stdout.split('\n');
          const at = out.indexOf(notice[0] ?? '');
          expect(out.slice(at, at + notice.length), '(ii) notice').toEqual(notice);
          expectOneConfig(website, 'static', '(ii)');
          expect(await wranglerNames(website), '(ii) names').toEqual(DERIVED);

          // (i) the other direction: names pinned in wrangler.toml, read by wrangler, refuse a switch to SSR.
          await pinNames(website, {
            'top-level': PINNED[0] ?? '',
            staging: PINNED[1] ?? '',
            production: PINNED[2] ?? '',
          });
          const pinnedStatic = await snapshot(website);
          const refusedSsr = await switchMode(website, ['mode:ssr']);
          expect(refusedSsr.exitCode, '(i) static to SSR exit').toBe(1);
          expect(stderrOf(refusedSsr), '(i) static to SSR refusal').toBe(
            refusal({
              changes: PINNED_CHANGES,
              mode: 'ssr',
              packageName: '@website/main',
              oldNames: PINNED_OLD_NAMES,
            }),
          );
          expect(await snapshot(website), '(i) static to SSR tree').toEqual(pinnedStatic);

          // (vii) with the flag, a rejected current file is overwritten.
          await edit(path.join(website, WRANGLER), topLevelNameFive);
          const overwrote = await switchMode(website, ['mode:ssr', '--retarget-workers']);
          succeeded(overwrote, '(vii) mode:ssr --retarget-workers');
          expect(preflightLines(overwrote), '(vii) line').toEqual([
            '[0/7] wrangler rejects the existing wrangler.toml; overwriting it (--retarget-workers).',
          ]);
          expectOneConfig(website, 'ssr', '(vii)');
          expect(await cloudflareNames(website), '(vii) names').toEqual(DERIVED);
        },
        { label: 'mode-switch-pinned' },
      );
    },
    40 * 60_000,
  );

  it.skipIf(gate.skip)(
    `from green: a rename (iii), an env only in the current file (iv) or the template (vi), a lost var (v) (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const website = path.join(copy, websiteDir(WEBSITE));
          const wrangler = path.join(website, WRANGLER);

          // A fresh scaffold has no config file: nothing to compare, and
          // wrangler is not loaded, so a website without one still switches.
          // Run directly, as in (x): `pnpm run` would relink it first.
          expect(existsSync(wrangler), 'fresh: the copy has no wrangler.toml').toBe(false);
          expect(
            existsSync(path.join(website, CLOUDFLARE_CONFIG)),
            'fresh: the copy has no cloudflare.config.ts',
          ).toBe(false);
          const link = path.join(website, 'node_modules', 'wrangler');
          const target = await readlink(link);
          await unlink(link);
          expect(
            wranglerReachableFrom(website),
            'fresh control: a wrangler is still reachable',
          ).toEqual([]);
          const initial = await switchModeDirectly(website, 'static');
          succeeded(initial, 'fresh initial mode:static without wrangler');
          expect(preflightLines(initial), 'fresh: no preflight output').toEqual([]);
          expect(await wranglerNames(website), 'fresh names').toEqual(DERIVED);
          if (!existsSync(link)) await symlink(target, link);

          // (iii) green control, then the rename.
          const green = await switchMode(website, ['mode:ssr']);
          succeeded(green, '(iii) green mode:ssr');
          expect(preflightLines(green), '(iii) green line').toEqual([UNCHANGED_DERIVED]);
          expectOneConfig(website, 'ssr', '(iii) green');
          const packageJson = await readFile(path.join(website, 'package.json'), 'utf-8');
          await edit(path.join(website, 'package.json'), (text) =>
            text.replace('"name": "@website/main"', '"name": "@acme/storefront"'),
          );
          const renamed = await snapshot(website);
          const refused = await switchMode(website, ['mode:static']);
          expect(refused.exitCode, '(iii) exit').toBe(1);
          expect(stderrOf(refused), '(iii) refusal').toBe(
            refusal({
              changes: [
                '  top-level: "acceptance-app-main" -> "acceptance-app-storefront"',
                '  [env.staging]: "acceptance-app-main-staging" -> "acceptance-app-storefront-staging"',
                '  [env.production]: "acceptance-app-main-production" -> "acceptance-app-storefront-production"',
              ],
              mode: 'static',
              packageName: '@acme/storefront',
              oldNames:
                '"acceptance-app-main", "acceptance-app-main-staging", "acceptance-app-main-production"',
            }),
          );
          expect(await snapshot(website), '(iii) tree').toEqual(renamed);
          await writeFile(path.join(website, 'package.json'), packageJson, 'utf-8');

          // Back to static, green: @cloudflare/config reads the current file this time.
          const back = await switchMode(website, ['mode:static']);
          succeeded(back, '(iii) green mode:static');
          expect(preflightLines(back), '(iii) green mode:static line').toEqual([UNCHANGED_DERIVED]);
          expectOneConfig(website, 'static', '(iii) green mode:static');

          // (iv) an env only in the current file is a target the switch would drop.
          await edit(wrangler, (text) => text + PREVIEW_BLOCK);
          const withPreview = await snapshot(website);
          const dropped = await switchMode(website, ['mode:ssr']);
          expect(dropped.exitCode, '(iv) exit').toBe(1);
          expect(stderrOf(dropped), '(iv) refusal').toBe(
            refusal({
              changes: ['  [env.preview]: "acme-preview" -> (none)'],
              mode: 'ssr',
              packageName: '@website/main',
              oldNames: '"acme-preview"',
            }),
          );
          expect(await snapshot(website), '(iv) tree').toEqual(withPreview);
          // (iv) the flag drops it.
          succeeded(
            await switchMode(website, ['mode:ssr', '--retarget-workers']),
            '(iv) mode:ssr --retarget-workers',
          );
          expectOneConfig(website, 'ssr', '(iv)');
          expect(await cloudflareNames(website), '(iv) names').toEqual(DERIVED);

          // (vi) an env only in the static template: nothing deployed under it, so it passes and is written.
          await edit(path.join(website, STATIC_TEMPLATE), (text) => text + PREVIEW_BLOCK);
          const added = await switchMode(website, ['mode:static']);
          succeeded(added, '(vi) mode:static');
          expect(preflightLines(added), '(vi) line').toEqual([UNCHANGED_DERIVED]);
          expect(await wranglerNames(website), '(vi) names').toEqual({
            ...DERIVED,
            preview: 'acme-preview',
          });

          // (v) a var only wrangler.toml declares: the switch writes the template's file, which drops it, and says
          // so. The preview env is kept in the file and dropped with the flag.
          await edit(wrangler, (text) => `${text}\n[vars]\nPROBE_CLIENT_ID = "probe"\n`);
          const kept = await switchMode(website, ['mode:ssr', '--retarget-workers']);
          succeeded(kept, '(v) mode:ssr --retarget-workers');
          expect(
            kept.stderr.split('\n').filter((line) => line.includes('keeps no')),
            '(v) vars warning',
          ).toEqual([
            `Warning: the ssr cloudflare.config.ts keeps no PROBE_CLIENT_ID (top-level vars): add it to ${SSR_TEMPLATE} and switch again.`,
          ]);
          for (const mode of ['mode:ssr', 'mode:static'] as const) {
            if (mode === 'mode:static') succeeded(await switchMode(website, [mode]), `(v) ${mode}`);
            const { scripts } = JSON.parse(
              await readFile(path.join(website, 'package.json'), 'utf-8'),
            ) as {
              scripts: Record<string, string>;
            };
            for (const env of ['staging', 'production']) {
              expect(scripts[`deploy:${env}`], `(v) ${mode} deploy:${env}`).toBe(
                mode === 'mode:ssr'
                  ? `pnpm build:${env} && cf deploy --prebuilt --no-provision`
                  : `CLOUDFLARE_ENV=${env} pnpm build:${env} && wrangler deploy --env ${env}`,
              );
            }
          }
        },
        { label: 'mode-switch-green' },
      );
    },
    40 * 60_000,
  );

  it.skipIf(gate.skip)(
    `(xi) each mode's config passes the doctor's deploy rule, and a workers.dev host fails it (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const doctor = (): Promise<CommandResult> =>
            runCommand('pnpm', ['exec', 'gco-doctor', '--rule', 'deploy'], {
              cwd: copy,
              timeout: 4 * 60_000,
            });
          const main = path.join(copy, websiteDir(WEBSITE));
          for (const mode of ['mode:static', 'mode:ssr'] as const) {
            for (const website of ['main', 'admin']) {
              succeeded(
                await switchMode(path.join(copy, websiteDir(website)), [mode]),
                `(xi) ${website} ${mode}`,
              );
            }
            const clean = await doctor();
            succeeded(clean, `(xi) gco-doctor --rule deploy after ${mode}`);
            // Two websites each serve a path prefix, and each production caller passes that path
            // as `verify-url`, which the rule reads: no error and no warning.
            expect(clean.stdout, `(xi) ${mode} no error`).not.toContain('✗');
            expect(
              clean.stdout.split('\n').filter((line) => line.includes('⚠')),
              `(xi) ${mode} warnings`,
            ).toEqual([]);

            if (mode === 'mode:static') {
              const wrangler = path.join(main, WRANGLER);
              const before = await readFile(wrangler, 'utf-8');
              await edit(wrangler, (text) => {
                const at = text.indexOf('[env.production]');
                return (
                  text.slice(0, at) +
                  text.slice(at).replace('workers_dev = false', 'workers_dev = true')
                );
              });
              const published = await doctor();
              expect(published.exitCode, '(xi) static negative exit').toBe(1);
              expect(published.stdout, '(xi) static negative names the key').toContain(
                '[env.production] workers_dev is true',
              );
              await writeFile(wrangler, before, 'utf-8');
            } else {
              await edit(path.join(main, CLOUDFLARE_CONFIG), (text) =>
                text.replace('workersDev: false,', 'workersDev: true,'),
              );
              const published = await doctor();
              expect(published.exitCode, '(xi) SSR negative exit').toBe(1);
              expect(published.stdout, '(xi) SSR negative names the key').toContain(
                '`production` workersDev is true',
              );
            }
          }
        },
        { label: 'mode-switch-doctor' },
      );
    },
    40 * 60_000,
  );

  it.skipIf(gate.skip)(
    `(xiii) a website \`add website\` made switches to SSR where the catalog lacked its packages, and a switch whose install fails changes nothing (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          // A project whose catalog holds only what its files name: no package.json names these two in static mode.
          const missing = ['@astrojs/cloudflare', 'cf'];
          await edit(path.join(copy, 'pnpm-workspace.yaml'), (text) => {
            const doc = parseDocument(text);
            for (const name of missing) doc.deleteIn(['catalog', name]);
            return doc.toString();
          });

          const website = path.join(copy, websiteDir(WEBSITE));
          const before = await snapshot(website);
          const failed = await switchMode(website, ['mode:ssr']);
          expect(failed.exitCode, '(xiii) exit without the entries').toBe(1);
          expect(failed.output, '(xiii) the failure').toContain('ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC');
          expect(await snapshot(website), '(xiii) tree after the failed switch').toEqual(before);

          const added = await addComponent('website', 'extra', { projectRoot: copy, skipInstall: true });
          expect(added.catalogChanges.map(({ name }) => name).sort(), '(xiii) entries added').toEqual(missing);
          succeeded(
            await runCommand('pnpm', ['install', '--no-frozen-lockfile'], { cwd: copy, timeout: SWITCH_TIMEOUT }),
            '(xiii) install',
          );
          const extra = path.join(copy, websiteDir('extra'));
          const lintAll = async (mode: string): Promise<void> => {
            const lint = await runCommand('pnpm', ['lint:all'], { cwd: extra, timeout: SWITCH_TIMEOUT });
            succeeded(lint, `(xiii) lint:all in ${mode} mode`);
            // knip runs last, exits 0 on a config entry it doesn't need, and only prints a hint. This website has no
            // generated API client yet, so the first hint is right. The second comes from a wrangler that declares
            // workers-types as a peer, up to 4.171: once the scaffold's wrangler is later, knip needs the entry and this
            // goes red. Then remove `workersTypes`.
            const generated = 'src/generated/** Remove from knip.config.ts → ignore (no matches)';
            const workersTypes = '@cloudflare/workers-types Remove from knip.config.ts → ignoreDependencies';
            const hints = lint.output
              .split('\n')
              .filter((line) => line.includes('Remove from knip.config.ts'))
              .map((line) => line.trim().replace(/\s+/g, ' '));
            expect(hints, `(xiii) knip hints in ${mode} mode`).toEqual(
              mode === 'static' ? [generated] : [generated, workersTypes],
            );
          };
          await lintAll('static');
          succeeded(await switchMode(extra, ['mode:ssr']), '(xiii) mode:ssr in the added website');
          expectOneConfig(extra, 'ssr', '(xiii) mode:ssr in the added website');
          await lintAll('ssr');
        },
        { label: 'mode-switch-added-website' },
      );
    },
    40 * 60_000,
  );
});
