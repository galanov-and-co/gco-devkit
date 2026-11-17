import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  deriveProjectName,
  ensureComposeProjectName,
  getComposeProjectNamePreflightWarning,
  readEnvValue,
  resolveEffectiveProjectName,
  sanitiseProjectNameBase,
  upsertEnvPorts,
} from '../src/index.js';

/** Compose's own constraint on a project name. */
const VALID_COMPOSE_PROJECT_NAME = /^[a-z0-9][a-z0-9_-]*$/;

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'start-stack-project-name-'));
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('deriveProjectName', () => {
  it('is stable across invocations for one path', () => {
    const first = deriveProjectName('/Users/dev/code/gco-iam');
    const second = deriveProjectName('/Users/dev/code/gco-iam');

    expect(first).toBe(second);
  });

  // Not the guard on the digest: these two basenames already differ, so this passes with the
  // digest removed. `separates two paths that share a basename` below is the discriminating one.
  it('is distinct for two checkouts of one repository', () => {
    const main = deriveProjectName('/Users/dev/code/gco-iam');
    const worktree = deriveProjectName('/Users/dev/code/gco-iam-worktree-feat-x');

    expect(main).not.toBe(worktree);
  });

  it('separates two paths that share a basename', () => {
    const first = deriveProjectName('/Users/dev/a/gco-iam');
    const second = deriveProjectName('/Users/dev/b/gco-iam');

    expect(path.basename('/Users/dev/a/gco-iam')).toBe(path.basename('/Users/dev/b/gco-iam'));
    expect(first).not.toBe(second);
  });

  it('appends the first 8 hex characters of the sha256 of the absolute path', () => {
    const repoRoot = '/Users/dev/code/gco-iam';
    const expectedDigest = createHash('sha256').update(repoRoot).digest('hex').slice(0, 8);

    expect(deriveProjectName(repoRoot)).toBe(`gco-iam-${expectedDigest}`);
  });

  it('resolves a relative path so the digest describes the absolute one', () => {
    const relative = path.relative(process.cwd(), tempDir);

    expect(deriveProjectName(relative)).toBe(deriveProjectName(tempDir));
  });

  it('produces a valid Compose project name for awkward basenames', () => {
    const awkward = [
      '/tmp/My Project',
      '/tmp/.hidden',
      '/tmp/123-start',
      '/tmp/ünïcôde',
      '/tmp/---',
      '/tmp/UPPER_CASE',
    ];

    for (const repoRoot of awkward) {
      expect(deriveProjectName(repoRoot)).toMatch(VALID_COMPOSE_PROJECT_NAME);
    }
  });
});

describe('sanitiseProjectNameBase', () => {
  it.each([
    ['gco-iam', 'gco-iam'],
    ['UPPER_CASE', 'upper_case'],
    ['My Project', 'my-project'],
    ['.hidden', 'hidden'],
    ['---leading', 'leading'],
    ['trailing---', 'trailing'],
    ['a..b..c', 'a-b-c'],
  ])('sanitises %s to %s', (input, expected) => {
    expect(sanitiseProjectNameBase(input)).toBe(expected);
  });

  it('falls back to a fixed base when nothing usable survives', () => {
    expect(sanitiseProjectNameBase('---')).toBe('stack');
    expect(sanitiseProjectNameBase('')).toBe('stack');
  });

  it('always returns a valid Compose project name base', () => {
    for (const input of ['---', '', '.', '..', '!!!', '  ', '_']) {
      expect(sanitiseProjectNameBase(input)).toMatch(VALID_COMPOSE_PROJECT_NAME);
    }
  });
});

