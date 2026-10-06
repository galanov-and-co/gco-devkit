// fal's declaration, as pure data (D28): what the provider serves, text over fal's OpenRouter route and images over
// its queue (media.ts), and its text endpoint.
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
  },
} as const satisfies ProviderDeclaration;
