import type { ProjectManifest } from './manifest.js';

/** A single compliance issue found by a rule. */
export interface RuleResult {
  /** Resource path, e.g. "edge/workers/api", "edge/d1/main", "project". */
  resource: string;
  file: string;
  line?: number;
  message: string;
  action: string;
  severity?: 'error' | 'warn';
}

/** A named compliance rule. */
export interface Rule {
  name: string;
  run(projectRoot: string, manifest: ProjectManifest): Promise<RuleResult[]>;
}
