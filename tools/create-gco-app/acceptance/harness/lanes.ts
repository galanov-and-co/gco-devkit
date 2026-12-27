/**
 * The acceptance suite's two lanes.
 *
 * Most acceptance files read the two shared scaffolds `global-setup.ts` builds
 * once per run. A few build their own scaffolds and never read the shared ones:
 * those form the PRIVATE lane, which runs with `GCO_SKIP_SHARED_SCAFFOLDS=1`
 * and so starts at once instead of after the shared build. The SHARED lane is
 * every other file. `pnpm test:acceptance` runs both lanes at the same time,
 * each a vitest run of its own; `test:acceptance:shared` and
 * `test:acceptance:private` run one.
 *
 * `GCO_ACCEPTANCE_LANE` selects the lane. Unset, a run sees every file, as a
 * single-file run, `test:acceptance:collect` and the inventory need it to.
 *
 * Two runs of one checkout at once need their own run-wide files, so each lane
 * names its ledger (`ledger.ts`) and its fixture path (`fixture-path.ts`), and a
 * run outside both lanes keeps the bare fixture path: `global-setup.ts` deletes
 * the fixture on entry and at teardown, so no run may share another's.
 *
 * A leaf module: the vitest config and `global-setup.ts` import it.
 */

export const LANE_ENV = 'GCO_ACCEPTANCE_LANE';

export type AcceptanceLane = 'shared' | 'private';

/**
 * The private lane: the run-tier files that build every scaffold they use and
 * never read the shared ones. `lanes.unit.test.ts` holds this list to that rule
 * both ways, so a file cannot join or leave the lane by accident.
 *
 * The `structure-*` files read no shared scaffold either, but stay in the
 * shared lane: they take seconds, and the lane is for the slow files that
 * would otherwise wait out the shared build.
 */
export const PRIVATE_LANE_FILES: readonly string[] = [
  'acceptance/tests/run-d1-schema-from-source.acceptance.test.ts',
  'acceptance/tests/run-i18n-website-runtime.acceptance.test.ts',
  'acceptance/tests/run-i18n-hy-e2e.acceptance.test.ts',
  'acceptance/tests/run-i18n-live-count-island.acceptance.test.ts',
  'acceptance/tests/run-i18n-ssr-format.acceptance.test.ts',
  'acceptance/tests/run-lefthook-add.acceptance.test.ts',
  'acceptance/tests/run-lefthook-create.acceptance.test.ts',
  'acceptance/tests/run-lefthook-mobile.acceptance.test.ts',
  'acceptance/tests/run-postgres-database.acceptance.test.ts',
  'acceptance/tests/run-scenario-matrix.acceptance.test.ts',
  'acceptance/tests/run-ui-library-checks.acceptance.test.ts',
];

/**
 * The lane this process runs, or `undefined` for a run of every file. Throws on
 * any other value, and on a private lane that would build the shared scaffolds
 * it never reads.
 */
export function acceptanceLane(env: NodeJS.ProcessEnv = process.env): AcceptanceLane | undefined {
  const value = env[LANE_ENV];
  if (value === undefined || value === '') return undefined;
  if (value !== 'shared' && value !== 'private') {
    throw new Error(`${LANE_ENV} must be "shared" or "private", not ${JSON.stringify(value)}`);
  }
  if (value === 'private' && env['GCO_SKIP_SHARED_SCAFFOLDS'] !== '1') {
    throw new Error(
      `${LANE_ENV}=private needs GCO_SKIP_SHARED_SCAFFOLDS=1: no private-lane file reads ` +
        'the shared scaffolds, so building them would only delay the lane',
    );
  }
  return value;
}

/** The vitest `include`/`exclude` additions for a lane; none for a run of every file. */
export function laneFileFilter(lane: AcceptanceLane | undefined): {
  include?: readonly string[];
  exclude?: readonly string[];
} {
  if (lane === 'private') return { include: PRIVATE_LANE_FILES };
  if (lane === 'shared') return { exclude: PRIVATE_LANE_FILES };
  return {};
}
