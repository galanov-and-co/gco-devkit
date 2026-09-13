import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fixtureContext } from './engine/template-fixture.js';
import { renderTemplate } from './engine/template.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const devkitRoot = path.resolve(packageRoot, '../..');
const templatePath = path.join(packageRoot, 'templates/root/package.json.eta');
const gitModes = ['scan:secrets:staged', 'scan:secrets:history'] as const;
const safeDirectoryArguments =
  '-e GIT_CONFIG_COUNT=2 ' +
  '-e GIT_CONFIG_KEY_0=safe.directory ' +
  '-e GIT_CONFIG_VALUE_0=/src ' +
  '-e GIT_CONFIG_KEY_1=safe.directory ' +
  '-e GIT_CONFIG_VALUE_1="$GL_GITDIR"';

async function scanScriptsFromTemplate(): Promise<Record<string, string>> {
  const rendered = await renderTemplate(templatePath, fixtureContext);
  return (JSON.parse(rendered) as { scripts: Record<string, string> }).scripts;
}

async function scanScriptsFromDevkitRoot(): Promise<Record<string, string>> {
  const source = await readFile(path.join(devkitRoot, 'package.json'), 'utf8');
  return (JSON.parse(source) as { scripts: Record<string, string> }).scripts;
}

describe('Git-mode secret-scan invocation', () => {
  it('trusts only the mounted worktree and common Git directory', async () => {
    const scripts = await scanScriptsFromTemplate();

    for (const name of gitModes) {
      const script = scripts[name];
      expect(script, `${name} must be rendered`).toBeDefined();
      if (script === undefined) {
        throw new Error(`${name} was not rendered`);
      }
      expect(script).toContain('-v "$GL_GITDIR":"$GL_GITDIR":ro');
      expect(script).toContain(safeDirectoryArguments);
      expect(script.match(/GIT_CONFIG_KEY_[0-9]=safe\.directory/g)).toHaveLength(2);
      expect(script.match(/GIT_CONFIG_VALUE_[0-9]=/g)).toHaveLength(2);
      expect(script).not.toMatch(/GIT_CONFIG_VALUE_[0-9]=['"]?\*/);
      expect(script).toContain('git rev-parse --git-dir >/dev/null 2>&1');
    }
  });

  it('keeps the devkit root mirror byte-identical to the rendered template', async () => {
    const [templateScripts, rootScripts] = await Promise.all([
      scanScriptsFromTemplate(),
      scanScriptsFromDevkitRoot(),
    ]);

    for (const name of gitModes) {
      expect(rootScripts[name]).toBe(templateScripts[name]);
    }
  });
});
