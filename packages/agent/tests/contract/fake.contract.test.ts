// The contract suite on the fake (D2, D3): its scripts stand in for recordings. `fake` declares every capability and
// runs every case; `fake-limited` declares none of the optional ones, so each case needing one is refused loudly.
import { byDesign as limitedByDesign } from './by-design/fake-limited.js';
import { byDesign as fakeByDesign } from './by-design/fake.js';
import { contractSuite } from './suite.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import { fakeAdapter } from '../fake/contract.js';
import { testProvider } from '../fake/provider.js';

contractSuite(fakeAdapter(fakeDeclaration({ id: 'fake' })), 'replay', { byDesign: fakeByDesign });

contractSuite(
  fakeAdapter(
    fakeDeclaration({
      id: 'fake-limited',
      auth: ['apiKey'],
      textProtocols: ['openai-chat'],
      toolLevels: [],
      structuredOutput: false,
      workspace: false,
      mcp: false,
      midTurnInput: false,
      steerRefusal: false,
    }),
    { auth: { provider: 'test', apiKey: 'test-key' }, providers: [testProvider] },
  ),
  'replay',
  { byDesign: limitedByDesign },
);
