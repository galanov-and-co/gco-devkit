// fal's declaration, as pure data (D28): what the provider serves and its text endpoint, fal's OpenRouter route.
import type { ProviderDeclaration } from '../../contracts.js';

export const fal = {
  id: 'fal',
  serves: ['text'],
  text: {
    protocol: 'openai-chat',
    flavour: 'openrouter',
    baseUrl: 'https://fal.run/openrouter/router/openai/v1',
    // fal takes `Authorization: Key <key>`, not a bearer token.
    authScheme: 'Key',
  },
} as const satisfies ProviderDeclaration;
