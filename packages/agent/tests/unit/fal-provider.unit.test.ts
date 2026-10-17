// fal's provider declaration and the checks createAgent makes with it (RFC §7.1, D15, D28).
import { describe, expect, it } from 'vitest';

import { PRICES } from '../../src/providers/fal/prices.js';
import { fal } from '../../src/providers/fal/provider.js';
import { serverRegistry } from '../../src/registry.server.js';
import { createAgent } from '../../src/server.js';
import { fakePi } from '../fake/built.js';

describe('the fal provider', () => {
  it('declares text over its OpenRouter endpoint, with the Key scheme, and images', () => {
    expect(fal).toEqual({
      id: 'fal',
      serves: ['text', 'image'],
      text: {
        protocol: 'openai-chat',
        flavour: 'openrouter',
        baseUrl: 'https://fal.run/openrouter/router/openai/v1',
        authScheme: 'Key',
        headers: { 'x-app-fal-disable-fallback': '1' },
        prices: PRICES,
      },
    });
  });

  it('is the server registry’s one provider', () => {
    expect(serverRegistry.providers).toEqual([fal]);
  });

  it('createAgent takes Pi on fal with a key passed in code', () => {
    expect(() =>
      createAgent({ harnesses: { pi: fakePi({ provider: 'fal', apiKey: 'a-key' }).harness } }),
    ).not.toThrow();
  });

  it('createAgent refuses a provider it does not know, naming the known ones', () => {
    expect(() =>
      createAgent({ harnesses: { pi: fakePi({ provider: 'x', apiKey: 'a-key' }).harness } }),
    ).toThrow("unknown provider 'x': known providers are fal");
  });

  it('createAgent refuses an empty key', () => {
    expect(() =>
      createAgent({ harnesses: { pi: fakePi({ provider: 'fal', apiKey: '' }).harness } }),
    ).toThrow('pi: apiKey must be a non-empty string');
  });
});
