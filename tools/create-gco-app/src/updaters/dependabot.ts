import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import type { Component } from '../engine/template.js';

interface DependabotUpdate {
  'package-ecosystem': string;
  directory: string;
  schedule: { interval: string };
  'rebase-strategy'?: string;
  groups?: Record<string, unknown>;
  'open-pull-requests-limit'?: number;
  labels?: string[];
}

function ecosystemFor(type: Component['type']): string | null {
  switch (type) {
    case 'frontend':
    case 'worker':
    case 'd1':
      return 'npm';
    case 'backend':
      return 'gomod';
  }
}

function buildDependabotUpdate(component: Component): DependabotUpdate {
  const ecosystem = ecosystemFor(component.type) ?? 'npm';

  return {
    'package-ecosystem': ecosystem,
    directory: `/${component.path}`,
    schedule: { interval: 'monthly' },
    'rebase-strategy': 'disabled',
    groups: {
      'all-minor-patch': {
        'applies-to': 'version-updates',
        patterns: ['*'],
        'update-types': ['minor', 'patch'],
      },
    },
    'open-pull-requests-limit': 3,
    labels: ['dependencies'],
  };
}

/** Convert a plain JS object to a yaml node via stringify + parse roundtrip */
function toNode(value: unknown): yaml.Node {
  const doc = yaml.parseDocument(yaml.stringify(value));
  return doc.contents as yaml.Node;
}

/**
 * Add a dependabot ecosystem entry to `.github/dependabot.yml`.
 * The entry is added to the `updates` array if not already present.
 */
export async function updateDependabot(
  projectRoot: string,
  component: Component,
): Promise<void> {
  const ecosystem = ecosystemFor(component.type);
  if (ecosystem === null) return;

  const githubDir = path.join(projectRoot, '.github');
  const depbotPath = path.join(githubDir, 'dependabot.yml');

  await mkdir(githubDir, { recursive: true });

  let doc: yaml.Document;

  if (existsSync(depbotPath)) {
    const content = await readFile(depbotPath, 'utf-8');
    doc = yaml.parseDocument(content);
  } else {
    doc = yaml.parseDocument('version: 2\nupdates: []\n');
  }

  let updates = doc.get('updates');
  if (!updates || !(updates instanceof yaml.YAMLSeq)) {
    doc.set('updates', new yaml.YAMLSeq());
    updates = doc.get('updates');
  }

  const updatesSeq = updates as yaml.YAMLSeq;

  // Check for duplicate (same ecosystem + directory)
  const directory = `/${component.path}`;
  const alreadyExists = updatesSeq.items.some((item) => {
    if (!(item instanceof yaml.YAMLMap)) return false;
    const dir: unknown = item.get('directory');
    const eco: unknown = item.get('package-ecosystem');
    return dir === directory && eco === ecosystem;
  });

  if (!alreadyExists) {
    const newEntry = buildDependabotUpdate(component);
    updatesSeq.add(toNode(newEntry));
  }

  await writeFile(depbotPath, doc.toString(), 'utf-8');
}
