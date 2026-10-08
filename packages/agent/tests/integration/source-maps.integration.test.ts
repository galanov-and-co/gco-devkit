// The built `dist/`'s source maps (`pnpm build` comes first): the package publishes `dist/` and no `src/`, so a map
// is of use to a consumer's debugger or stack-trace mapper only when it carries the source it names.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const PACKAGE = path.join(import.meta.dirname, '../..');
const DIST = path.join(PACKAGE, 'dist');

interface SourceMap {
  sources?: unknown[];
  sourcesContent?: unknown[];
}

const built = readdirSync(DIST, { recursive: true, encoding: 'utf8' });

describe('the published source maps', () => {
  it('the package publishes dist and no src', () => {
    const manifest = JSON.parse(readFileSync(path.join(PACKAGE, 'package.json'), 'utf8')) as {
      files: string[];
    };
    expect(manifest.files).toEqual(['dist', 'README.md']);
  });

  it('every built script has a map, and every map holds the content of each source it names', () => {
    const scripts = built.filter((file) => file.endsWith('.js'));
    const maps = built.filter((file) => file.endsWith('.js.map'));
    expect(scripts.length).toBeGreaterThan(0);
    expect(maps.sort()).toEqual(scripts.map((file) => `${file}.map`).sort());
    const lacking = maps.filter((file) => {
      const map = JSON.parse(readFileSync(path.join(DIST, file), 'utf8')) as SourceMap;
      const sources = map.sources ?? [];
      const contents = map.sourcesContent ?? [];
      return !(
        sources.length > 0 &&
        contents.length === sources.length &&
        contents.every((content) => typeof content === 'string' && content !== '')
      );
    });
    expect(lacking).toEqual([]);
  });
});
