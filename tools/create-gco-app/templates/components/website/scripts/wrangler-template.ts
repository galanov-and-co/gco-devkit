const WORKER_NAME_TOKEN = '{{WORKER_NAME}}';
const COMPATIBILITY_DATE_TOKEN = '{{COMPATIBILITY_DATE}}';

/** Substitute the second-stage values after Eta has rendered the component graph, in either mode's template. */
export function renderModeTemplate(
  template: string,
  context: { workerName: string; compatibilityDate: string },
): string {
  return template
    .replaceAll(WORKER_NAME_TOKEN, context.workerName)
    .replaceAll(COMPATIBILITY_DATE_TOKEN, context.compatibilityDate);
}

/**
 * The compatibility date a mode switch writes: today, held back to the newest date the installed Workers
 * runtime supports. `wrangler dev` refuses a later one ("This Worker requires compatibility date …, but the
 * newest date supported by this server binary is …"), which today passes whenever the installed wrangler
 * predates it.
 */
export function compatibilityDateFor(today: Date, runtimeDate: string | undefined): string {
  const date = today.toISOString().slice(0, 10);
  return runtimeDate !== undefined && runtimeDate < date ? runtimeDate : date;
}
