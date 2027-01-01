// The loaded issue schema's types, and the vocabularies the JSON Schema constrains.
//
// NO DISPLAY STRING LIVES IN CODE. What code names is a KEY (`in-progress`, `p0`,
// `needs-triage`) or a ROLE (`startable`, `post-promotion`); the display name GitHub's UI
// owns is data, read from `issue-schema.yaml` and matched against the live store.

/** Every role an option, a field or a label may carry. Consumer-neutral. */
export const ROLES = [
  'entry-state',
  'startable',
  'post-promotion',
  'terminal',
  'ordering',
  'grooming',
  'grooming-gate',
  'human-gated',
  'pr-check-exempt',
] as const;
export type Role = (typeof ROLES)[number];

/** The two non-verb writers. A writer is otherwise a verb, with its flags. */
export const NON_VERB_WRITERS = ['hand', 'github'] as const;

export const FIELD_LOCATIONS = ['project_field', 'issue_field'] as const;
export type FieldLocation = (typeof FIELD_LOCATIONS)[number];

export const FIELD_TYPES = ['single_select', 'date', 'text', 'number'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export type VerifyMode = 'exact' | 'exists';

/**
 * The keys this package's code references. Each must resolve in the loaded schema — the
 * loader refuses a schema that drops one — so a key renamed in the YAML fails at load, not
 * at the first write that needed it.
 */
export const CODE_KEYS = {
  fields: {
    status: 'status',
    priority: 'priority',
    effort: 'effort',
    groomed: 'groomed',
  },
  labels: {
    triage: 'needs-triage',
    /** The escalation marker `set --escalate` applies and `set --resolve` removes. */
    escalation: 'needs-human',
    /** Who filed the issue: `capture` and `add` leave it carrying exactly one of the two. */
    fromHuman: 'from-human',
    fromAgent: 'from-agent',
  },
  issueTypes: {
    /** What `capture` files when `--type` is not given. */
    default: 'task',
  },
  statusOptions: {
    /** `ready --issue` warns that promoting a blocked item did not clear its blocker. */
    blocked: 'blocked',
  },
} as const;

export type FieldKey = (typeof CODE_KEYS.fields)[keyof typeof CODE_KEYS.fields];

export interface SchemaOption {
  key: string;
  name: string;
  description?: string;
  color?: string;
  roles: Role[];
  writtenBy: string[];
}

export interface SchemaField {
  key: string;
  name: string;
  description?: string;
  location: FieldLocation;
  type: FieldType;
  roles: Role[];
  /** Issue-type keys an issue field is pinned to. */
  pinnedTo: string[];
  verify: VerifyMode;
  writtenBy: string[];
  /** Present, and non-empty, exactly when `type` is `single_select`. */
  options?: SchemaOption[];
}

export interface SchemaIssueType {
  key: string;
  name: string;
  description?: string;
  verify: 'exists';
  writtenBy: string[];
}

export interface SchemaLabel {
  key: string;
  name: string;
  /** Always `all`: every repository GitHub does not mark archived, less `exclude`. */
  scope: 'all';
  exclude: string[];
  roles: Role[];
  means?: string;
  color: string;
  description?: string;
  appliedBy: string[];
  removedBy: string[];
  verify: 'exists';
}

/** One of the project's built-in workflows, by the name its Workflows page shows. */
export interface SchemaWorkflow {
  name: string;
  enabled: boolean;
}

/** `issue-schema.yaml`, validated, with every key derived and every list defaulted. */
export interface IssueSchema {
  version: 1;
  organization: string;
  project: { number: number; name: string };
  fields: SchemaField[];
  issueTypes: SchemaIssueType[];
  labels: SchemaLabel[];
  /** In declared order; empty when the schema declares no `workflows:` block. */
  workflows: SchemaWorkflow[];
}
