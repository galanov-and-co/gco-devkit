// Claude's error kinds (D6, D15, D19, D29 S1). A turn ends in error on a result with `is_error: true`, its kind from
// the last typed `error` of an `is_api_error_message` assistant message before it, `transient` with none; a limit
// carries the last `rate_limit_event`'s reset time; a refusal message ends the session; an iterator throw with no
// result before it is `transient`. No message names a delay before our retry, so no error carries `retryAfterMs`
// (SDK 0.3.283: `SDKAPIRetryMessage.retry_delay_ms` is the CLI's own retry inside the turn). A session reports one
// error at most: whatever follows the first adds none.
import type {
  SDKMessage,
  SDKRateLimitInfo,
  SDKResultMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { AgentError, type ErrorKind } from '@galanov-and-co/agent/harness';

const KINDS: Readonly<Record<string, ErrorKind>> = {
  authentication_failed: 'auth',
  oauth_org_not_allowed: 'auth',
  account_on_hold: 'auth',
  verification_required: 'auth',
  cloud_credential_error: 'auth',
  rate_limit: 'limit',
  billing_error: 'limit',
  overloaded: 'transient',
  server_error: 'transient',
  model_not_found: 'invalid',
  invalid_request: 'invalid',
};

/** D15's table: the kind of a typed `SDKAssistantMessageError`; any value it does not list is `unknown`. */
export function typedErrorKind(error: string): ErrorKind {
  return Object.hasOwn(KINDS, error) ? KINDS[error]! : 'unknown';
}

export interface ClaudeErrorsOptions {
  /** The session asked for structured output. */
  readonly output: boolean;
  /** The session started with `spec.resumeId`. */
  readonly resumed: boolean;
}

/** The typed error on an API-error assistant message; `is_api_error_message` is present at runtime only. */
function typedError(message: SDKMessage): string | undefined {
  if (message.type !== 'assistant') return undefined;
  const flagged = (message as { is_api_error_message?: boolean }).is_api_error_message === true;
  return flagged && typeof message.error === 'string' ? message.error : undefined;
}

function resultText(result: SDKResultMessage): string {
  if (result.subtype === 'success') return result.result;
  return result.errors.length > 0 ? result.errors.join('; ') : result.subtype;
}

/** One session's error tracking: the adapter feeds it every SDK message, each result and the iterator's throw. */
export class ClaudeErrors {
  private readonly options: ClaudeErrorsOptions;
  private typed: string | undefined;
  private rateLimit: SDKRateLimitInfo | undefined;
  private reported = false;

  constructor(options: ClaudeErrorsOptions) {
    this.options = options;
  }

  /** Every message but a result: notes typed errors and limits; a refusal is the session's error. */
  observe(message: SDKMessage): AgentError | undefined {
    if (message.type === 'rate_limit_event') this.rateLimit = message.rate_limit_info;
    const typed = typedError(message);
    if (typed !== undefined) this.typed = typed;
    const refused =
      message.type === 'system' &&
      (message.subtype === 'model_refusal_no_fallback' ||
        message.subtype === 'model_refusal_fallback');
    return refused ? this.report(new AgentError('refusal', message.content)) : undefined;
  }

  /**
   * A result: the turn's error, or `undefined` when the turn succeeded. `acknowledged`: the attempt's init came
   * before it; a resumed start's `error_during_execution` with none is a transcript the CLI could not load (D15).
   */
  result(result: SDKResultMessage, acknowledged: boolean): AgentError | undefined {
    const typed = this.typed;
    this.typed = undefined;
    if (this.options.resumed && !acknowledged && result.subtype === 'error_during_execution') {
      return this.report(new AgentError('invalid', 'transcript not found'));
    }
    if (result.subtype === 'error_max_structured_output_retries') {
      return this.report(new AgentError('invalid_output', resultText(result)));
    }
    if (result.is_error) {
      if (typed === undefined) return this.report(new AgentError('transient', resultText(result)));
      const kind = typedErrorKind(typed);
      const resetsAt = kind === 'limit' ? this.resetsAt() : undefined;
      return this.report(
        new AgentError(kind, resultText(result), resetsAt === undefined ? {} : { resetsAt }),
      );
    }
    if (this.options.output && result.subtype === 'success' && result.structured_output == null) {
      return this.report(new AgentError('invalid_output', 'the model gave no structured output'));
    }
    return undefined;
  }

  /** The SDK iterator threw: `transient` unless the session already reported its error. */
  thrown(error: unknown): AgentError | undefined {
    const message = error instanceof Error ? error.message : String(error);
    return this.report(new AgentError('transient', message));
  }

  private resetsAt(): string | undefined {
    const seconds = this.rateLimit?.resetsAt;
    return seconds === undefined ? undefined : new Date(seconds * 1000).toISOString();
  }

  private report(error: AgentError): AgentError | undefined {
    if (this.reported) return undefined;
    this.reported = true;
    return error;
  }
}
