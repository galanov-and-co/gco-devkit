/**
 * run — the website mode switch keeps the project's Worker names
 * (gco-devkit#229).
 *
 * `pnpm mode:*` rewrites `wrangler.toml` from the mode template. Before it
 * writes anything it compares the Worker names of the existing file with the
 * ones the template would produce, and refuses a change unless
 * `--retarget-workers` is passed. These rows run that preflight in the real
 * tool, on `withMutatedCopy` copies of the shared `fullMultiStack` scaffold's
 * `website/main` (the shared scaffold itself is never touched):
 *
 *  | row    | cell    | what                                                  |
 *  |--------|---------|-------------------------------------------------------|
 *  | fresh  | E5      | no wrangler.toml: no preflight output, and a website |
 *  |        |         | without wrangler still switches (it is not loaded)    |
 *  | (i)    | E12     | pinned names: refused whole, tree byte-identical      |
 *  | (ii)   | E13     | the flag, after pnpm's `--`, retargets to the derived |
 *  |        |         | names                                                 |
 *  | (iii)  | E11/E12 | from green, a `package.json` rename is refused        |
 *  | (iv)   | E12/E13 | an env only in the current file: refused, then moved  |
 *  | (v)    | E11     | the keep path, with an added env in all three files;  |
 *  |        |         | a `[vars]` key only wrangler.toml has is warned of    |
 *  |        |         | SSR's deploy scripts pass the build's flattened config|
 *  |        |         | with `--config` and no `--env`; static's `--env`      |
 *  | (vi)   | E11     | an env only in the templates passes and is written    |
 *  | (vii)  | E8/E9   | wrangler rejects the current file                     |
 *  | (viii) | E10     | wrangler rejects the rendered template, flag or not,  |
 *  |        |         | and also when it rejects the current file too        |
 *  | (ix)   | E3/E4   | unparseable `package.json`, missing template          |
 *  | (x)    | E6      | wrangler not installed for the website               |
 *  | (xi)   | —       | both modes' configs pass `gco-doctor --rule deploy`   |
 *  |        |         | (warning only that `/` is unrouted);                  |
 *  |        |         | a published workers.dev host fails it                 |
 *
 * E7 (a wrangler that answers wrongly) stays at unit level
 * (`wrangler-worker-names.unit.test.ts`, case (k)): no wrongly-answering
 * wrangler can be installed in a copy without a test hook. The two-website
 * static → SSR → static round-trip in `run-i18n-website-runtime` is the E11
 * positive on derived names.
 *
 * Every refusal is compared whole against stderr, with pnpm's `$ <command>`
 * echo removed. "Byte-identical" compares every file the switch writes.
 */

