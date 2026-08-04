const WORKER_NAME_TOKEN = '{{WORKER_NAME}}';
const COMPATIBILITY_DATE_TOKEN = '{{COMPATIBILITY_DATE}}';

/** Substitute the second-stage values after Eta has rendered the component graph. */
export function renderWranglerTomlTemplate(
  template: string,
  context: { workerName: string; compatibilityDate: string },
): string {
  return template
    .replaceAll(WORKER_NAME_TOKEN, context.workerName)
    .replaceAll(COMPATIBILITY_DATE_TOKEN, context.compatibilityDate);
}
