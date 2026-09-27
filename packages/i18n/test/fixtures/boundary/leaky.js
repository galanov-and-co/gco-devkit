// Boundary self-check fixture: every import below must be reported for an entry
// point declared for no runtime. Never imported by the package itself.
import 'node:fs';
import 'path';
import 'react';
import 'react-native';
import './nested.js';

export const leaky = true;
