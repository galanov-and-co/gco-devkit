/**
 * `pnpm i18n:pseudo:status` — the armed/disarmed state of every pseudo-locale
 * gate, in one report.
 *
 * WHY IT EXISTS. Some of the gates below no-op, by design, when the manifest
 * declares no pseudo-locale: each of them reads `i18n.locales`, finds nothing to
 * do, prints a named reason and exits 0. That is correct for a project that never
 * wanted one — and it means a SINGLE edit to `.gco.spec.json` turns EVERY
 * declaration-gated check off at once while every pipeline stays green. The rest
 * can be turned off by deleting a file. Nothing else in the project answers "are
 * they on?", because each gate only ever speaks for itself.
 *
 * No count is written down here, deliberately: `GATES` below is the register, the
 * report prints the partition at runtime, and a number in this docblock would go
 * stale the day a gate is added — silently, because prose is what no gate reads.
 *
 * WHAT IT ANSWERS, AND WHAT IT DOES NOT. This reports WIRING: whether each gate
 * is present and reachable on this project, in this mode, under this
 * declaration. It does not run any of them, and it is not evidence that a gate
 * would catch the defect it exists for — that is what the gates' own inversion
 * proofs are for. A report that confirmed itself would be worth nothing.
 *
 * Three states, and the middle one is the whole point:
 *
 *  - **armed** — wired, applicable, and it will run.
 *  - **disarmed** — this gate APPLIES to the project as configured and still
 *    will not run, because the script or file it is reached through is gone.
 *    That is the failure this script exists to name, and it is what makes the
 *    process exit non-zero.
 *  - **inapplicable** — it cannot run and that is a recorded decision, not a
 *    defect: no pseudo-locale is declared, or the frontend is in SSR mode where
 *    `astro build` emits no HTML for an artifact sweep to read. Always carries
 *    its reason.
 *
 * NOT EVERY GATE IS DECLARATION-GATED, and the split was checked against each
 * gate's own source rather than inferred from its name. The layout inflation
 * assertion inflates every rendered text node and needs no locale; the transform
 * property tests grade the generator itself; and the negotiation companion
 * assertion states its property as an implication that holds whether or not a
 * pseudo-locale is declared. All three grade a project that declares none, so
 * reporting them `inapplicable` there would be a false statement about a gate
 * that runs.
 */

// Sibling, then `../../src/**`, then `../` — matching `leak-sweep-cli.ts`. The
// ORDER is load-bearing: a violation of `import/order` does not report here, it
// CRASHES `eslint .` at exit 2 with a TypeError and no findings at all, for the
// whole project (eslint-plugin-import 2.32 on ESLint 10).
import { MANIFEST_FILENAME, type Declaration } from './pseudo-catalog.ts';
import { isPseudoLocale } from '../../src/i18n/locale-choices.ts';
import type { FrontendMode } from '../frontend-mode.ts';

/** The rule the gates in this report enforce between them. */
export const PSEUDO_STATUS_RULE = 'portfolio/rules/i18n.md §§2–3';

/**
 * Surfaces this report says NOTHING about. Printed with every run, because the
 * one way a status report does harm is by being read as broader than it is.
 */
export const BLIND_SPOTS: readonly string[] = [
  'MOBILE — this script runs in a frontend component and reads only its own wiring. ' +
    "A mobile component's exclusion of the pseudo-locale (no catalog, no static import, no " +
    'expo-localization entry) is reconciled by `pnpm exec gco-doctor --rule i18n`, not here',
  'CI — an armed gate is one this project would run; whether a pipeline actually invokes it ' +
    'is the shared workflow’s business. A repository scaffolded before a gate existed receives ' +
    'the workflow but has no script for it, and the workflow skips that step',
  'BEHAVIOUR — this reports wiring, never that a gate would catch its defect class',
];

export type GateState = 'armed' | 'disarmed' | 'inapplicable';

/** One gate's verdict. `reason` is required on every state, never only failures. */
export interface GateStatus {
  readonly id: string;
  /** The defect class this gate exists to catch, for a reader who does not know it. */
  readonly catches: string;
  readonly state: GateState;
  readonly reason: string;
}