describe('ensureComposeProjectName', () => {
  it('writes the derived name when .env does not exist', () => {
    const envPath = path.join(tempDir, '.env');

    const result = ensureComposeProjectName(envPath, 'gco-iam-abc12345');

    expect(result).toEqual({
      projectName: 'gco-iam-abc12345',
      written: true,
      warning: null,
    });
    expect(fs.readFileSync(envPath, 'utf8')).toBe('COMPOSE_PROJECT_NAME=gco-iam-abc12345\n');
  });

  it('appends to an existing .env without disturbing its content', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, '# comment\nHOST_PORT=3000\n');

    const result = ensureComposeProjectName(envPath, 'gco-iam-abc12345');

    expect(result.written).toBe(true);
    expect(fs.readFileSync(envPath, 'utf8')).toBe(
      '# comment\nHOST_PORT=3000\nCOMPOSE_PROJECT_NAME=gco-iam-abc12345\n',
    );
  });

  it('adds a separating newline when the existing .env has no trailing newline', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, 'HOST_PORT=3000');

    ensureComposeProjectName(envPath, 'gco-iam-abc12345');

    expect(fs.readFileSync(envPath, 'utf8')).toBe(
      'HOST_PORT=3000\nCOMPOSE_PROJECT_NAME=gco-iam-abc12345\n',
    );
  });

  it('does not rewrite .env when the stored name already matches', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, 'COMPOSE_PROJECT_NAME=gco-iam-abc12345\n');

    const result = ensureComposeProjectName(envPath, 'gco-iam-abc12345');

    expect(result).toEqual({
      projectName: 'gco-iam-abc12345',
      written: false,
      warning: null,
    });
    expect(fs.readFileSync(envPath, 'utf8')).toBe('COMPOSE_PROJECT_NAME=gco-iam-abc12345\n');
  });

  it('never overwrites a stored name that disagrees, and warns instead', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, 'COMPOSE_PROJECT_NAME=copied-from-elsewhere\n');

    const result = ensureComposeProjectName(envPath, 'gco-iam-abc12345');

    expect(result.written).toBe(false);
    expect(result.projectName).toBe('copied-from-elsewhere');
    expect(result.warning).toContain('copied-from-elsewhere');
    expect(result.warning).toContain('gco-iam-abc12345');
    expect(fs.readFileSync(envPath, 'utf8')).toBe('COMPOSE_PROJECT_NAME=copied-from-elsewhere\n');
  });

  it('does not warn about a quoted stored name that matches — Compose strips the quotes too', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, 'COMPOSE_PROJECT_NAME="gco-iam-abc12345"\n');

    const result = ensureComposeProjectName(envPath, 'gco-iam-abc12345');

    expect(result.warning).toBeNull();
    expect(result.written).toBe(false);
    expect(result.projectName).toBe('gco-iam-abc12345');
    expect(fs.readFileSync(envPath, 'utf8')).toBe('COMPOSE_PROJECT_NAME="gco-iam-abc12345"\n');
  });

  it('treats an empty stored value as absent', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, 'COMPOSE_PROJECT_NAME=\n');

    const result = ensureComposeProjectName(envPath, 'gco-iam-abc12345');

    expect(result.written).toBe(true);
    expect(result.warning).toBeNull();
  });

  it('ignores a commented-out assignment', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, '# COMPOSE_PROJECT_NAME=documented-example\n');

    const result = ensureComposeProjectName(envPath, 'gco-iam-abc12345');

    expect(result.written).toBe(true);
    expect(result.projectName).toBe('gco-iam-abc12345');
  });

  it('survives a later port shift — upsertEnvPorts preserves the project name', () => {
    const envPath = path.join(tempDir, '.env');
    ensureComposeProjectName(envPath, 'gco-iam-abc12345');

    upsertEnvPorts(envPath, { HOST_PORT: 3007, HOST_POSTGRES_PORT: 5439 });

    expect(readEnvValue(envPath, 'COMPOSE_PROJECT_NAME')).toBe('gco-iam-abc12345');
    expect(readEnvValue(envPath, 'HOST_PORT')).toBe('3007');
  });
});

