// noinspection ES6PreferShortImport

/** The integration tests' global setup: builds each bound host's script before the pool starts. */
import path from 'node:path';

import { buildHostWorker, hostWorkers } from './host-workers.js';

export default function setup(): void {
  const projectRoot = path.resolve(import.meta.dirname, '..', '..');
  for (const host of hostWorkers(projectRoot)) buildHostWorker(projectRoot, host);
}
