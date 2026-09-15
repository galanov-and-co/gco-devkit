// The one inline constant left once Phase 2 moved the vocabulary into `issue-schema.yaml`.
//
// Every field, option, issue type, label, the organization and the project number are read
// from the loaded schema (`src/schema/vocabulary.ts`). The rationale marker is not store
// vocabulary: it is the prefix this package writes into its own comments.

/** Prefix every rationale comment carries, so grooming history is greppable. */
export const RATIONALE_MARKER = '**Grooming rationale**';
