// `@galanov-and-co/agent/harness/edge`: what a harness package's edge build builds on (D17 R2). The run folder and
// the file system it is written on, the runtime's own `node:fs`, ambiguous paths refused (src/runtime-fs.ts), and
// the run folder's root there. Apart from src/harnesses/kit.ts, so a server build never loads it.
export { RunFolder, type FolderFiles } from '../run-folder.js';
export { EDGE_TMP_ROOT } from '../registry.edge.js';
export * from '../runtime-fs.js';
