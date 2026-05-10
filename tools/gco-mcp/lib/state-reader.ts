import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface ActivePlan {
  /** Relative path to the plan directory, e.g. "planning/20260328-mcp-transition/" */
  planPath: string;
  /** Current phase number */
  currentPhase: number;
  /** Current phase status */
  phaseStatus: string;
}

interface ExecutionState {
  current_phase?: number;
  completed_phases?: number[];
  status?: string;
}

/**
 * Detect in-progress plans by scanning <projectDocsRoot>/planning/&#42;/execution-state.json.
 * Returns plans with incomplete phases.
 */
export function detectInProgress(projectDocsRoot: string): ActivePlan[] {
  const planningDir = join(projectDocsRoot, 'planning');
  if (!existsSync(planningDir)) return [];

  const activePlans: ActivePlan[] = [];
  const entries = readdirSync(planningDir, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const statePath = join(planningDir, entry.name, 'execution-state.json');
    if (!existsSync(statePath)) continue;

    try {
      const raw = readFileSync(statePath, 'utf-8');
      const state = JSON.parse(raw) as ExecutionState;

      // execution-state.json uses flat format: current_phase, completed_phases, status
      if (typeof state.current_phase !== 'number' || typeof state.status !== 'string') continue;

      if (state.status !== 'completed') {
        const completedSet = new Set(state.completed_phases ?? []);
        const phaseStatus = completedSet.has(state.current_phase) ? 'complete' : 'in_progress';

        activePlans.push({
          planPath: `planning/${entry.name}/`,
          currentPhase: state.current_phase,
          phaseStatus,
        });
      }
    } catch {
      // Invalid JSON or unreadable — skip
    }
  }

  return activePlans;
}
