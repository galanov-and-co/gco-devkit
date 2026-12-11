/**
 * Public API of the scaffold-and-execute acceptance harness.
 *
 * Per-check test files (added by later agents) import from here. The harness
 * is organized so a structure/build/run per-check test never needs to touch the
 * scaffolder internals directly — generation, tiering, capability detection,
 * the three-phase wrappers, mutation isolation, and structural assertions are
 * all surfaced through this barrel.
 *
 * Typical per-check test shape:
 *
 *   import {
 *     SCENARIOS, generateViaCreate, requireTier, Tier,
 *     runThreePhase, type GeneratedScaffold,
 *   } from '../harness/index.js';
 *
 *   describe('worker lint:tsc [build]', () => {
 *     const gate = requireTier(Tier.Build);
 *     let scaffold: GeneratedScaffold;
 *     beforeAll(async () => {
 *       if (gate.skip) return;
 *       scaffold = await generateViaCreate(
 *         getScenario('single-worker'), { generateLockfile: true },
 *       );
 *     });
 *     it.skipIf(gate.skip)(gate.reason, async () => {
 *       await runThreePhase(scaffold, spec, proof, mutate);
 *     });
 *   });
 */

// Scenario matrix (§9).
export {
  REFUSED_SCENARIOS,
  SCENARIOS,
  getScenario,
  withLocalizedWorker,
  type RefusedScenario,
  type Scenario,
  type ScenarioComponent,
  type ScenarioDatabase,
} from '../scenarios.js';

// Pre-built shared scaffolds (globalSetup) — build/run read from here.
export { loadSharedScaffolds, type SharedScaffolds } from './shared-scaffolds.js';

// Phase 1 — generation (§6.1, §6.7).
export {
  generateViaCreate,
  generateViaAdd,
  generateViaCli,
  addSchemaTo,
  addBindingTo,
  requireLocalizedWorker,
  DEVKIT_ROOT,
  type GeneratedScaffold,
  type GenerationMode,
  type GenerateOptions,
} from './generate.js';

// Free host ports — no test binds a fixed one, so runs never collide.
export { composeHostPortVars, freeComposeHostPorts, freeLoopbackPort } from './free-port.js';
// Worker start-up probe — the only tier that grades an entry module's export
// map, which no build-time gate can see (gco-devkit#197).
export { bootWorker, type WorkerBootResult, type WorkerBootOptions } from './worker-boot.js';
export {
  RELOAD_MARKERS,
  isTestRunnerEnv,
  optimizedDependencies,
  readPage,
  serveAndFetch,
  type Probe,
  type ProbeAnswer,
  type ServeOptions,
  type ServeResult,
  type ServedRoute,
} from './website-serve.js';

// Tier + capability matrix (§6.2, §6.8) and the declared-capability contract.
export {
  Tier,
  requireTier,
  requireCapabilities,
  evaluateCapabilityGate,
  hostCapabilityEnvironment,
  declaredCapabilities,
  parseDeclaredCapabilities,
  undeclaredMissingCapabilities,
  skipAllowList,
  has,
  capabilityLabel,
  probeCommand,
  probeCommandKey,
  ALL_CAPABILITIES,
  ALLOW_SKIPS_ENV,
  CAPABILITIES_ENV,
  type Capability,
  type CapabilityEnvironment,
  type TierGate,
} from './capabilities.js';

// Shared-scaffold read-only contract (the protected set + its checksum).
export {
  digestProtectedSet,
  diffProtectedSets,
  isProtectedPath,
  isExcludedDir,
  isExcludedFile,
  isUnchanged,
  emptyDigestError,
  unverifiableFixtureError,
  finishIntegrityCheck,
  formatProtectedSetDiff,
  formatProtectedSetViolations,
  type ProtectedSetDigest,
  type ProtectedSetDiff,
  type ProtectedSetVerification,
  type VerifiableEntry,
} from './integrity.js';

