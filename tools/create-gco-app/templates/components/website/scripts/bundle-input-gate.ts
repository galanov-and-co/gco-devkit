/**
 * The bundle-input gate of an SSR build.
 *
 * In SSR mode `astro build` makes a Worker script, and `gco-i18n bundle-inputs`
 * refuses one built from the product's catalogs, FormatJS locale data, or the
 * `catalogFor` entry `src/i18n/catalog.ts` does not name. A Worker reads its
 * inputs from wrangler's metafile; an Astro server build has none, so the SSR
 * mode fragment (`src/config/modes/ssr-workers.ts`) has the build record them
 * in {@link BUNDLE_INPUT_RECORD} and the build scripts run the gate on that
 * record. A static build deploys assets only and has no script to check, so
 * `pnpm mode:static` takes the gate out again.
 *
 * `scripts/switch-frontend-mode.ts` is the only caller. It lives in this
 * module, and not in that one, for the reason `mode-artifacts.ts` gives: that
 * file imports `execa`, which the scaffolder does not install, so a unit test
 * that imports it cannot run where the template's tests run.
 */

/** Where the SSR build records the server script's inputs. Component-relative, under the gitignored `.astro/`. */
export const BUNDLE_INPUT_RECORD = '.astro/bundle-inputs.json';

/** The script that runs the gate, named as a Worker's is. */
export const BUNDLE_INPUT_GATE_SCRIPT = 'i18n:bundle-inputs';

/** The scripts that build what a deploy uploads. */
const BUILD_SCRIPTS = ['build', 'build:staging', 'build:production'] as const;

const GATE_CALL = ` && pnpm ${BUNDLE_INPUT_GATE_SCRIPT}`;

type Scripts = Record<string, string | undefined>;

/** The product root `i18n:sync` passes: the gate reads the same `i18n/` directory. */
function productRoot(scripts: Scripts): string {
  const sync = scripts['i18n:sync'];
  if (sync === undefined) {
    throw new Error(
      `package.json has no "i18n:sync" script, so the product root for "${BUNDLE_INPUT_GATE_SCRIPT}" is unknown.`,
    );
  }
  const root = /(?:^|\s)--root\s+(\S+)/.exec(sync)?.[1];
  if (root === undefined) {
    throw new Error(
      `The "i18n:sync" script passes no --root, so the product root for "${BUNDLE_INPUT_GATE_SCRIPT}" is unknown. Got: ${JSON.stringify(sync)}`,
    );
  }
  return root;
}

/**
 * `scripts` with the gate run after every build (SSR) or not at all (static).
 *
 * Both directions first take out what a previous switch added, so a second
 * switch to the same mode changes nothing and SSR → static gives back the
 * scripts SSR took, in their order.
 */
export function withBundleInputGate(mode: 'static' | 'ssr', scripts: Readonly<Scripts>): Scripts {
  const next: Scripts = {};
  for (const [name, body] of Object.entries(scripts)) {
    if (name === BUNDLE_INPUT_GATE_SCRIPT) continue;
    const isBuild = (BUILD_SCRIPTS as readonly string[]).includes(name);
    next[name] = isBuild && body?.endsWith(GATE_CALL) ? body.slice(0, -GATE_CALL.length) : body;
  }
  if (mode === 'static') return next;

  const root = productRoot(next);
  if (next['build'] === undefined) {
    throw new Error(
      `package.json has no "build" script to run "${BUNDLE_INPUT_GATE_SCRIPT}" from.`,
    );
  }
  for (const name of BUILD_SCRIPTS) {
    if (next[name] !== undefined) next[name] = `${next[name]}${GATE_CALL}`;
  }
  next[BUNDLE_INPUT_GATE_SCRIPT] =
    `gco-i18n bundle-inputs --root ${root} --record ${BUNDLE_INPUT_RECORD}`;
  return next;
}
