// fal's declaration, as pure data (D28): what the provider serves, text over fal's OpenRouter route and images over
// its queue (media.ts), and its text endpoint.
import { PRICES } from './prices.js';
import type { ProviderDeclaration } from '../../contracts.js';

export const fal = {
  id: 'fal',
  serves: ['text', 'image'],
  text: {
    protocol: 'openai-chat',
    flavour: 'openrouter',
    baseUrl: 'https://fal.run/openrouter/router/openai/v1',
    // fal takes `Authorization: Key <key>`, not a bearer token.
    authScheme: 'Key',
    // So fal never serves a request on another model than the one asked (decision 8, D17 R3 (1)).
    headers: { 'x-app-fal-disable-fallback': '1' },
    prices: PRICES,
  },
} as const satisfies ProviderDeclaration;
