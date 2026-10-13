// What a Worker's host could hold that the edge build must not use: the credential variables Pi's providers read
// and the three the `openai` client reads from `process.env` (its organization, its project and its log level).
// The `workerd` tests give each to the Worker as a binding, which `process.env` then holds, and assert that no
// value reaches a request's URL, headers or body.
export const HOST_DECOYS: Readonly<Record<string, string>> = {
  FAL_KEY: 'decoy-FAL_KEY',
  OPENROUTER_API_KEY: 'decoy-OPENROUTER_API_KEY',
  OPENAI_ORG_ID: 'decoy-OPENAI_ORG_ID',
  OPENAI_PROJECT_ID: 'decoy-OPENAI_PROJECT_ID',
  OPENAI_LOG: 'decoy-OPENAI_LOG',
};

/** The decoys whose value `text` holds. */
export const decoysIn = (text: string): string[] =>
  Object.entries(HOST_DECOYS).flatMap(([name, value]) => (text.includes(value) ? [name] : []));
