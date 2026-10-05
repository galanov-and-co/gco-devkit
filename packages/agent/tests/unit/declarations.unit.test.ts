// The readable overview of what each harness and provider supports (D28): an adapter phase that adds a declaration
// accepts this snapshot's diff, so every change to the declarations is a visible diff.
import { describe, expect, it } from 'vitest';

import * as declarations from '../../src/declarations/index.js';

describe('the declarations index (D28)', () => {
  it('matches its snapshot', () => {
    expect({
      harnesses: declarations.harnesses,
      providers: declarations.providers,
      defaults: declarations.defaults,
      routingTable: declarations.routingTable,
    }).toMatchSnapshot();
  });

  it('exports exactly the declarations and the two package-wide tables', () => {
    expect(Object.keys(declarations).sort()).toEqual([
      'defaults',
      'harnesses',
      'providers',
      'routingTable',
    ]);
  });
});
