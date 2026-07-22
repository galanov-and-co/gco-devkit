import type { TemplateContext } from './template.js';

/**
 * The shared render context for template tests.
 *
 * Lives in its own module rather than in `snapshot.test.ts` because importing a
 * *test* file registers its `describe`/`it` blocks into the importer's suite:
 * when `toolchain-alignment.test.ts` imported the fixture from
 * `snapshot.test.js`, all 37 snapshot tests ran a second time under it. Same
 * definition, one registration.
 *
 * It deliberately omits `dependencies`, so `renderTemplate()` falls back to the
 * real `getDependencySources()` loader — which is exactly the path a scaffold
 * takes, and the only way a missing `it.dependencies.*` field shows up.
 */
export const fixtureContext: TemplateContext = {
  projectName: 'test-project',
  org: 'test-org',
  orgRepo: 'test-org/test-project',
  domain: 'test.dev',
  componentName: 'api',
  componentPath: 'edge/workers/api',
  workflowFileName: 'worker-api-ci.yml',
  components: [
    { name: 'frontend', type: 'frontend', path: 'frontend' },
    { name: 'api', type: 'worker', path: 'edge/workers/api' },
    { name: 'api', type: 'go', path: 'server/api' },
  ],
  databases: [],
  hasComponentType: {
    frontend: true,
    worker: true,
    go: true,
  },
};
