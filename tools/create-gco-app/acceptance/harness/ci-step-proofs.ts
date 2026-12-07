/**
 * Proof of work per CI step `run-ci-execution` executes: a line the step's tool
 * prints only after it ran.
 *
 * An exit code catches "always fails", not "checks nothing": a step whose script
 * was emptied, or whose tool found nothing to read, exits 0 the same. Each proof
 * below is anchored at the start of a line (`^…`, multiline) and names what the
 * tool writes after doing its work, never the command, and is never a line the
 * tool also prints when it read nothing. The start anchor keeps pnpm's echo
 * (`$ <script body>`) out; make echoes its recipe lines with no prefix, so for
 * `make` steps it is the needle naming tool output that keeps the echo out.
 * `proof-of-work.unit.test.ts` runs every proof against the captured output of
 * its step (`fixtures/proof-of-work/`), and against outputs that must not
 * satisfy it: the step emptied (`$ true`), the step emptied with its echo still
 * naming the tool (`$ : <command>`), where the tool has one, its output when it
 * read nothing, and, for a proof of several parts, the tool's own output with
 * each part missing, so deleting a part's clause turns a test red. One pair
 * cannot be split: the manifest check prints its all-covered verdict exactly
 * when every service it discovered is `COVERED`, so its fixture (a service
 * missing) lacks both, and deleting only one of the two clauses stays green.
 *
 * One proof also reads what the slot set up. drizzle-kit's `check` prints the
 * same `Everything's fine` over an empty `migrations/` as over real ones, and
 * nothing per snapshot it read, so no line of its output shows a migration was
 * checked. The slot generates one per schema first and counts each schema's
 * `*_snapshot.json` (`d1Snapshots`); the d1 proof needs every schema the tool
 * names to have one. Its zero-migration fixture is the tool's real output with
 * a count of 0: the same text, not proven.
 *
 * The step set is DISCOVERED from the scaffold's workflows, so it can grow. A
 * step with no entry here fails its slot by name: add its proof, never a skip.
 */

import { manifestCoverageSummary, withoutAnsi } from './run.js';

/** The part of a discovered CI step a proof is chosen by. */
export interface CiStepRef {
  readonly kind: 'project-script' | 'make';
  readonly check: string;
  /** Scaffold-relative dir the step runs in (`.` = root). */
  readonly dir: string;
}

/** What the slot set up for a step, which some proofs are tied to. */
export interface CiStepContext {
  /** The compose network the slot created for `stack:down` to remove. */
  readonly composeNetwork?: string;
  /**
   * Migration snapshots (`<schema>/migrations/meta/*_snapshot.json`) per schema
   * of the d1 package `db:check` ran in, counted by the slot before running it.
   */
  readonly d1Snapshots?: Readonly<Record<string, number>>;
}