import { existsSync } from 'node:fs';
import { readFile, readlink, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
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
const SSR_TEMPLATE = `${TEMPLATES}/wrangler.template.toml`;
const PREVIEW_BLOCK = '\n[env.preview]\nname = "acme-preview"\n';
const NAME_5_LINES = [
  '  - Expected "name" to be of type string, alphanumeric and lowercase with dashes only but got 5.',
];

/** Every file a switch writes, relative to the website root. */
const SWITCH_WRITES = [
  'wrangler.toml',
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

/** The refusal, whole, as the switch prints it to stderr. */
function stderrOf(result: CommandResult): string {
  return withoutCommandEcho(result.stderr);
}

/** Each `[0/7]` line on stdout: the preflight's one-line verdict or notice head. */
function preflightLines(result: CommandResult): string[] {
  return result.stdout.split('\n').filter((line) => line.startsWith('[0/7]'));
}

async function snapshot(website: string): Promise<Record<string, string | null>> {
  const files: Record<string, string | null> = {};
  for (const file of SWITCH_WRITES) {
    const full = path.join(website, file);
    files[file] = existsSync(full) ? await readFile(full, 'utf-8') : null;
  }
  return files;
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
  return namesIn(await readFile(path.join(website, 'wrangler.toml'), 'utf-8'));
}

/** Rewrites the Worker names of `wrangler.toml`; asserts every target it names was found. */
async function pinNames(website: string, pins: Record<string, string>): Promise<void> {
  const file = path.join(website, 'wrangler.toml');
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
  return [
    'Mode switch refused: wrangler.toml declares Worker names this switch would change.',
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
const UNCHANGED_DERIVED =
  '[0/7] Worker names unchanged: top-level=acceptance-app-main, staging=acceptance-app-main-staging, production=acceptance-app-main-production';

describe('run — the website mode switch keeps Worker names [gco-devkit#229]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = (await loadSharedScaffolds()).fullMultiStack;
  });

  it.skipIf(gate.skip)(
    `pinned names: refusals (i), (vii), (viii), (ix), (x) leave the tree byte-identical; the flag retargets (ii), (vii) (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const website = path.join(copy, websiteDir(WEBSITE));
          const initial = await switchMode(website, ['mode:static']);
          succeeded(initial, 'initial mode:static');
          expect(preflightLines(initial), 'E5: no preflight output').toEqual([]);

          // (i) E12 — names pinned and committed, as a deployed project has them.
          await pinNames(website, {
            'top-level': 'acme-web',
            staging: 'acme-web-staging',
            production: 'acme-web-production',
          });
          const pinnedWrangler = await readFile(path.join(website, 'wrangler.toml'), 'utf-8');
          const pinned = await snapshot(website);
          const refused = await switchMode(website, ['mode:ssr']);
          expect(refused.exitCode, '(i) exit').toBe(1);
          expect(stderrOf(refused), '(i) refusal').toBe(
            refusal({
              changes: [
                '  top-level: "acme-web" -> "acceptance-app-main"',
                '  [env.staging]: "acme-web-staging" -> "acceptance-app-main-staging"',
                '  [env.production]: "acme-web-production" -> "acceptance-app-main-production"',
              ],
              mode: 'ssr',
              packageName: '@website/main',
              oldNames: '"acme-web", "acme-web-staging", "acme-web-production"',
            }),
          );
          expect(await snapshot(website), '(i) tree').toEqual(pinned);

          // (vii) E8 — wrangler rejects the current file.
          await edit(path.join(website, 'wrangler.toml'), topLevelNameFive);
          const rejected = await snapshot(website);
          const e8 = await switchMode(website, ['mode:ssr']);
          expect(e8.exitCode, '(vii) E8 exit').toBe(1);
          expect(stderrOf(e8), '(vii) E8 text').toBe(
            [
              'Mode switch refused: wrangler rejects the existing wrangler.toml, so its Worker names cannot be compared:',
              '    Processing wrangler.toml configuration:',
              ...NAME_5_LINES.map((line) => `    ${line}`),
              'Fix the file, or pass --retarget-workers to overwrite it.',
              'Nothing was changed.',
              '',
            ].join('\n'),
          );
          expect(await snapshot(website), '(vii) E8 tree').toEqual(rejected);
          await writeFile(path.join(website, 'wrangler.toml'), pinnedWrangler, 'utf-8');

          // (viii) E10 — the rendered template is rejected; the flag does not bypass it.
          const templateTexts = new Map<string, string>();
          for (const template of [STATIC_TEMPLATE, SSR_TEMPLATE]) {
            templateTexts.set(template, await readFile(path.join(website, template), 'utf-8'));
            await edit(path.join(website, template), topLevelNameFive);
          }
          for (const args of [['mode:ssr'], ['mode:ssr', '--retarget-workers']]) {
            const e10 = await switchMode(website, args);
            expect(e10.exitCode, `(viii) ${args.join(' ')} exit`).toBe(1);
            expect(stderrOf(e10), `(viii) ${args.join(' ')} text`).toBe(
              [
                `Mode switch refused: ${SSR_TEMPLATE} renders a wrangler.toml that wrangler rejects:`,
                `    Processing ${SSR_TEMPLATE} (rendered) configuration:`,
                ...NAME_5_LINES.map((line) => `    ${line}`),
                'Nothing was changed.',
                '',
              ].join('\n'),
            );
            expect(await snapshot(website), `(viii) ${args.join(' ')} tree`).toEqual(pinned);
          }
          // (viii) E10 over E9 — both files rejected: the template fault is
          // reported first, so the flag cannot write a file wrangler rejects.
          await edit(path.join(website, 'wrangler.toml'), topLevelNameFive);
          const bothRejected = await snapshot(website);
          const both = await switchMode(website, ['mode:ssr', '--retarget-workers']);
          expect(both.exitCode, '(viii) both rejected exit').toBe(1);
          expect(stderrOf(both), '(viii) both rejected text').toBe(
            [
              `Mode switch refused: ${SSR_TEMPLATE} renders a wrangler.toml that wrangler rejects:`,
              `    Processing ${SSR_TEMPLATE} (rendered) configuration:`,
              ...NAME_5_LINES.map((line) => `    ${line}`),
              'Nothing was changed.',
              '',
            ].join('\n'),
          );
          expect(await snapshot(website), '(viii) both rejected tree').toEqual(bothRejected);
          await writeFile(path.join(website, 'wrangler.toml'), pinnedWrangler, 'utf-8');
          for (const [template, text] of templateTexts) {
            await writeFile(path.join(website, template), text, 'utf-8');
          }

          // (ix) E3 — an unparseable package.json. pnpm cannot start the
          // script on one, so the switch runs directly — and Node's own
          // loader refuses first (ERR_INVALID_PACKAGE_CONFIG: it reads the
          // nearest package.json for the module type), so the switch's
          // `Mode switch failed:` handler is never reached. Its text is
          // Node's stack, not ours; what the row owns is exit 1 and nothing
          // written.
          const root = await realpath(website);
          const packageJson = pinned['package.json'] ?? '';
          await writeFile(path.join(website, 'package.json'), '{', 'utf-8');
          const e3 = await switchModeDirectly(website, 'ssr');
          expect(e3.exitCode, '(ix) E3 exit').toBe(1);
          expect(await snapshot(website), '(ix) E3 tree').toEqual({
            ...pinned,
            'package.json': '{',
          });
          await writeFile(path.join(website, 'package.json'), packageJson, 'utf-8');

          // (ix) E4 — the mode template is missing.
          const ssrTemplate = await readFile(path.join(website, SSR_TEMPLATE), 'utf-8');
          await rm(path.join(website, SSR_TEMPLATE));
          const e4 = await switchMode(website, ['mode:ssr']);
          expect(e4.exitCode, '(ix) E4 exit').toBe(1);
          expect(stderrOf(e4), '(ix) E4 text').toBe(
            `Mode switch failed: ENOENT: no such file or directory, open '${path.join(root, SSR_TEMPLATE)}'\n`,
          );
          expect(await snapshot(website), '(ix) E4 tree').toEqual(pinned);
          await writeFile(path.join(website, SSR_TEMPLATE), ssrTemplate, 'utf-8');

          // (x) E6 — the website has no wrangler of its own. The copy carries
          // node_modules with its links verbatim, so removing the website's
          // link removes its wrangler. Run directly: `pnpm run` would relink.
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
          const e6 = await switchModeDirectly(website, 'ssr');
          expect(e6.exitCode, '(x) E6 exit').toBe(1);
          expect(e6.stderr, '(x) E6 text').toBe(
            `Mode switch refused: cannot load wrangler's config reader from ${root} ("wrangler" does not resolve). Run pnpm install.\nNothing was changed.\n`,
          );
          expect(await snapshot(website), '(x) E6 tree').toEqual(pinned);
          await symlink(target, link);

          // (ii) E13 — the flag moves the pinned names to the derived ones.
          // Written the `pnpm run x -- --flag` way: pnpm passes the `--` on.
          const moved = await switchMode(website, ['mode:ssr', '--', '--retarget-workers']);
          succeeded(moved, '(ii) mode:ssr -- --retarget-workers');
          const notice = [
            '[0/7] Retargeting Workers (--retarget-workers):',
            '  top-level: "acme-web" -> "acceptance-app-main"',
            '  [env.staging]: "acme-web-staging" -> "acceptance-app-main-staging"',
            '  [env.production]: "acme-web-production" -> "acceptance-app-main-production"',
            '  "acme-web", "acme-web-staging", "acme-web-production" stay deployed and serving their last version until you delete them in Cloudflare.',
          ];
          const out = moved.stdout.split('\n');
          const at = out.indexOf(notice[0] ?? '');
          expect(out.slice(at, at + notice.length), '(ii) notice').toEqual(notice);
          expect(await wranglerNames(website), '(ii) names').toEqual(DERIVED);

          // (vii) E9 — with the flag, a rejected current file is overwritten.
          await edit(path.join(website, 'wrangler.toml'), topLevelNameFive);
          const e9 = await switchMode(website, ['mode:static', '--retarget-workers']);
          succeeded(e9, '(vii) E9 mode:static --retarget-workers');
          expect(preflightLines(e9), '(vii) E9 line').toEqual([
            '[0/7] wrangler rejects the existing wrangler.toml; overwriting it (--retarget-workers).',
          ]);
          expect(await wranglerNames(website), '(vii) E9 names').toEqual(DERIVED);
        },
        { label: 'mode-switch-pinned' },
      );
    },
    40 * 60_000,
  );

  it.skipIf(gate.skip)(
    `from green: a rename (iii) and envs declared in one file (iv), (vi) or all three (v) (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const website = path.join(copy, websiteDir(WEBSITE));
          const wrangler = path.join(website, 'wrangler.toml');

          // E5 — a fresh scaffold has no wrangler.toml: nothing to compare, and
          // wrangler is not loaded, so a website without one still switches.
          // Run directly, as in (x): `pnpm run` would relink it first.
          expect(existsSync(wrangler), 'E5: fresh copy has no wrangler.toml').toBe(false);
          const link = path.join(website, 'node_modules', 'wrangler');
          const target = await readlink(link);
          await unlink(link);
          expect(
            wranglerReachableFrom(website),
            'E5 control: a wrangler is still reachable',
          ).toEqual([]);
          const initial = await switchModeDirectly(website, 'static');
          succeeded(initial, 'E5 initial mode:static without wrangler');
          expect(preflightLines(initial), 'E5: no preflight output').toEqual([]);
          expect(await wranglerNames(website), 'E5 names').toEqual(DERIVED);
          if (!existsSync(link)) await symlink(target, link);

          // (iii) green control, then the S2 rename.
          const green = await switchMode(website, ['mode:ssr']);
          succeeded(green, '(iii) green mode:ssr');
          expect(preflightLines(green), '(iii) green line').toEqual([UNCHANGED_DERIVED]);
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

          // (iv) E12 — an env only in the current file is a target the switch would drop.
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
          // (iv) E13 — the flag drops it.
          succeeded(
            await switchMode(website, ['mode:ssr', '--retarget-workers']),
            '(iv) mode:ssr --retarget-workers',
          );
          expect(await wranglerNames(website), '(iv) names').toEqual(DERIVED);

          // (v) E11 — the keep path: the env in wrangler.toml and both templates.
          for (const file of ['wrangler.toml', STATIC_TEMPLATE, SSR_TEMPLATE]) {
            await edit(path.join(website, file), (text) => text + PREVIEW_BLOCK);
          }
          // A var only wrangler.toml declares: the switch writes the template's file, which drops it, and says so.
          await edit(wrangler, (text) => `${text}\n[vars]\nPROBE_CLIENT_ID = "probe"\n`);
          for (const mode of ['mode:ssr', 'mode:static']) {
            const kept = await switchMode(website, [mode]);
            succeeded(kept, `(v) ${mode}`);
            const warned = kept.stderr.split('\n').filter((line) => line.includes('keeps no'));
            expect(warned, `(v) ${mode} vars warning`).toEqual(
              mode === 'mode:ssr'
                ? [
                    'Warning: the ssr wrangler.toml keeps no PROBE_CLIENT_ID (top-level vars): add it to ' +
                      `${SSR_TEMPLATE} and switch again.`,
                  ]
                : [],
            );
            expect(preflightLines(kept), `(v) ${mode} line`).toEqual([
              `${UNCHANGED_DERIVED}, preview=acme-preview`,
            ]);
            // An SSR build flattens its environment into the config it writes; `--env` on that file renames the
            // Worker `<name>-<env>-<env>`.
            const { scripts } = JSON.parse(await readFile(path.join(website, 'package.json'), 'utf-8')) as {
              scripts: Record<string, string>;
            };
            for (const env of ['staging', 'production']) {
              const target =
                mode === 'mode:ssr' ? `--config dist/${WEBSITE}/server/wrangler.json` : `--env ${env}`;
              expect(scripts[`deploy:${env}`], `(v) ${mode} deploy:${env}`).toBe(
                `CLOUDFLARE_ENV=${env} pnpm build:${env} && wrangler deploy ${target}`,
              );
            }
          }

          // (vi) E11 — an env only in the templates: nothing deployed under it, so it passes.
          await edit(wrangler, (text) => text.replace(PREVIEW_BLOCK, ''));
          const added = await switchMode(website, ['mode:ssr']);
          succeeded(added, '(vi) mode:ssr');
          expect(preflightLines(added), '(vi) line').toEqual([UNCHANGED_DERIVED]);
          expect(await wranglerNames(website), '(vi) names').toEqual({
            ...DERIVED,
            preview: 'acme-preview',
          });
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
          for (const mode of ['mode:static', 'mode:ssr']) {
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
          }

          const wrangler = path.join(copy, websiteDir(WEBSITE), 'wrangler.toml');
          await edit(wrangler, (text) => {
            const at = text.indexOf('[env.production]');
            return text.slice(0, at) + text.slice(at).replace('workers_dev = false', 'workers_dev = true');
          });
          const published = await doctor();
          expect(published.exitCode, '(xi) negative exit').toBe(1);
          expect(published.stdout, '(xi) negative names the key').toContain(
            '[env.production] workers_dev is true',
          );
        },
        { label: 'mode-switch-doctor' },
      );
    },
    40 * 60_000,
  );
});
