/**
 * Proof of work per CI step `run-ci-execution` executes: a line the step's tool
 * prints only after it ran.
 *
 * An exit code catches "always fails", not "checks nothing": a step whose script
 * was emptied, or whose tool found nothing to read, exits 0 the same. Each proof
 * below is anchored to a whole line the tool writes after doing its work, so the
 * runner's echo of the command (`$ <script body>`, make's recipe lines) never
 * satisfies it. `proof-of-work.unit.test.ts` runs every proof against the
 * captured output of its step (`fixtures/proof-of-work/`) and against that
 * step emptied, which must not satisfy it.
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

/** One step family's proof. */
export interface CiStepProof {
  /** What the proof reads, for the failure message. */
  readonly expects: string;
  /** Which discovered steps this proof is for. */
  readonly appliesTo: (step: CiStepRef) => boolean;
  /** True when `output` carries the proof. */
  readonly proves: (output: string) => boolean;
}

const lines = (output: string, re: RegExp): RegExpMatchArray[] => [
  ...withoutAnsi(output).matchAll(new RegExp(re.source, 'gm')),
];

export const CI_STEP_PROOFS: readonly CiStepProof[] = [
  {
    expects:
      "one `Everything's fine` from drizzle-kit per `drizzle-kit check: <schema>` d1-migrate ran",
    appliesTo: (s) => s.kind === 'project-script' && s.check === 'db:check' && s.dir.startsWith('edge/d1/'),
    proves: (out) => {
      const schemas = lines(out, /^drizzle-kit check: \S+$/).length;
      return schemas > 0 && lines(out, /^Everything's fine\b/).length === schemas;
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
    expects: "compose's `Network <project>_default Removed` line",
    appliesTo: (s) => s.kind === 'project-script' && s.check === 'stack:down',
    proves: (out) => lines(out, /^\s*Network \S+_default\s+Removed\s*$/).length > 0,
  },
  {
    expects:
      '`go test` package results with coverage, `generated code is up to date` (openapi-codegen-check) ' +
      'and `read_replica.sql files hold reads only` (sqlc-check)',
    appliesTo: (s) => s.kind === 'make' && s.check === 'quality',
    proves: (out) =>
      lines(out, /^ok\s+\S+\s+\S+\s+coverage: /).length > 0 &&
      lines(out, /^generated code is up to date$/).length > 0 &&
      lines(out, /^read_replica\.sql files hold reads only$/).length > 0,
  },
  {
    expects: "gco-i18n's `i18n sync: N written, N removed` summary",
    appliesTo: (s) => s.kind === 'project-script' && s.check === 'i18n:sync',
    proves: (out) => lines(out, /^i18n sync: \d+ written, \d+ removed$/).length === 1,
  },
  {
    expects: "openapi-build's `generated OpenAPI artifacts are up to date` verdict",
    appliesTo: (s) => s.kind === 'project-script' && s.check === 'build:check',
    proves: (out) => lines(out, /^generated OpenAPI artifacts are up to date$/).length > 0,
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
  {
    expects: "semgrep's `Ran N rules on M files` with M > 0",
    appliesTo: (s) => s.kind === 'project-script' && s.check === 'scan:semgrep',
    proves: (out) =>
      lines(out, /^Ran \d+ rules on (\d+) files\b/).some((m) => Number(m[1]) > 0),
  },
];

/** The proofs that apply to `step`; a step needs exactly one. */
export function ciStepProofsFor(step: CiStepRef): CiStepProof[] {
  return CI_STEP_PROOFS.filter((p) => p.appliesTo(step));
}
