/**
 * The typed handle on the adoptable-SDK notifier's dependency-free script.
 *
 * WHY A LEAF MODULE AND NOT A COPY IN EACH TEST. `.github/actions/expo-adoptable/
 * expo-adoptable.mjs` deliberately sits OUTSIDE every package's TypeScript graph — it is
 * a `node:`-builtins-only script that a composite action runs straight out of
 * `$GITHUB_ACTION_PATH`, and giving it a `.d.ts` would put a build artefact between the
 * notifier and the code it runs. So its shape has to be declared by hand somewhere, and
 * two test files need it (the pure-function suite and the `node:http` lifecycle suite).
 * Two hand-written copies of one interface is the drift class this repository tracks, so
 * there is one, here.
 *
 * A test file cannot be the home: importing a `*.test.*` module EXECUTES it and
 * re-registers its suites into the importer, which this package's ESLint config forbids
 * outright.
 *
 * LEAF IMPORTS ONLY — node builtins plus the script itself. Nothing may be added that
 * pulls `capabilities`, `shared-scaffolds` or `live-stack` in: both consumers run under
 * the DEFAULT `pnpm test` config, in a process that declares no `GCO_ACCEPTANCE_CAPS`.
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { DEVKIT_ROOT } from './devkit-root.js';

/** Absolute path of the composite action's directory. */
export const EXPO_ADOPTABLE_ACTION_DIR = path.join(DEVKIT_ROOT, '.github/actions/expo-adoptable');

/** Absolute path of the script itself. */
export const EXPO_ADOPTABLE_SCRIPT = path.join(
  EXPO_ADOPTABLE_ACTION_DIR,
  'expo-adoptable.mjs',
);

/** What `selectCandidates` decides. */
export interface Selection {
  pin: string;
  patch: string | null;
  minorBump: boolean;
  major: string | null;
  majorsSkipped: number;
  adoptable: boolean;
}

/** The parsed HTML marker — the notifier's whole identity, now that no label narrows anything. */
export interface Marker {
  'workspace-file': string;
  'catalog-name': string;
  pin?: string;
  patch?: string | null;
  major?: string | null;
}

/** One candidate issue as the REST list returns it, narrowed to what `reconcile` reads. */
export interface CandidateIssue {
  number: number;
  state: string;
  title: string;
  body: string;
}

export interface RenderedIssue {
  title: string;
  body: string;
  marker: Marker;
}

export interface Plan {
  action: 'NOOP' | 'CREATE' | 'UPDATE' | 'CLOSE' | 'REOPEN';
  issue: (CandidateIssue & { marker: Marker }) | null;
  reason: string;
  comment: string | null;
  ignored: number[];
}

export interface Liveness {
  ok: boolean;
  reason: string;
  newestAt: string | null;
  ageMs: number | null;
}

/** A trimmed packument: what the selector actually reads out of the registry document. */
export interface Packument {
  time: Record<string, string>;
  versions: Record<string, { version?: string; deprecated?: string }>;
  'dist-tags'?: Record<string, string>;
}

export interface ExpoAdoptableModule {
  readonly EXIT_UPSTREAM: number;
  readonly EXIT_DID_NOT_RUN: number;
  readonly ADOPTION_MIN_AGE_DAYS: number;
  readonly LIVENESS_MAX_AGE_MS: number;
  readonly REGISTRY_URL: string;
  readonly unquoteScalar: (raw: string) => string;
  readonly readCatalogPin: (options: {
    text: string;
    catalogName: string;
    file?: string;
  }) => { version: string; line: number };
  readonly compareVersions: (a: string, b: string) => number;
  readonly selectCandidates: (options: {
    packument: unknown;
    pin: string;
    nowMs: number;
    minAgeDays?: number;
  }) => Selection;
  readonly parseMarker: (body: string) => Marker | null;
  readonly stripProvenance: (body: string) => string;
  readonly renderIssue: (options: {
    selection: Selection;
    workspaceFile: string;
    catalogName: string;
    publishedAt?: Record<string, string>;
    provenance?: { checkedAt?: string; runUrl?: string; registryModified?: string };
  }) => RenderedIssue;
  readonly reconcile: (options: {
    candidates?: CandidateIssue[];
    existing?: CandidateIssue | null;
    desired: RenderedIssue & { adoptable: boolean };
    subject: { workspaceFile: string; catalogName: string };
  }) => Plan;
  readonly checkScheduleLiveness: (options: {
    runs: { run_started_at?: string; created_at?: string; conclusion?: string }[];
    nowMs: number;
    maxAgeMs?: number;
  }) => Liveness;
  readonly main: (overrides?: {
    env?: Record<string, string | undefined>;
    fetch?: (url: string | URL, init?: RequestInit) => Promise<Response>;
    log?: (line: string) => void;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    cwd?: string;
    pageSize?: number;
    maxPages?: number;
  }) => Promise<number>;
}

/**
 * The loaded module. A computed `import()` rather than a static specifier, for the reason
 * in the header: the script has no place in any TypeScript graph and must not acquire
 * one.
 */
export const expoAdoptable = (await import(
  pathToFileURL(EXPO_ADOPTABLE_SCRIPT).href
)) as ExpoAdoptableModule;

/** A `NotifierError`'s exit code, read off a thrown value without an `any` cast. */
export function exitCodeOf(error: unknown): number | undefined {
  return typeof error === 'object' && error !== null && 'exitCode' in error
    ? (error as { exitCode: number }).exitCode
    : undefined;
}
