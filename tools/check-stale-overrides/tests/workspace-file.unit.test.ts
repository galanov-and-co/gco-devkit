/**
 * `pnpm-workspace.yaml` handling — the file pnpm 11 actually reads, and the one
 * `--apply` rewrites.
 */

import { describe, expect, it } from 'vitest';

import {
  parseWorkspaceFile,
  removeAllowedVersion,
  removeOverride,
  serializeWorkspaceFile,
  WorkspaceFileError,
} from '../src/workspace-file.js';

const FILE = [
  'packages:',
  "  - 'mobile/*'",
  '',
  '# Block comment above the overrides key.',
  'overrides:',
  '  # Six lines of justification that a regex rewriter would destroy.',
  '  # Line two.',
  "  'js-yaml@4.3.0': '4.3.1'",
  '  # Another entry, with its own reason.',
  "  'minimist@1.2.5': '1.2.8'",
  '',
  'strictPeerDependencies: true',
  '',
  'peerDependencyRules:',
  '  allowedVersions:',
  "    'react-native-css-interop>tailwindcss': '4'",
  '',
].join('\n');

describe('parseWorkspaceFile', () => {
  it('reads overrides, allowances and the strict flag in declaration order', () => {
    const config = parseWorkspaceFile(FILE);
    expect(Object.keys(config.overrides)).toEqual(['js-yaml@4.3.0', 'minimist@1.2.5']);
    expect(config.overrides['js-yaml@4.3.0']).toBe('4.3.1');
    expect(config.allowedVersions).toEqual({ 'react-native-css-interop>tailwindcss': '4' });
    expect(config.strictPeerDependencies).toBe(true);
    expect(config.hasOverridesKey).toBe(true);
    expect(config.hasAllowedVersionsKey).toBe(true);
  });

  it('tells an absent key apart from an empty one', () => {
    const config = parseWorkspaceFile('packages:\n  - "a"\n');
    expect(config.hasOverridesKey).toBe(false);
    expect(config.hasAllowedVersionsKey).toBe(false);
    expect(config.strictPeerDependencies).toBe(false);
  });

  it('treats a non-boolean strictPeerDependencies as unarmed', () => {
    // `'true'` is a string; pnpm does not arm the peer check on it, and neither
    // may this checker — an allowance judged against a disarmed check is noise.
    const config = parseWorkspaceFile("strictPeerDependencies: 'true'\n");
    expect(config.strictPeerDependencies).toBe(false);
  });

  it('fails closed on unparseable YAML', () => {
    expect(() => parseWorkspaceFile('a:\n  - [unclosed\n')).toThrow(WorkspaceFileError);
  });

  it('fails closed on an empty document', () => {
    expect(() => parseWorkspaceFile('')).toThrow(WorkspaceFileError);
  });

  it('fails closed when the root is not a mapping', () => {
    expect(() => parseWorkspaceFile('- one\n- two\n')).toThrow(WorkspaceFileError);
  });
});

describe('removal keeps every surviving comment', () => {
  it('drops one override and its own comment, and nothing else', () => {
    const { doc } = parseWorkspaceFile(FILE);
    removeOverride(doc, 'minimist@1.2.5');
    const out = serializeWorkspaceFile(doc);

    expect(out).toContain('# Block comment above the overrides key.');
    expect(out).toContain('# Six lines of justification that a regex rewriter would destroy.');
    expect(out).toContain("'js-yaml@4.3.0': '4.3.1'");
    expect(out).not.toContain('minimist');
    expect(out).not.toContain('# Another entry, with its own reason.');
  });

  it('prunes peerDependencyRules once its last allowance goes', () => {
    const { doc } = parseWorkspaceFile(FILE);
    removeAllowedVersion(doc, 'react-native-css-interop>tailwindcss');
    const out = serializeWorkspaceFile(doc);

    expect(out).not.toContain('peerDependencyRules');
    expect(out).not.toContain('allowedVersions');
    expect(out).toContain('strictPeerDependencies: true');
  });

  it('leaves the whole file untouched when nothing is removed', () => {
    const { doc } = parseWorkspaceFile(FILE);
    expect(serializeWorkspaceFile(doc)).toBe(FILE);
  });
});

describe('a key with nothing under it is present, not absent', () => {
  it('reads `overrides:` followed by only comments as present-and-empty', () => {
    const config = parseWorkspaceFile('overrides:\n  # everything was retired\nfoo: 1\n');
    expect(config.hasOverridesKey).toBe(true);
    expect(config.overrides).toEqual({});
  });
});
