import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ProjectManifest } from '../src/manifest.js';
import { projectProfileRule } from '../src/rules/project-profile.js';

let workspace: string;
let savedWikiPath: string | undefined;

beforeEach(() => {
  // Isolate from any ambient GCO_WIKI_PATH so resolution is deterministic.
  savedWikiPath = process.env['GCO_WIKI_PATH'];
  delete process.env['GCO_WIKI_PATH'];
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-profile-'));
});

afterEach(() => {
  if (savedWikiPath === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = savedWikiPath;
  fs.rmSync(workspace, { recursive: true, force: true });
});

function manifest(name = 'demo'): ProjectManifest {
  return {
    name,
    spec: { org: 'galanov-and-co', domain: 'demo.dev', components: [], databases: [] },
  };
}

/** A project directory that is a sibling of `gco-wiki` under the workspace. */
function makeProject(name = 'demo'): string {
  const dir = path.join(workspace, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** A sibling `gco-wiki` checkout under the workspace (found by walk-up). */
function seedSiblingWiki(name: string, withSection: boolean): void {
  const corpus = path.join(workspace, 'gco-wiki', 'wiki');
  fs.mkdirSync(corpus, { recursive: true });
  if (withSection) fs.mkdirSync(path.join(corpus, name), { recursive: true });
}

function writeClaudeWiring(projectDir: string, additionalDirectories: string[]): void {
  const dir = path.join(projectDir, '.claude');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({ permissions: { additionalDirectories } }, null, 2),
  );
}

describe('project-profile rule', () => {
  it('passes cleanly for a fully wiki-native project (walk-up)', async () => {
    const project = makeProject('demo');
    seedSiblingWiki('demo', true);
    writeClaudeWiring(project, ['../gco-wiki']);

    const results = await projectProfileRule.run(project, manifest('demo'));
    expect(results).toEqual([]);
  });

  it('resolves the checkout via GCO_WIKI_PATH when no sibling exists', async () => {
    const project = makeProject('demo');
    writeClaudeWiring(project, ['../gco-wiki']);
    // Checkout lives outside the walk-up path; point env at its corpus dir.
    const corpus = path.join(workspace, 'external', 'gco-wiki', 'wiki');
    fs.mkdirSync(path.join(corpus, 'demo'), { recursive: true });
    process.env['GCO_WIKI_PATH'] = corpus;

    const results = await projectProfileRule.run(project, manifest('demo'));
    expect(results).toEqual([]);
  });

  it('warns (not errors) about a local docs/ directory', async () => {
    const project = makeProject('demo');
    seedSiblingWiki('demo', true);
    writeClaudeWiring(project, ['../gco-wiki']);
    fs.mkdirSync(path.join(project, 'docs'));

    const results = await projectProfileRule.run(project, manifest('demo'));
    expect(results).toHaveLength(1);
    expect(results[0]!.file).toBe('docs/');
    expect(results[0]!.severity).toBe('warn');
    expect(results[0]!.message).toMatch(/Local .docs\/. directory present/);
  });

  it('warns when no gco-wiki checkout is reachable', async () => {
    const project = makeProject('demo');
    writeClaudeWiring(project, ['../gco-wiki']);

    const results = await projectProfileRule.run(project, manifest('demo'));
    expect(results).toHaveLength(1);
    expect(results[0]!.severity).toBe('warn');
    expect(results[0]!.message).toMatch(/No gco-wiki checkout reachable/);
  });

  it('warns when the checkout exists but the project section is missing', async () => {
    const project = makeProject('demo');
    seedSiblingWiki('demo', false); // checkout present, no <name> section
    writeClaudeWiring(project, ['../gco-wiki']);

    const results = await projectProfileRule.run(project, manifest('demo'));
    expect(results).toHaveLength(1);
    expect(results[0]!.severity).toBe('warn');
    expect(results[0]!.message).toMatch(/no "demo" section/);
  });

  it('warns when .claude/settings.json lacks wiki wiring', async () => {
    const project = makeProject('demo');
    seedSiblingWiki('demo', true);
    // additionalDirectories present but does not reference gco-wiki
    writeClaudeWiring(project, ['../some-other-dir']);

    const results = await projectProfileRule.run(project, manifest('demo'));
    expect(results).toHaveLength(1);
    expect(results[0]!.severity).toBe('warn');
    expect(results[0]!.message).toMatch(/Wiki wiring absent/);
  });

  it('warns when .claude/settings.json is missing entirely', async () => {
    const project = makeProject('demo');
    seedSiblingWiki('demo', true);

    const results = await projectProfileRule.run(project, manifest('demo'));
    expect(results).toHaveLength(1);
    expect(results[0]!.message).toMatch(/Wiki wiring absent/);
  });

  it('emits only warn-severity results (never errors) for a bare project', async () => {
    const project = makeProject('demo');
    fs.mkdirSync(path.join(project, 'docs'));

    const results = await projectProfileRule.run(project, manifest('demo'));
    // docs/ present + no checkout + no wiring = 3 advisory warnings.
    expect(results).toHaveLength(3);
    expect(results.every((r) => r.severity === 'warn')).toBe(true);
    expect(results.every((r) => r.resource === 'project')).toBe(true);
  });
});
