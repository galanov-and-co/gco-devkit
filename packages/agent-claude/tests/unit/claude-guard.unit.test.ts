// The subscription guard (D15) on the step 3.7 probe's `accountInfo()` readings: the stored login passes, and each
// credential variable, set to a dummy value, is refused.
import type { AccountInfo } from '@anthropic-ai/claude-agent-sdk';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { RECORDINGS_DIR } from '../../../agent/tests/contract/record.js';
import { subscriptionRefusal } from '../../src/guard.js';

const reading = (variant: string): AccountInfo => {
  const file = join(RECORDINGS_DIR, 'claude', `guard-${variant}.json`);
  const recording = JSON.parse(readFileSync(file, 'utf8')) as {
    source: string;
    frames: { accountInfo?: AccountInfo }[];
  };
  expect(recording.source).toBe('probe');
  const info = recording.frames.find((frame) => frame.accountInfo)?.accountInfo;
  if (!info) throw new Error(`${file} holds no accountInfo frame`);
  return info;
};

describe('the Claude subscription guard', () => {
  it('passes the stored login', () => {
    expect(subscriptionRefusal(reading('login'))).toBeUndefined();
  });

  it.each(['anthropic-api-key', 'anthropic-auth-token', 'claude-code-oauth-token'])(
    'refuses the probe reading under %s',
    (variant) => {
      expect(subscriptionRefusal(reading(variant))).toMatch(/not a subscription login/);
    },
  );

  it('refuses another API backend, and an empty subscription type', () => {
    const login = reading('login');
    expect(subscriptionRefusal({ ...login, apiProvider: 'bedrock' })).toMatch(/bedrock/);
    expect(subscriptionRefusal({ ...login, subscriptionType: '' })).toMatch(/no subscription/);
    const noProvider: AccountInfo = { ...login };
    delete noProvider.apiProvider;
    expect(subscriptionRefusal(noProvider)).toMatch(/not a subscription login/);
  });

  it('refuses a subscription login that also reports an API key source (step 3.7)', () => {
    const login = reading('login');
    expect(subscriptionRefusal({ ...login, apiKeySource: 'ANTHROPIC_API_KEY' })).toMatch(
      /credential source ANTHROPIC_API_KEY/,
    );
  });

  it('refuses a subscription login that also reports a token source (step 3.7)', () => {
    const login = reading('login');
    expect(subscriptionRefusal({ ...login, tokenSource: 'CLAUDE_CODE_OAUTH_TOKEN' })).toMatch(
      /credential source CLAUDE_CODE_OAUTH_TOKEN/,
    );
  });
});