describe('readEnvValue', () => {
  it('returns null when the file does not exist', () => {
    expect(readEnvValue(path.join(tempDir, 'absent.env'), 'COMPOSE_PROJECT_NAME')).toBeNull();
  });

  it('returns null when the key is absent', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, 'HOST_PORT=3000\n');

    expect(readEnvValue(envPath, 'COMPOSE_PROJECT_NAME')).toBeNull();
  });

  it('resolves a repeated key to its last assignment', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, 'COMPOSE_PROJECT_NAME=first\nCOMPOSE_PROJECT_NAME=second\n');

    expect(readEnvValue(envPath, 'COMPOSE_PROJECT_NAME')).toBe('second');
  });

  it('tolerates surrounding whitespace', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, '  COMPOSE_PROJECT_NAME =  spaced  \n');

    expect(readEnvValue(envPath, 'COMPOSE_PROJECT_NAME')).toBe('spaced');
  });

  it('does not match a key that merely shares a prefix', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, 'COMPOSE_PROJECT_NAME_SUFFIX=other\n');

    expect(readEnvValue(envPath, 'COMPOSE_PROJECT_NAME')).toBeNull();
  });

  it.each([
    ['"double-quoted"', 'double-quoted'],
    ["'single-quoted'", 'single-quoted'],
    ['  "padded"  ', 'padded'],
  ])('unquotes %s the way Compose does', (stored, expected) => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, `COMPOSE_PROJECT_NAME=${stored}\n`);

    expect(readEnvValue(envPath, 'COMPOSE_PROJECT_NAME')).toBe(expected);
  });

  it.each(['"unterminated', "mixed'", 'mid"dle', '"'])(
    'leaves %s alone — only a matched surrounding pair is a quote',
    (stored) => {
      const envPath = path.join(tempDir, '.env');
      fs.writeFileSync(envPath, `COMPOSE_PROJECT_NAME=${stored}\n`);

      expect(readEnvValue(envPath, 'COMPOSE_PROJECT_NAME')).toBe(stored);
    },
  );

  it('treats a quoted empty value as absent', () => {
    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(envPath, 'COMPOSE_PROJECT_NAME=""\n');

    expect(readEnvValue(envPath, 'COMPOSE_PROJECT_NAME')).toBeNull();
  });
});

describe('resolveEffectiveProjectName', () => {
  it('returns the .env name when the environment sets nothing', () => {
    expect(resolveEffectiveProjectName('gco-iam-abc12345', {})).toBe('gco-iam-abc12345');
  });

  it('lets an exported COMPOSE_PROJECT_NAME outrank .env, because Compose does', () => {
    expect(
      resolveEffectiveProjectName('gco-iam-abc12345', { COMPOSE_PROJECT_NAME: 'exported' }),
    ).toBe('exported');
  });

  it.each(['', '   '])('ignores an environment value of %j', (value) => {
    expect(resolveEffectiveProjectName('gco-iam-abc12345', { COMPOSE_PROJECT_NAME: value })).toBe(
      'gco-iam-abc12345',
    );
  });

  it('returns the name the override warning says wins, so the two never contradict', () => {
    const env = { COMPOSE_PROJECT_NAME: 'shared' };

    expect(getComposeProjectNamePreflightWarning('gco-iam-abc12345', env)).toContain('shared');
    expect(resolveEffectiveProjectName('gco-iam-abc12345', env)).toBe('shared');
  });
});

describe('getComposeProjectNamePreflightWarning', () => {
  it('returns null when nothing is set in the environment', () => {
    expect(getComposeProjectNamePreflightWarning('gco-iam-abc12345', {})).toBeNull();
  });

  it('names what the environment value overrides', () => {
    const warning = getComposeProjectNamePreflightWarning('gco-iam-abc12345', {
      COMPOSE_PROJECT_NAME: 'shared',
    });

    expect(warning).toContain('shared');
    expect(warning).toContain('gco-iam-abc12345');
    expect(warning).toContain('outranks .env');
  });

  it('stays silent when the environment agrees with the derived name', () => {
    expect(
      getComposeProjectNamePreflightWarning('gco-iam-abc12345', {
        COMPOSE_PROJECT_NAME: 'gco-iam-abc12345',
      }),
    ).toBeNull();
  });

  it('is suppressed by an explicit acknowledgement', () => {
    expect(
      getComposeProjectNamePreflightWarning('gco-iam-abc12345', {
        COMPOSE_PROJECT_NAME: 'shared',
        STACK_ALLOW_EXTERNAL_COMPOSE_PROJECT_NAME: '1',
      }),
    ).toBeNull();
  });
});