// §6.2 / §6.4 — build (install + typecheck) "did real work" helpers.
export {
  countSourceFiles,
  countTsSources,
  countGoSources,
  countFilesUnder,
  isFile,
} from './build.js';

// The generated API clients a mobile app imports, primed into a shared scaffold.
export {
  mobileClientDirs,
  mobileNeedsClients,
  primeGeneratedClients,
} from './generated-clients.js';

// The pinned Go tools a scaffold's Go half runs (§6.8), installed when missing.
export { GO_TOOLS, goBin, goEnv, installGoTools, type GoTool } from './go-tools.js';

// Subprocess execution + no-op assertions (§6.4).
export {
  runCommand,
  runScript,
  runMake,
  runCheck,
  assertDidRealWork,
  countTotalTests,
  extractJson,
  runVitestJson,
  type CommandResult,
  type RunOptions,
  type VitestJsonResult,
} from './exec.js';

// Three-phase wrappers (§6.1).
export {
  positiveCheck,
  negativeCheck,
  runThreePhase,
  type CheckSpec,
  type CheckKind,
} from './phases.js';

// Isolation & cleanup (§6.8).
export {
  makeScenarioDir,
  projectDirFor,
  copyScaffold,
  withMutatedCopy,
  SCAFFOLD_COPY_ALLOWANCE_MS,
  cleanupDir,
  cleanupAll,
  ensureDir,
  listScaffoldFiles,
  type CopyOptions,
  type ReadSet,
} from './workspace.js';

// Read sets negatives declare.
export {
  WITHOUT_NODE_MODULES,
  MATURITY_GATE,
  SECRET_HISTORY_NEGATIVE,
  osvScan,
  goComponent,
  bindingParity,
  websiteImage,
} from './read-sets.js';

// Structure-tier assertions (§6.2, §6.4).
export {
  dockerComposeConfig,
  assertComposeServices,
  findDanglingCopyRefs,
  findDanglingComposeBuildRefs,
  readJsonFile,
  readYamlFile,
  readPackageScripts,
  readMakefileTargets,
  workspacePackageDirs,
  releasePackagePaths,
  scaffoldHas,
  type ComposeConfig,
  type DanglingRef,
  type DanglingCopyOptions,
} from './structural.js';

// §6.6 — CI command extraction, resolution & classification.
export {
  analyzeWorkflow,
  analyzeScaffoldCi,
  classifyRunStep,
  resolveReusable,
  isDevkitReusableWorkflow,
  isDevkitAction,
  packageJsonForStep,
  isMatrixWorkingDir,
  resolveStepDirs,
  type UsesRef,
  type RunStep,
  type RunStepKind,
  type WorkflowAnalysis,
  type ScaffoldCiAnalysis,
} from './workflows.js';

// The string aapt2 compiles from a `strings.xml` element, however the writer spelled it.
export { androidStringResource } from './android-string.js';

// §6.5 — gobwas-faithful glob matcher for lefthook glob sanity.
export { gobwasMatch, gobwasToRegExp, countGobwasMatches } from './glob.js';

// §6.6 — the governing-rule mapping check (CI run-step ⇒ scaffolded command).
export {
  checkCiMapping,
  type CiMappingReport,
  type MappingViolation,
  type MappingHit,
} from './ci-mapping.js';

