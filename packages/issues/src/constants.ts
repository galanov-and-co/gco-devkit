// The work-store vocabulary, inline for exactly one phase.
//
// Phase 2 of `devkit/planning/20260830-work-tracking-package/plan.md` moves every constant
// here into `issue-schema.yaml` and deletes this file's copies. Until then
// `portfolio/rules/work-tracking.md` §3 restates the same vocabulary in prose, and
// nothing keeps the two in step — change a field vocabulary in both, in one change.

/** The organisation that owns the project and every in-scope repository. */
export const OWNER = 'galanov-and-co';

/** `GCO Portfolio`, org project number 6. */
export const PROJECT_NUMBER = 6;

/** Removed the moment `Groomed` is stamped; a query fallback until then. */
export const TRIAGE_LABEL = 'needs-triage';

/** Prefix every rationale comment carries, so grooming history is greppable. */
export const RATIONALE_MARKER = '**Grooming rationale**';

/**
 * The closed vocabularies, enforced before a single `gh` call is made.
 *
 * Every field here is one a view or a tool gate reads back. `Priority` ranks the board and
 * `Effort` sizes it; a field nothing reads is a field this constant should not carry.
 */
export const FIELD_VALUES = {
  Priority: ['P0', 'P1', 'P2', 'P3'],
  Effort: ['XS', 'S', 'M', 'L'],
} as const satisfies Record<string, readonly string[]>;

/** Org-level issue types; they carry the type axis so nothing is synced across repos. */
export const ISSUE_TYPES = ['Task', 'Bug', 'Feature'] as const;

/** Statuses `ready` will not write over, because each is already at or past `Ready`. */
export const PAST_READY = ['In Progress', 'Done'] as const;
