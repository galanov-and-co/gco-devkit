import { log } from '@galanov-and-co/workers-logging';

/** The mark of one deploy verification: its run's id and attempt. Any other text is a visitor's, and stays out of the logs. */
const MARK = /^\d{1,20}-\d{1,20}$/;

/**
 * Writes the log line by which the deploy's verify step sees that this version answered. The step tails the
 * version's Workers Logs, and with invocation logs off no other line shows the request.
 */
export function logDeployCheck(request: Request): void {
  const mark = request.headers.get('x-deploy-check');
  if (mark !== null && MARK.test(mark)) log.info('deploy_check', { mark });
}