/** Everything the verdicts are computed from — resolved by the caller, never read here. */
export interface StatusInput {
  readonly declaration: Declaration;
  readonly mode: FrontendMode;
  /** Script names present in the component's `package.json`. */
  readonly scripts: readonly string[];
  /** Component-relative paths of the gate FILES that exist. */
  readonly files: readonly string[];
}

export interface StatusReport {
  /** The declared pseudo-locale, or `null` when the project declares none. */
  readonly pseudoLocale: string | null;
  readonly mode: FrontendMode;
  readonly gates: readonly GateStatus[];
  readonly disarmed: readonly GateStatus[];
  readonly status: 'armed' | 'disarmed';
}

/** How one gate is reached, and what turns it off. */
interface GateSpec {
  readonly id: string;
  readonly catches: string;
  /**
   * What must exist for the gate to be reachable at all, and how to say it is
   * missing. A script name, or a component-relative file path.
   */
  readonly requires: { readonly kind: 'script' | 'file'; readonly name: string };
  /** True when the gate reads `i18n.locales` and no-ops without a pseudo-locale. */
  readonly needsPseudoLocale: boolean;
  /** True when the gate reads `dist/`, which SSR mode leaves empty. */
  readonly needsBuiltHtml: boolean;
}

/**
 * The registry.
 *
 * `pseudo-status.unit.test.ts` holds ONE of its two directions: every entry here
 * must point at something the frontend template actually ships, so a registry
 * entry cannot rot into a dead pointer that reports `disarmed` forever. The
 * other direction — a NEW pseudo-locale gate added to the project and not added
 * here — is not mechanically covered, and saying so is the point: this report
 * covers the gates it lists, and adding a gate means adding it here.
 */
export const GATES: readonly GateSpec[] = [
  {
    id: 'i18n:pseudo:check',
    catches: 'a hand-edited or stale pseudo catalog',
    requires: { kind: 'script', name: 'i18n:pseudo:check' },
    needsPseudoLocale: true,
    needsBuiltHtml: false,
  },
  {
    id: 'i18n:leak-sweep',
    catches: 'the pseudo-locale reaching a user-facing surface in the built site',
    requires: { kind: 'script', name: 'i18n:leak-sweep' },
    needsPseudoLocale: true,
    needsBuiltHtml: true,
  },
  {
    id: 'i18n:string-coverage',
    catches: 'user-facing text that never reached the message catalog',
    requires: { kind: 'script', name: 'i18n:string-coverage' },
    needsPseudoLocale: true,
    needsBuiltHtml: true,
  },
  {
    id: 'pseudo-negotiation.unit.test.ts',
    catches:
      'the pseudo-locale being negotiable from a header or a cookie — surfaces that leave no artifact',
    requires: { kind: 'file', name: 'src/i18n/pseudo-negotiation.unit.test.ts' },
    // NOT declaration-gated, and this was checked against the file rather than
    // assumed from its name. Its negatives ("an `en-XA` header does not resolve
    // it") are real on a project that declares none, and its two-views assertion
    // is written as an IMPLICATION that holds in both states. Marking it
    // `inapplicable` there would be the report making a false statement about a
    // gate that runs — worse than not listing it.
    needsPseudoLocale: false,
    needsBuiltHtml: false,
  },
  {
    id: 'layout-inflation.vrt.test.ts',
    catches: 'containers that break under longer text, including server-fetched data',
    requires: { kind: 'file', name: 'tests/vrt/layout-inflation.vrt.test.ts' },
    needsPseudoLocale: false,
    needsBuiltHtml: false,
  },
  {
    id: 'pseudo-transform.unit.test.ts',
    catches: 'the generator degrading — lost accents, lost padding, a mangled placeholder',
    requires: { kind: 'file', name: 'scripts/i18n/pseudo-transform.unit.test.ts' },
    needsPseudoLocale: false,
    needsBuiltHtml: false,
  },
];

/** The declared pseudo-locale, or `null`. Mirrors `planFor`'s question. */
function declaredPseudoLocale(declaration: Declaration): string | null {
  return declaration.locales.find((tag) => isPseudoLocale(tag)) ?? null;
}

function present(spec: GateSpec, input: StatusInput): boolean {
  return spec.requires.kind === 'script'
    ? input.scripts.includes(spec.requires.name)
    : input.files.includes(spec.requires.name);
}

