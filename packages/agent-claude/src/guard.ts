// The subscription guard: before the first prompt, the CLI's `accountInfo()` must name an Anthropic login with a
// subscription. A probe (tests/live/claude-account.probe.ts) read the fields: under the stored login `apiProvider:
// 'firstParty'` with a `subscriptionType`; under `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or
// `CLAUDE_CODE_OAUTH_TOKEN`, still `firstParty` but no `subscriptionType`, and an `apiKeySource` or `tokenSource` (SDK
// 0.3.283). The guard requires a subscription type and neither source.
import type { AccountInfo } from '@anthropic-ai/claude-agent-sdk';

/** Why the session must not run on this account, or `undefined` for a subscription login. */
export function subscriptionRefusal(info: AccountInfo): string | undefined {
  if (info.apiProvider !== 'firstParty') {
    return `not a subscription login: the API backend is ${info.apiProvider ?? 'not reported'}`;
  }
  if (!info.subscriptionType) {
    const source = info.apiKeySource ?? info.tokenSource ?? 'not reported';
    return `not a subscription login: no subscription type (credential source ${source})`;
  }
  // The stored login reports neither source; a credential variable reports one.
  const source = info.apiKeySource ?? info.tokenSource;
  if (source !== undefined) return `not a subscription login: credential source ${source}`;
  return undefined;
}