// §6.2 / §6.3 / §6.4 / §6.7 — run (full-execution) no-op parsers + scenario→check matrix.
export {
  websiteDir,
  workerDir,
  goDir,
  d1Dir,
  mobileDir,
  countEslintFiles,
  countEslintRule,
  countStylelintFiles,
  countSvelteCheckFiles,
  countTestsForFile,
  vitestTestFailure,
  golangciLintRan,
  countPlaywrightTests,
  playwrightFailures,
  playwrightTests,
  playwrightTestFailed,
  parseLicenseViolations,
  parseVulnerabilities,
  osvVulnerabilityTotal,
  lockfilePackages,
  findingsOnNewPackages,
  licenseResolutionRan,
  looksLikeLicenseNetworkFailure,
  describeLicenseOutcome,
  parseBundleSizeKb,
  countGitleaksCommitsScanned,
  withoutCommandEcho,
  headAndTail,
  commandFailureMessage,
  overridesSectionVerdicts,
  withoutAnsi,
  collectedTestFiles,
  vitestThresholdBreaches,
  goCoverageGateBreach,
  goTestFailures,
  istanbulFileStatements,
  readUnitCoverageFile,
  goProfileFileBlocks,
  manifestCoverageSummary,
  eslintMessages,
  stylelintWarnings,
  lintCssDigest,
  builtHtmlPages,
  readSeoReport,
  astroCheckSummary,
  readLighthouseRuns,
  countFilesRecursive,
  isDir,
  readNewestPageWeightReport,
  builtPagePaths,
  pageWeightPage,
  readNewestA11yReport,
  scenarioCheckMatrix,
  laterInstanceRows,
  localizedRows,
  httpRows,
  instanceRunsRows,
  familyInstances,
  rowGate,
  VISUAL_ROW_KEYS,
  HERMES_EXPORT_ROW_KEYS,
  type RowScope,
  type InstanceBattery,
  type RowGate,
  type RunRow,
  type FamilyInstance,
  type PageWeightCategory,
  type PageWeightIsland,
  type PageWeightPage,
  type PageWeightReport,
  type A11yReport,
  type PerInstanceFamily,
  type RowRegistrar,
  type RunTierCheck,
  type LicenseViolation,
  type PlaywrightFailure,
  type PlaywrightTestRecord,
  type CoverageThresholdBreach,
  type ManifestCoverageSummary,
  type EslintMessage,
  type StylelintWarning,
  type SeoReportSummary,
  type LighthouseRun,
} from './run.js';

export { FLEET_TBT_CEILING_MS, fleetTbtVerdict, type FleetTbtVerdict } from './lighthouse-tbt.js';

// §6.3 — negative-fixture mutations for the run tier.
export * as mutations from './run-mutations.js';

// §6.3 — the incompressible payload both `performance:page-weight` negatives
// breach the budget with (the lefthook fixture builds its page directly).
export {
  buildBudgetBreachingMarkup,
  buildIslandPayloadModule,
  defaultTransferBudgetBytes,
  totalTransferBudgetBytes,
  ISLAND_PAYLOAD_MODULE,
} from './perf-budget-breach.js';

// §6.5 — real-git-repo helpers for the lefthook hook test protocol.
export {
  git,
  initGitScaffold,
  initGitHistory,
  cleanupGitScaffold,
  lefthookRun,
  lefthookRunCommand,
  lefthookSkipVerdict,
  lefthook1512Line,
  lefthookNoOpExitAccepted,
  withUnpushedCommit,
  stagedPaths,
  gitStage,
  gitCommit,
  gitPush,
  gitSwitchToMain,
  gitSwitchToWorkBranch,
  WORK_BRANCH,
  writeWorktreeFile,
  isStaged,
  stagedContent,
  type GitScaffold,
} from './git.js';

// §6.4 — live full-stack overlay (vendor + compose override) for the e2e smoke
// run. Lets a `useLocalDeps`-linked scaffold's `docker compose build` succeed
// by vendoring the host `link:` packages INSIDE the build context.
export {
  liveStackProjectName,
  prepareLiveStack,
  startLiveStack,
  stopLiveStack,
  type PreparedLiveStack,
  type StartedLiveStack,
} from './live-stack.js';

export {
  IMAGE_FILE_HOOK_TIMEOUT_MS,
  composeBuildEnv,
  reserveImageFile,
} from './compose-build-env.js';

export {
  routedHealthPaths,
  waitForRoutedHealth,
  type RouteWait,
  type WaitForRoutesOptions,
} from './live-stack-routes.js';

export { getOnHost, pageClientAssets, websiteHost } from './live-stack-website.js';

export {
  ACCEPTANCE_LIVE_STACK_HOOK_GRACE_MS,
  ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV,
  acceptanceLiveStackTimeoutMs,
} from './live-stack-timeout.js';