/**
 * Resolve every gate's state.
 *
 * Throws on an empty registry: a report over no gates is "all armed" by
 * vacuity, and it would exit 0 while proving nothing — the exact shape every
 * other gate in this project carries a denominator against.
 */
export function statusFor(input: StatusInput): StatusReport {
  if (GATES.length === 0) {
    throw new Error('the pseudo-locale gate registry is empty — this report would be vacuous');
  }

  const pseudoLocale = declaredPseudoLocale(input.declaration);

  const gates = GATES.map((spec): GateStatus => {
    // APPLICABILITY FIRST, then presence. A gate that cannot run today is
    // `inapplicable` whether or not it is wired, because its absence is not a
    // defect until something asks it to run — and reporting a project as
    // disarmed for a pseudo-locale it never declared is exactly the punishment
    // every no-op layer in this repo exists to avoid. The consequence, stated so
    // nobody reads more into a green run: on a project declaring no
    // pseudo-locale, this report does not tell you the three declaration-gated
    // gates are still there.
    if (spec.needsPseudoLocale && pseudoLocale === null) {
      return {
        id: spec.id,
        catches: spec.catches,
        state: 'inapplicable',
        reason:
          `${MANIFEST_FILENAME} declares no pseudo-locale ` +
          `(i18n.locales = [${input.declaration.locales.join(', ')}]) — this gate no-ops`,
      };
    }

    if (spec.needsBuiltHtml && input.mode === 'ssr') {
      return {
        id: spec.id,
        catches: spec.catches,
        state: 'inapplicable',
        reason:
          "this frontend is in SSR mode (`output: 'server'`), where the scaffold's pages carry " +
          'no `prerender` export and `astro build` emits no HTML to read — this gate skips by name',
      };
    }

    if (!present(spec, input)) {
      const what = spec.requires.kind === 'script' ? 'package.json script' : 'file';
      return {
        id: spec.id,
        catches: spec.catches,
        state: 'disarmed',
        reason: `the ${what} \`${spec.requires.name}\` is missing from this component`,
      };
    }

    return {
      id: spec.id,
      catches: spec.catches,
      state: 'armed',
      reason: spec.needsPseudoLocale
        ? `runs against the declared pseudo-locale \`${pseudoLocale}\``
        : 'runs on every project, with or without a declared pseudo-locale',
    };
  });

  const disarmed = gates.filter((gate) => gate.state === 'disarmed');
  return {
    pseudoLocale,
    mode: input.mode,
    gates,
    disarmed,
    status: disarmed.length > 0 ? 'disarmed' : 'armed',
  };
}

/** The human-readable report. One line per gate, then the blind spots. */
export function formatReport(report: StatusReport): string {
  const counts = {
    armed: report.gates.filter((g) => g.state === 'armed').length,
    disarmed: report.disarmed.length,
    inapplicable: report.gates.filter((g) => g.state === 'inapplicable').length,
  };

  const headline =
    report.pseudoLocale === null
      ? `no pseudo-locale declared; frontend mode ${report.mode}`
      : `pseudo-locale \`${report.pseudoLocale}\` declared; frontend mode ${report.mode}`;

  const lines = [
    `${headline} — ${counts.armed} armed, ${counts.disarmed} DISARMED, ` +
      `${counts.inapplicable} inapplicable, of ${report.gates.length} gates (${PSEUDO_STATUS_RULE})`,
    ...report.gates.map(
      (gate) =>
        `  [${gate.state.toUpperCase()}] ${gate.id} — catches ${gate.catches}: ${gate.reason}`,
    ),
    'This report covers WIRING only. It says nothing about:',
    ...BLIND_SPOTS.map((spot) => `  - ${spot}`),
  ];

  if (report.status === 'disarmed') {
    lines.push(
      `${counts.disarmed} gate(s) apply to this project and cannot run. Restore the missing ` +
        `script or file — or, where the gate is one the declaration switches on, remove the ` +
        `pseudo-locale from ${MANIFEST_FILENAME} and let it report inapplicable. A gate that ` +
        'applies and is absent is the state this report exists to refuse',
    );
  }

  return lines.join('\n');
}