/** One step family's proof. */
export interface CiStepProof {
  /** What the proof reads, for the failure message. */
  readonly expects: string;
  /** Which discovered steps this proof is for. */
  readonly appliesTo: (step: CiStepRef) => boolean;
  /** True when `output` carries the proof. */
  readonly proves: (output: string, context: CiStepContext) => boolean;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const lines = (output: string, re: RegExp): RegExpMatchArray[] => [
  ...withoutAnsi(output).matchAll(new RegExp(re.source, 'gm')),
];

export const CI_STEP_PROOFS: readonly CiStepProof[] = [
  {
    expects:
      "one `Everything's fine` from drizzle-kit per `drizzle-kit check: <schema>` d1-migrate ran, " +
      'each schema holding a migration snapshot the slot counted',
    appliesTo: (s) => s.kind === 'project-script' && s.check === 'db:check' && s.dir.startsWith('edge/d1/'),
    proves: (out, { d1Snapshots }) => {
      const schemas = lines(out, /^drizzle-kit check: (\S+)$/);
      return (
        schemas.length > 0 &&
        lines(out, /^Everything's fine\b/).length === schemas.length &&
        schemas.every((m) => (d1Snapshots?.[m[1]!] ?? 0) > 0)
      );
    },
  },
  {
    expects: '`<schema>/schema.sql, tables.ts: up to date with the migrations` from postgres-migrate',
    appliesTo: (s) =>
      s.kind === 'project-script' && s.check === 'db:check' && s.dir.startsWith('server/postgres/'),
    proves: (out) => lines(out, /^\S+\/schema\.sql, tables\.ts: up to date with the migrations$/).length > 0,
  },
  {
    // `docker compose down` prints nothing when nothing is up; the slot creates
    // the project's default network first (see `run-ci-execution`), so the step
    // has the stack's leftover to remove, as it does in CI after `stack:up`.
    // Tied to that network's name, so another project's removal never proves it.
    expects: "compose's `Network <network> Removed` line for the network the slot created",
    appliesTo: (s) => s.kind === 'project-script' && s.check === 'stack:down',
    proves: (out, { composeNetwork }) =>
      composeNetwork !== undefined &&
      lines(out, new RegExp(`^\\s*Network ${escapeRegExp(composeNetwork)}\\s+Removed\\s*$`)).length > 0,
  },
  {
    // Proves `test-cover` and `openapi-codegen-check` only. `fmt-check`, `lint`
    // and `build` print no line of their own when they pass (golangci-lint has
    // its own row in `run-go-checks`), and `sqlc-check` prints `read_replica.sql
    // files hold reads only` over zero files, which is every fresh scaffold: no
    // template ships a `read_replica.sql`.
    expects:
      '`go test` package results with coverage and `generated code is up to date` (openapi-codegen-check)',
    appliesTo: (s) => s.kind === 'make' && s.check === 'quality',
    proves: (out) =>
      lines(out, /^ok\s+\S+\s+\S+\s+coverage: /).length > 0 &&
      lines(out, /^generated code is up to date$/).length > 0,
  },
  {
    // The slot gives the step a pull request's merge checkout (`run-ci-execution`): on any other event it prints
    // `nothing compared` and exits 0, and a host whose base holds no class directory passes comparing `none`.
    expects: "the host's `db:check-base: passes: compared <Class>` naming at least one class",
    appliesTo: (s) => s.kind === 'project-script' && s.check === 'db:check-base',
    proves: (out) => lines(out, /^db:check-base: passes: compared (?!none\b)\S/).length === 1,
  },
  {
    expects: "gco-i18n's `i18n sync: N written, N removed` summary",
    appliesTo: (s) => s.kind === 'project-script' && s.check === 'i18n:sync',
    proves: (out) => lines(out, /^i18n sync: \d+ written, \d+ removed$/).length === 1,
  },
  {
    // The verdict alone is also what a config with no spec prints: an empty dist
    // equals an empty dist. Redocly's bundle lines show a spec was built.
    expects:
      "redocly's `Created a bundle for <spec>` and openapi-build's `generated OpenAPI artifacts are up to date`",
    appliesTo: (s) => s.kind === 'project-script' && s.check === 'build:check',
    proves: (out) =>
      lines(out, /^(?:📦 )?Created a bundle for \S+ at \S+/).length > 0 &&
      lines(out, /^generated OpenAPI artifacts are up to date$/).length > 0,
  },
  {
    expects: "the manifest check's summary: services discovered, all covered",
    appliesTo: (s) => s.kind === 'project-script' && s.check === 'openapi:manifest:check',
    proves: (out) => {
      const summary = manifestCoverageSummary(out);
      return (
        summary !== undefined &&
        summary.discovered > 0 &&
        summary.covered.length === summary.discovered &&
        summary.allCovered
      );
    },
  },
];

/** The proofs that apply to `step`; a step needs exactly one. */
export function ciStepProofsFor(step: CiStepRef): CiStepProof[] {
  return CI_STEP_PROOFS.filter((p) => p.appliesTo(step));
}
