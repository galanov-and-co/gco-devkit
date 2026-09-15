import type { Effort } from './types.js';

function assertNever(value: never): never {
  throw new Error(`effort.ts: unhandled Effort "${String(value)}"`);
}

/**
 * `effort` as Claude's Agent SDK `--effort` value. Both vendors accept the
 * same five names (runtime RFC §20 premises table), so this is an identity
 * map today — kept as an exhaustive `switch` so a sixth name added to
 * `Effort` fails the build here rather than silently passing through.
 */
export function toClaude(effort: Effort): string {
  switch (effort) {
    case 'low':
      return 'low';
    case 'medium':
      return 'medium';
    case 'high':
      return 'high';
    case 'xhigh':
      return 'xhigh';
    case 'max':
      return 'max';
    default:
      return assertNever(effort);
  }
}

/** `effort` as Codex's `model_reasoning_effort` value. Same five names, same identity map. */
export function toCodex(effort: Effort): string {
  switch (effort) {
    case 'low':
      return 'low';
    case 'medium':
      return 'medium';
    case 'high':
      return 'high';
    case 'xhigh':
      return 'xhigh';
    case 'max':
      return 'max';
    default:
      return assertNever(effort);
  }
}
