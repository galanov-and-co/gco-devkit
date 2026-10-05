// A registry names its adapters, so the scan skips it.
import { harness } from './harnesses/claude/harness.js';

export const adapters = { claude: harness };
