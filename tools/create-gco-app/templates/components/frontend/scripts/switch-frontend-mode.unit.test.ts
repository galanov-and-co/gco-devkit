import { describe, expect, it } from 'vitest';

import { renderWranglerTomlTemplate } from './wrangler-template.ts';

describe('renderWranglerTomlTemplate', () => {
  it.each(['static', 'ssr'])('substitutes every mode-template token for %s', (mode) => {
    const template = [
      `# ${mode}`,
      'name = "{{WORKER_NAME}}"',
      'compatibility_date = "{{COMPATIBILITY_DATE}}"',
    ].join('\n');

    const rendered = renderWranglerTomlTemplate(template, {
      workerName: 'acceptance-main',
      compatibilityDate: '2026-08-04',
    });

    expect(rendered).toContain('name = "acceptance-main"');
    expect(rendered).toContain('compatibility_date = "2026-08-04"');
    expect(rendered).not.toContain('{{');
  });
});
