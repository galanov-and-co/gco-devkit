/**
 * The GlotLID V3 model (phase-3-spikes.md S7): the published fastText model, 1,687,094,687 bytes, pinned to one
 * Hugging Face revision and its SHA-256. It is too large to ship, so a person downloads it once into the user cache
 * directory (`GCO_I18N_GLOTLID_MODEL` names another path), and `translate` refuses to label without it, naming the
 * command that fetches it. The runtime is S7's: `fasttext-wheel` 0.9.2 on Python 3.12 through `uv run`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import type { Problem } from '../../problem.js';

export const MODEL = {
  url: 'https://huggingface.co/cis-lmu/glotlid/resolve/85cd6716494360367b75f642b5bc78667605d0b4/model_v3.bin',
  bytes: 1_687_094_687,
  sha256: 'a818b6bd42a628ab47d3dfc1578c7ea615c45381f3494c42535e31e8c4cafc9e',
} as const;

/** The environment variable naming the model file instead of the cache path. */
export const MODEL_ENV = 'GCO_I18N_GLOTLID_MODEL';

/** The user cache directory: `XDG_CACHE_HOME`, else `~/Library/Caches` on macOS and `~/.cache` elsewhere. */
function cacheDir(env: NodeJS.ProcessEnv): string {
  if (env['XDG_CACHE_HOME'] !== undefined && env['XDG_CACHE_HOME'] !== '') return env['XDG_CACHE_HOME'];
  return process.platform === 'darwin' ? path.join(homedir(), 'Library', 'Caches') : path.join(homedir(), '.cache');
}

/** Where the model is read from. */
export function modelPath(env: NodeJS.ProcessEnv = process.env): string {
  const named = env[MODEL_ENV];
  return named !== undefined && named !== '' ? named : path.join(cacheDir(env), 'gco-i18n', 'glotlid', 'model_v3.bin');
}

/** The command that downloads the model to `file` and prints its checksum to compare with `MODEL.sha256`. */
export const downloadCommand = (file: string): string =>
  `curl -L --fail --create-dirs -o '${file}' '${MODEL.url}' && shasum -a 256 '${file}'`;

export interface LidEnvironment {
  readonly model: string;
  /** Whether `uv` runs. */
  readonly uv: boolean;
}

/** What this machine has: the model path and whether `uv` runs. */
export function lidEnvironment(env: NodeJS.ProcessEnv = process.env): LidEnvironment {
  const uv = spawnSync('uv', ['--version'], { encoding: 'utf8' });
  return { model: modelPath(env), uv: uv.status === 0 };
}

/**
 * Why language-ID cannot run for `languages` (the Tier 2–3 languages a run would label); empty when it can. The model
 * must be present at its full size; its checksum is the download command's to print, not every run's to compute.
 */
export function lidProblems(environment: LidEnvironment, languages: readonly string[]): Problem[] {
  if (languages.length === 0) return [];
  const problems: Problem[] = [];
  const needs = `language-ID of ${languages.join(', ')} (Tiers 2–3)`;
  const size = existsSync(environment.model) ? statSync(environment.model).size : undefined;
  if (size !== MODEL.bytes) {
    problems.push({
      file: environment.model,
      problem: `the GlotLID model is ${size === undefined ? 'missing' : `${size} bytes, not ${MODEL.bytes}`}; ${needs} needs it.`,
      fix: `download it (1.7 GB, free), and check the printed SHA-256 is ${MODEL.sha256}: ${downloadCommand(environment.model)}`,
    });
  }
  if (!environment.uv) {
    problems.push({
      file: environment.model,
      problem: `uv is not installed; ${needs} runs the model with it.`,
      fix: 'install uv (https://docs.astral.sh/uv/), e.g. brew install uv.',
    });
  }
  return problems;
}
