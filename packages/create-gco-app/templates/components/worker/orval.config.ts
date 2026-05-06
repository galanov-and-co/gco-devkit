import { createOrvalConfig } from '@galanov-and-co/openapi-toolkit/src/create-orval-config.js';

export default createOrvalConfig({
  specName: 'workers-edge',
  inputPath: '../../../packages/openapi/dist/edge.yaml',
  output: 'src/generated/orval/edge.zod.ts',
  mode: 'single',
  client: 'zod',
  generateParamAndBodySchemas: true,
});
