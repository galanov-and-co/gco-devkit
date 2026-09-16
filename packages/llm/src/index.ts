// The public surface is deliberately narrow: prompt, classifyError, models,
// resultSizeMeta, and the types they use. effort.ts's toClaude/toCodex and
// usage.ts's normalise/raw usage shapes are vendor plumbing internal to
// prompt.ts (Phase 2) — a caller never sees a vendor flag or a vendor's own
// field names (phase-1-llm-foundation.md: "callers see prompt(),
// classifyError(), models(), and types; they never see a vendor flag").
// resultSizeMeta is the one deliberate exception: a caller that runs its own
// MCP server (the wiki server's tools/list) needs the same Claude
// `anthropic/maxResultSizeChars` conversion this package already applies
// inbound via `Tooling.maxResultTokens`, without restating the vendor's
// characters-per-token constant itself (C7 of the wiki retrieval follow-up
// plan, `devkit/planning/20260828-wiki-context-retrieval/retrieval-quality-follow-up.md`).
export { classifyError } from './errors.js';
export { prompt } from './prompt.js';
export { models } from './routing.js';
// The Claude `_meta['anthropic/maxResultSizeChars']` conversion and its
// 500,000-character bound (C7 of the wiki retrieval follow-up plan): the one
// module a server or other caller reaches for instead of restating the
// four-characters-per-token math itself.
export { resultSizeMeta } from './backends/claude.js';
export type { Cell, RoutedCell } from './routing.js';
export type {
  Provider,
  Effort,
  Category,
  JsonSchema,
  ToolResult,
  Tool,
  McpServerSpec,
  Tooling,
  Usage,
  PromptArgs,
  TurnEvent,
  ClassifiedError,
} from './types.js';
