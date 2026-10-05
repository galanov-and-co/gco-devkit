// Test provider declarations (D2): one serving text, one serving text and image, one serving only image. Test-only.
import type { ProviderDeclaration } from '../../src/contracts.js';

export const testProvider = {
  id: 'test',
  serves: ['text'],
  text: {
    protocol: 'openai-chat',
    flavour: 'test',
    baseUrl: 'http://127.0.0.1:9/v1',
    authScheme: 'bearer',
  },
} as const satisfies ProviderDeclaration;

export const imageOnlyProvider = {
  id: 'test-image',
  serves: ['image'],
  text: null,
} as const satisfies ProviderDeclaration;

export const mediaProvider = {
  id: 'test-media',
  serves: ['text', 'image'],
  text: {
    protocol: 'openai-chat',
    flavour: 'test',
    baseUrl: 'http://127.0.0.1:9/v1',
    authScheme: 'bearer',
  },
} as const satisfies ProviderDeclaration;
