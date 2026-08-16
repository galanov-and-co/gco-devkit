// @vitest-environment jsdom
/**
 * The review surface's page shell and viewer skeleton — plan steps 4.1, 4.2,
 * 4.6 and 4.14.
 *
 * jsdom is selected **per file** by the docblock above rather than in
 * `vitest.unit.config.ts`: every other suite in this package is a node suite
 * that reads files and spawns processes, and a global jsdom would slow all of
 * them down to buy one file a `document`.
 *
 * What is asserted here is the contract the two follow-on units drive:
 * the manifest source line (contract §4), the replicate grouping (step 4.6),
 * the render budget (step 4.14), and blind mode's *omission* posture
 * (contract §7) — a field absent from the blind manifest is never synthesised,
 * defaulted or labelled.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CELL_BOX_PX,
  DEFAULT_IMAGE_BUDGET,
  DOM,
  MANIFEST_SRC_ID,
  boot,
  buildLayout,
  cellsPerBatch,
  clearExtensions,
  isBlind,
  itemArm,
  itemSubject,
  readManifestSrc,
  registerExtension,
  renderSheet,
} from '../src/viewer/viewer.js';

const VIEWER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'viewer');

function sheetHtml(): string {
  return readFileSync(path.join(VIEWER_DIR, 'sheet.html'), 'utf8');
}

/** A sighted manifest: 2 arms × 2 subjects × 3 replicates = 12 cells' worth. */
function sightedManifest(): Record<string, unknown> {
  const arms = ['gpt-image-2', 'flux-flash'];
  const subjects = ['S1', 'S2'];
  const replicates = [0, 1, 2];
  const items = [];
  for (const subjectId of subjects) {
    for (const replicate of replicates) {
      for (const armId of arms) {
        items.push({
          requestKey: `${armId}-${subjectId}-${String(replicate)}`.padEnd(64, '0'),
          file: `../objects/${armId}-${subjectId}-${String(replicate)}.png`,
          armId,
          subjectId,
          replicate,
          hasObject: true,
          endpoint: 'openai/gpt-image-2/edit',
          prompt: 'a portrait of Ada',
          params: { quality: 'high' },
          seed: 12345,
          outcome: 'ok',
          costUsd: 0.219,
          billableUnits: 1,
          ms: 8123,
          attempts: 1,
          error: null,
        });
      }
    }
  }
  return { v: 1, runId: '20260815-142233-a91f3c', blind: false, arms, subjects, replicates, items };
}

/** A blind manifest: contract §7's six-key allowlist, permuted axes. */
function blindManifest(): Record<string, unknown> {
  const arms = ['B', 'A'];
  const subjects = ['C', 'A'];
  const replicates = [0, 1];
  const items = [];
  for (const subjectToken of subjects) {
    for (const replicate of replicates) {
      for (const armToken of arms) {
        items.push({
          requestKey: `${armToken}-${subjectToken}-${String(replicate)}`.padEnd(64, '0'),
          file: `../objects/${armToken}${subjectToken}${String(replicate)}.png`,
          armToken,
          subjectToken,
          replicate,
          hasObject: true,
        });
      }
    }
  }
  return { v: 1, runId: '20260815-142233-a91f3c', blind: true, arms, subjects, replicates, items };
}

/** Installs the emitted page shell into the jsdom document. */
function installShell(): void {
  const html = sheetHtml();
  const body = /<body[^>]*>([\s\S]*)<\/body>/u.exec(html)?.[1] ?? '';
  const head = /<head[^>]*>([\s\S]*)<\/head>/u.exec(html)?.[1] ?? '';
  document.head.innerHTML = head.replace(/<script\b[^>]*\bsrc=[^>]*><\/script>/gu, '');
  document.body.innerHTML = body.replace(/<script\b[^>]*\bsrc=[^>]*><\/script>/gu, '');
}

function root(): HTMLElement {
  const element = document.getElementById(DOM.id.root);
  if (element === null) throw new Error(`no #${DOM.id.root} in the shell`);
  return element;
}

function cells(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[${DOM.attr.cell}]`)];
}

beforeEach(() => {
  installShell();
});

afterEach(() => {
  clearExtensions();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('sheet.html — the page shell (step 4.1)', () => {
  it('carries contract §4’s manifest-src line as the single substitution point', () => {
    const html = sheetHtml();
    const matches = [...html.matchAll(/<script type="application\/json" id="manifest-src">([^<]*)<\/script>/gu)];

    expect(matches).toHaveLength(1);
    expect(matches[0]?.[1]).toBe('"manifest.json"');
  });

  it('loads exactly one module — viewer.js — and no other script src', () => {
    const sources = [...sheetHtml().matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gu)].map((m) => m[1]);

    expect(sources).toEqual(['./viewer.js']);
    expect(sheetHtml()).toContain('type="module"');
  });

  it('references no asset outside contract §4’s emitted list', () => {
    const html = sheetHtml();

    expect(html).not.toMatch(/<link\b[^>]*\brel="stylesheet"/u);
    // No subresource is fetched from a network host: the page must render with
    // the machine offline (a bare mention of the scheme in a comment is fine).
    expect(html).not.toMatch(/(?:src|href)="https?:/u);
    expect(html).not.toMatch(/url\(\s*["']?https?:/u);
    expect(html).not.toMatch(/@import/u);
  });

  it('provides the mount root and the two extension regions', () => {
    expect(document.getElementById(DOM.id.root)).not.toBeNull();
    expect(document.getElementById(DOM.id.toolbar)).not.toBeNull();
    expect(document.getElementById(DOM.id.status)).not.toBeNull();
  });

  it('provides a sticky region beside the transient status line', () => {
    const notices = document.getElementById(DOM.id.notices);

    expect(notices).not.toBeNull();
    expect(notices?.textContent).toBe('');
    // Announced, or a warning the grader is given exactly once is silent to
    // anyone not watching that corner of the page.
    expect(notices?.getAttribute('aria-live')).toBe('polite');
  });
});

describe('viewer.js — the static gate (the file holds every data-loss guard)', () => {
  it('opts itself into type checking, which is the only gate this file has', () => {
    const source = readFileSync(path.join(VIEWER_DIR, 'viewer.js'), 'utf8');

    // `tsconfig.test.json` sets `checkJs: false` and `tsconfig.json` must never
    // gain `allowJs` — it emits, and a compiled copy of this file collides with
    // the postbuild asset copy. The pragma is what `pnpm lint:tsc` acts on.
    expect(source.split('\n')[0]).toBe('// @ts-check');
  });
});

describe('readManifestSrc', () => {
  it('reads the manifest URL from the JSON script (contract §4)', () => {
    expect(readManifestSrc(document)).toBe('manifest.json');
  });

  it('reads the blind variant from the same element, the only difference between the two files', () => {
    const element = document.getElementById(MANIFEST_SRC_ID);
    if (element === null) throw new Error('no manifest-src element');
    element.textContent = '"manifest.blind.json"';

    expect(readManifestSrc(document)).toBe('manifest.blind.json');
  });

  it('throws a named error when the line is missing or is not a string', () => {
    document.getElementById(MANIFEST_SRC_ID)?.remove();
    expect(() => readManifestSrc(document)).toThrow(/manifest-src/u);

    installShell();
    const element = document.getElementById(MANIFEST_SRC_ID);
    if (element === null) throw new Error('no manifest-src element');
    element.textContent = '{"not":"a string"}';
    expect(() => readManifestSrc(document)).toThrow(/manifest-src/u);
  });
});

describe('item accessors', () => {
  it('reads the sighted labels and the blind tokens through one accessor', () => {
    expect(itemArm({ armId: 'gpt-image-2' })).toBe('gpt-image-2');
    expect(itemSubject({ subjectId: 'S1' })).toBe('S1');
    expect(itemArm({ armToken: 'B' })).toBe('B');
    expect(itemSubject({ subjectToken: 'C' })).toBe('C');
  });

  it('never synthesises a label that neither field supplies', () => {
    expect(itemArm({})).toBeNull();
    expect(itemSubject({})).toBeNull();
  });

  it('reads blind mode from the manifest, never inferring it from a missing field', () => {
    expect(isBlind({ blind: true })).toBe(true);
    expect(isBlind({ blind: false })).toBe(false);
    expect(isBlind({})).toBe(false);
  });
});

describe('buildLayout — replicate grouping (step 4.6)', () => {
  it('groups every replicate of one subject × arm cell together, arms as columns', () => {
    const layout = buildLayout(sightedManifest());

    expect(layout.arms).toEqual(['gpt-image-2', 'flux-flash']);
    expect(layout.subjects).toEqual(['S1', 'S2']);
    expect(layout.cells).toHaveLength(4);

    for (const cell of layout.cells) {
      expect(cell.items).toHaveLength(3);
      expect(cell.items.map((item) => item['replicate'])).toEqual([0, 1, 2]);
      expect(new Set(cell.items.map(itemArm))).toEqual(new Set([cell.arm]));
      expect(new Set(cell.items.map(itemSubject))).toEqual(new Set([cell.subject]));
    }
  });

  it('lays cells out in row-major order so a row is one subject and a column is one arm', () => {
    const layout = buildLayout(sightedManifest());

    expect(layout.cells.map((cell) => [cell.subject, cell.arm])).toEqual([
      ['S1', 'gpt-image-2'],
      ['S1', 'flux-flash'],
      ['S2', 'gpt-image-2'],
      ['S2', 'flux-flash'],
    ]);
    expect(layout.cells.map((cell) => cell.armIndex)).toEqual([0, 1, 0, 1]);
    expect(layout.cells.map((cell) => cell.subjectIndex)).toEqual([0, 0, 1, 1]);
  });

  it('keeps the manifest’s axis order — the emitter owns it, the viewer never re-sorts', () => {
    const manifest = sightedManifest();
    manifest['arms'] = ['flux-flash', 'gpt-image-2'];

    expect(buildLayout(manifest).arms).toEqual(['flux-flash', 'gpt-image-2']);
  });

  it('sorts replicates ascending within a cell whatever order the items arrive in', () => {
    const manifest = sightedManifest();
    manifest['items'] = [...(manifest['items'] as unknown[])].reverse();

    for (const cell of buildLayout(manifest).cells) {
      expect(cell.items.map((item) => item['replicate'])).toEqual([0, 1, 2]);
    }
  });

  it('keeps an empty cell rather than collapsing the grid when a cell has no items', () => {
    const manifest = sightedManifest();
    manifest['items'] = (manifest['items'] as { armId: string }[]).filter(
      (item) => item.armId !== 'flux-flash',
    );

    const layout = buildLayout(manifest);
    expect(layout.cells).toHaveLength(4);
    expect(layout.cells.filter((cell) => cell.items.length === 0)).toHaveLength(2);
  });
});

describe('renderSheet — the DOM contract', () => {
  it('renders one row per subject and one cell per arm within it, in axis order', () => {
    renderSheet({ root: root(), manifest: sightedManifest() });

    const rows = [...document.querySelectorAll<HTMLElement>(`[${DOM.attr.row}]`)];
    expect(rows.map((row) => row.dataset['subject'])).toEqual(['S1', 'S2']);

    for (const row of rows) {
      const rowCells = [...row.querySelectorAll<HTMLElement>(`[${DOM.attr.cell}]`)];
      expect(rowCells.map((cell) => cell.dataset['arm'])).toEqual(['gpt-image-2', 'flux-flash']);
    }
  });

  it('puts every replicate of one cell in a single replicate row (step 4.6)', () => {
    renderSheet({ root: root(), manifest: sightedManifest() });

    for (const cell of cells()) {
      const strips = cell.querySelectorAll(`[${DOM.attr.replicates}]`);
      expect(strips).toHaveLength(1);

      const figures = [...strips[0]!.querySelectorAll<HTMLElement>(`[${DOM.attr.item}]`)];
      expect(figures).toHaveLength(3);
      expect(figures.map((figure) => figure.dataset['replicate'])).toEqual(['0', '1', '2']);
      expect(figures.every((figure) => figure.parentElement === strips[0])).toBe(true);
    }
  });

  it('renders one column head per arm, in the manifest’s column order', () => {
    renderSheet({ root: root(), manifest: sightedManifest() });

    const heads = [...document.querySelectorAll<HTMLElement>(`[${DOM.attr.armHead}]`)];
    expect(heads.map((head) => head.dataset['arm'])).toEqual(['gpt-image-2', 'flux-flash']);
  });

  it('exposes the figures by requestKey and a visual order, the seam grading navigates', () => {
    const manifest = sightedManifest();
    const view = renderSheet({ root: root(), manifest });

    expect(view.order).toHaveLength((manifest['items'] as unknown[]).length);
    expect(view.figures.size).toBe(view.order.length);
    for (const key of view.order) expect(view.figures.get(key)?.dataset['requestKey']).toBe(key);
  });

  it('renders a placeholder rather than an <img> when the object is absent', () => {
    const manifest = sightedManifest();
    const items = manifest['items'] as Record<string, unknown>[];
    items[0]!['hasObject'] = false;
    items[0]!['outcome'] = 'refused';

    const view = renderSheet({ root: root(), manifest });
    const figure = view.figures.get(items[0]!['requestKey'] as string);

    expect(figure?.querySelector('img')).toBeNull();
    expect(figure?.querySelector(`[${DOM.attr.missing}]`)).not.toBeNull();
    expect(figure?.dataset['hasObject']).toBe('false');
  });

  it('leaves an overlay slot and a caption inside every frame for the follow-on units', () => {
    const view = renderSheet({ root: root(), manifest: sightedManifest() });
    const figure = view.figures.get(view.order[0]!);

    expect(figure?.querySelector(`[${DOM.attr.overlaySlot}]`)).not.toBeNull();
    expect(figure?.querySelector(`[${DOM.attr.caption}]`)).not.toBeNull();
  });

  it('hides and shows items through setVisibility, the seam the filters drive', () => {
    const view = renderSheet({ root: root(), manifest: sightedManifest() });
    const first = view.order[0]!;

    const hidden = view.setVisibility((item) => item['requestKey'] !== first);
    expect(hidden).toBe(1);
    expect(view.figures.get(first)?.hidden).toBe(true);
    expect(view.figures.get(view.order[1]!)?.hidden).toBe(false);

    expect(view.setVisibility(() => true)).toBe(0);
    expect(view.figures.get(first)?.hidden).toBe(false);
  });

  /**
   * The read side of the same predicate. Unit 2b's `←`/`→` and `z` need to know
   * whether a frame is on screen *before* it is drawn — the render budget draws
   * a bounded batch, so an answer read off `figure.hidden` would call every
   * undrawn frame invisible and stop the walk at the cap's edge.
   */
  it('answers which frames the predicate leaves visible, including ones the budget has not drawn', () => {
    const view = renderSheet({ root: root(), manifest: sightedManifest(), imageBudget: 3 });
    const last = view.order[view.order.length - 1]!;
    expect(view.figures.has(last)).toBe(false);

    view.setVisibility((item) => item['armId'] === 'flux-flash');

    expect(view.isVisible(view.order[0]!)).toBe(false);
    expect(view.isVisible(last)).toBe(true);
    expect(view.isVisible('a-key-this-manifest-never-carried')).toBe(false);
  });

  it('walks to the next visible index in either direction, and reports -1 rather than wrapping', () => {
    const view = renderSheet({ root: root(), manifest: sightedManifest() });
    // 2 subjects × 2 arms × 3 replicates, subject-major with arms inner: the
    // second arm's frames sit at 3–5 and 9–11.
    view.setVisibility((item) => item['armId'] === 'gpt-image-2');

    expect(view.nextVisible(2, 1)).toBe(6);
    expect(view.nextVisible(6, -1)).toBe(2);
    expect(view.nextVisible(8, 1)).toBe(-1);
    expect(view.nextVisible(0, -1)).toBe(-1);

    view.setVisibility(() => false);
    expect(view.nextVisible(0, 1)).toBe(-1);
    expect(view.nextVisible(0, -1)).toBe(-1);
  });

  it('clears a previous render rather than appending a second grid', () => {
    const view = renderSheet({ root: root(), manifest: sightedManifest() });
    renderSheet({ root: root(), manifest: sightedManifest() });

    expect(document.querySelectorAll(`[${DOM.attr.grid}]`)).toHaveLength(1);
    expect(view.root.querySelectorAll(`[${DOM.attr.row}]`)).toHaveLength(2);
  });
});

describe('the render budget (step 4.14)', () => {
  it('sizes a batch in whole cells so a cell’s replicates are never split across screens', () => {
    expect(cellsPerBatch(24, 4)).toBe(6);
    expect(cellsPerBatch(24, 3)).toBe(8);
    expect(cellsPerBatch(2, 9)).toBe(1);
    expect(cellsPerBatch(24, 0)).toBe(24);
  });

  it('defaults to a budget well under a full run’s ~48 objects', () => {
    expect(DEFAULT_IMAGE_BUDGET).toBeGreaterThan(0);
    expect(DEFAULT_IMAGE_BUDGET).toBeLessThan(48);
  });

  it('materialises only the first batch of cells and reveals the rest on demand', () => {
    const view = renderSheet({ root: root(), manifest: sightedManifest(), imageBudget: 3 });

    expect(view.totalCells).toBe(4);
    expect(view.renderedCells).toBe(1);
    expect(cells().filter((cell) => cell.querySelector('img') !== null)).toHaveLength(1);
    expect(document.getElementById(DOM.id.reveal)?.hidden).toBe(false);

    expect(view.revealMore()).toBe(1);
    expect(view.renderedCells).toBe(2);

    view.revealAll();
    expect(view.renderedCells).toBe(4);
    expect(view.isComplete).toBe(true);
    expect(document.getElementById(DOM.id.reveal)?.hidden).toBe(true);
  });

  it('reveals the next batch when the reveal control is clicked', () => {
    const view = renderSheet({ root: root(), manifest: sightedManifest(), imageBudget: 3 });
    document.getElementById(DOM.id.reveal)?.click();

    expect(view.renderedCells).toBe(2);
  });

  it('gives every image lazy loading, async decoding and a fixed box', () => {
    const view = renderSheet({ root: root(), manifest: sightedManifest() });
    const images = [...view.root.querySelectorAll('img')];

    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      expect(image.getAttribute('loading')).toBe('lazy');
      expect(image.getAttribute('decoding')).toBe('async');
      expect(image.getAttribute('width')).toBe(String(CELL_BOX_PX));
      expect(image.getAttribute('height')).toBe(String(CELL_BOX_PX));
      expect(image.getAttribute('src')).toMatch(/^\.\.\/objects\//u);
    }
  });

  it('renders everything in one batch when the budget covers the whole run', () => {
    const view = renderSheet({ root: root(), manifest: sightedManifest(), imageBudget: 999 });

    expect(view.renderedCells).toBe(view.totalCells);
    expect(view.isComplete).toBe(true);
    expect(document.getElementById(DOM.id.reveal)?.hidden).toBe(true);
  });
});

describe('blind mode omits, it does not hide (contract §7)', () => {
  it('renders tokens as the axis labels and no identity anywhere in the page source', () => {
    renderSheet({ root: root(), manifest: blindManifest(), imageBudget: 999 });
    const source = document.documentElement.outerHTML;

    for (const leak of ['gpt-image-2', 'flux-flash', 'S1', 'S2', 'openai/', 'Ada', 'quality', 'costUsd']) {
      expect(source).not.toContain(leak);
    }
    expect([...document.querySelectorAll<HTMLElement>(`[${DOM.attr.armHead}]`)].map((h) => h.dataset['arm'])).toEqual([
      'B',
      'A',
    ]);
  });

  it('labels no field the blind manifest omitted — no outcome, cost, latency or attempt count', () => {
    renderSheet({ root: root(), manifest: blindManifest(), imageBudget: 999 });
    const source = document.documentElement.outerHTML;

    expect(document.querySelector(`[${DOM.attr.outcome}]`)).toBeNull();
    for (const omitted of ['outcome', 'costUsd', 'billableUnits', 'attempts', 'endpoint', 'prompt', 'seed']) {
      expect(source).not.toContain(omitted);
    }
  });

  it('renders an outcome badge in sighted mode only for an outcome that is not a success', () => {
    const manifest = sightedManifest();
    const items = manifest['items'] as Record<string, unknown>[];
    items[0]!['outcome'] = 'refused';
    items[1]!['outcome'] = 'cached';

    renderSheet({ root: root(), manifest, imageBudget: 999 });
    const badges = [...document.querySelectorAll<HTMLElement>(`[${DOM.attr.outcome}]`)];

    expect(badges.map((badge) => badge.dataset['outcome'])).toEqual(['refused']);
  });

  it('renders an ok row and a cached row identically — the viewer never distinguishes them', () => {
    const manifest = sightedManifest();
    const items = manifest['items'] as Record<string, unknown>[];
    items[1]!['outcome'] = 'cached';
    items[1]!['costUsd'] = null;
    items[1]!['attempts'] = 0;

    const view = renderSheet({ root: root(), manifest, imageBudget: 999 });
    const ok = view.figures.get(items[0]!['requestKey'] as string);
    const cached = view.figures.get(items[1]!['requestKey'] as string);
    const shape = (figure: HTMLElement | undefined): string =>
      (figure?.innerHTML ?? '').replaceAll(/(gpt-image-2|flux-flash)-S\d-\d0*/gu, 'KEY');

    expect(shape(ok)).toBe(shape(cached));
  });

  it('marks the document so a follow-on unit can gate an affordance on blind mode', () => {
    renderSheet({ root: root(), manifest: blindManifest(), imageBudget: 999 });
    expect(root().dataset['blind']).toBe('true');

    renderSheet({ root: root(), manifest: sightedManifest(), imageBudget: 999 });
    expect(root().dataset['blind']).toBe('false');
  });
});

describe('cell identity — two different cells never share one bucket', () => {
  /**
   * Contract §2 constrains an `arm.id` and a `subject.id` only by a 64-byte
   * cap, so both are arbitrary strings from `run.config.ts`. Concatenating them
   * to key a cell therefore collides: `'s' + '1a'` and `'s1' + 'a'` are the same
   * string. Every fixture above happens to use ids where that is unambiguous,
   * which is precisely why the defect survived.
   */
  function collidingManifest(): Record<string, unknown> {
    const pairs = [
      ['1a', 's'],
      ['a', 's1'],
      ['a', 's'],
      ['1a', 's1'],
    ];
    const items = pairs.map(([armId, subjectId]) => ({
      requestKey: `${String(armId)}-${String(subjectId)}`.padEnd(64, '0'),
      file: `../objects/${String(armId)}-${String(subjectId)}.png`,
      armId,
      subjectId,
      replicate: 0,
      hasObject: true,
      outcome: 'ok',
    }));
    return { v: 1, runId: 'r', blind: false, arms: ['1a', 'a'], subjects: ['s', 's1'], replicates: [0], items };
  }

  it('puts every item in the cell of the arm that produced it, whatever the ids concatenate to', () => {
    const layout = buildLayout(collidingManifest());

    expect(layout.cells).toHaveLength(4);
    for (const cell of layout.cells) {
      expect(cell.items).toHaveLength(1);
      expect(cell.items.map(itemArm)).toEqual([cell.arm]);
      expect(cell.items.map(itemSubject)).toEqual([cell.subject]);
    }
  });

  it('visits every frame exactly once — a colliding key would appear twice in the navigation order', () => {
    const view = renderSheet({ root: root(), manifest: collidingManifest(), imageBudget: 999 });

    expect(view.order).toHaveLength(4);
    expect(new Set(view.order).size).toBe(4);
  });

  it('renders each frame under its own arm column, and leaves no figure setVisibility cannot reach', () => {
    const view = renderSheet({ root: root(), manifest: collidingManifest(), imageBudget: 999 });

    expect(view.figures.size).toBe(4);
    for (const [requestKey, figure] of view.figures) {
      const cell = figure.closest(`[${DOM.attr.cell}]`) as HTMLElement | null;
      expect(cell?.dataset['arm']).toBe(figure.dataset['arm']);
      expect(cell?.dataset['subject']).toBe(figure.dataset['subject']);
      // An orphaned figure — one a second render overwrote in the map — stays on
      // screen through every filter, which is the render honesty step 4.11 owns.
      expect(figure.isConnected).toBe(true);
      expect(requestKey).toBe(figure.dataset['requestKey']);
    }

    const first = view.order[0]!;
    view.setVisibility((item) => item['requestKey'] !== first);
    expect([...view.root.querySelectorAll<HTMLElement>(`[${DOM.attr.item}]`)].filter((f) => !f.hidden)).toHaveLength(3);
  });
});

describe('an item whose label is absent from the declared axis (contract §6)', () => {
  function ghostManifest(axis: 'arms' | 'subjects'): Record<string, unknown> {
    const labels = axis === 'arms' ? ['A', 'GHOST'] : ['A', 'A'];
    const items = [
      { armId: 'A', subjectId: 'A' },
      axis === 'arms' ? { armId: 'GHOST', subjectId: 'A' } : { armId: 'A', subjectId: 'GHOST' },
    ].map((labelled, index) => ({
      requestKey: `k${String(index)}`.padEnd(64, '0'),
      file: `../objects/k${String(index)}.png`,
      ...labelled,
      replicate: 0,
      hasObject: true,
      outcome: 'ok',
    }));
    return {
      v: 1,
      runId: 'r',
      blind: false,
      arms: axis === 'arms' ? ['A'] : labels.slice(0, 1),
      subjects: axis === 'subjects' ? ['A'] : ['A'],
      replicates: [0],
      items,
    };
  }

  it('renders an undeclared arm as its own column rather than dropping the paid cell', () => {
    const layout = buildLayout(ghostManifest('arms'));

    expect(layout.arms).toEqual(['A', 'GHOST']);
    expect(layout.cells.flatMap((cell) => cell.items)).toHaveLength(2);
  });

  it('renders an undeclared subject as its own row rather than dropping the paid cell', () => {
    const layout = buildLayout(ghostManifest('subjects'));

    expect(layout.subjects).toEqual(['A', 'GHOST']);
    expect(layout.cells.flatMap((cell) => cell.items)).toHaveLength(2);
  });

  it('leaves every item navigable, gradable and reachable by the filters', () => {
    const view = renderSheet({ root: root(), manifest: ghostManifest('arms'), imageBudget: 999 });

    expect(view.order).toHaveLength(2);
    expect(view.figures.size).toBe(2);
    expect([...document.querySelectorAll<HTMLElement>(`[${DOM.attr.armHead}]`)].map((h) => h.dataset['arm'])).toEqual([
      'A',
      'GHOST',
    ]);
  });

  it('keeps the declared axis first and appends the undeclared label, never re-sorting the emitter’s order', () => {
    const manifest = sightedManifest();
    manifest['arms'] = ['flux-flash', 'gpt-image-2'];
    (manifest['items'] as Record<string, unknown>[])[0]!['armId'] = 'zzz-late';

    expect(buildLayout(manifest).arms).toEqual(['flux-flash', 'gpt-image-2', 'zzz-late']);
  });

  it('keeps a declared axis entry that no item carries, so a failing arm still shows a column', () => {
    const manifest = sightedManifest();
    manifest['arms'] = ['gpt-image-2', 'flux-flash', 'never-ran'];

    const layout = buildLayout(manifest);
    expect(layout.arms).toEqual(['gpt-image-2', 'flux-flash', 'never-ran']);
    expect(layout.cells.filter((cell) => cell.arm === 'never-ran').every((cell) => cell.items.length === 0)).toBe(true);
  });

  it('says out loud that it could not place an item carrying no label at all', () => {
    const manifest = sightedManifest();
    delete (manifest['items'] as Record<string, unknown>[])[0]!['armId'];

    const view = renderSheet({ root: root(), manifest, imageBudget: 999 });

    expect(view.order).toHaveLength(11);
    expect(document.getElementById(DOM.id.notices)?.textContent ?? '').toMatch(/1 item/u);
  });
});

/**
 * The empty state (foundation §11 — an empty state invites action).
 *
 * A run whose manifest holds no records renders a masthead over nothing, which
 * is indistinguishable from a page that failed to load — and that reading sends
 * an operator to debug the run rather than to fill it.
 */
describe('a run with no cells', () => {
  function emptyManifest(): Record<string, unknown> {
    return { v: 1, runId: 'r1', blind: false, arms: [], subjects: [], replicates: [], items: [] };
  }

  it('says so, and names the command that fills it', () => {
    renderSheet({ root: root(), manifest: emptyManifest(), imageBudget: 999 });

    const notices = document.getElementById(DOM.id.notices)?.textContent ?? '';
    expect(notices).toMatch(/no cells to show/u);
    expect(notices).toContain('media-lab run');
  });

  /**
   * **It is a message, not a frame.** The empty state must not invent something
   * for the cursor to sit on: `view.order` stays empty, so no verdict key has a
   * `requestKey` to land on — which is the same guarantee `onScreen()` gives on
   * a filter that matches nothing, arrived at from the other direction.
   */
  it('adds nothing the keymap can grade', () => {
    const view = renderSheet({ root: root(), manifest: emptyManifest(), imageBudget: 999 });

    expect(view.order).toEqual([]);
    expect(view.figures.size).toBe(0);
    expect(view.totalCells).toBe(0);
  });

  it('does not fire alongside the unplaced-item notice, which is a different emptiness', () => {
    const manifest = emptyManifest();
    manifest['items'] = [{ requestKey: 'k1', replicate: 0, hasObject: true }];

    renderSheet({ root: root(), manifest, imageBudget: 999 });

    const notices = document.getElementById(DOM.id.notices)?.textContent ?? '';
    expect(notices).toMatch(/1 item/u);
    expect(notices).not.toMatch(/no cells to show/u);
  });
});

describe('the reveal control counts frames the filter actually shows (step 4.11)', () => {
  /** 2 arms × 2 subjects × 1 replicate = 4 cells, 4 frames, one cell per batch. */
  function fourCells(): Record<string, unknown> {
    const items = [];
    for (const subjectId of ['S1', 'S2']) {
      for (const armId of ['a1', 'a2']) {
        items.push({
          requestKey: `${armId}-${subjectId}`.padEnd(64, '0'),
          file: `../objects/${armId}-${subjectId}.png`,
          armId,
          subjectId,
          replicate: 0,
          hasObject: true,
          outcome: 'ok',
        });
      }
    }
    return { v: 1, runId: 'r', blind: false, arms: ['a1', 'a2'], subjects: ['S1', 'S2'], replicates: [0], items };
  }

  function revealLabel(): string {
    return document.getElementById(DOM.id.reveal)?.textContent ?? '';
  }

  it('counts frames, not cells, so the label agrees with the frame counter beside it', () => {
    renderSheet({ root: root(), manifest: fourCells(), imageBudget: 1 });

    expect(revealLabel()).toMatch(/1 more of 3 frames/u);
  });

  it('hides itself when no unrendered frame matches the filter, rather than promising twelve of nothing', () => {
    const view = renderSheet({ root: root(), manifest: fourCells(), imageBudget: 1 });

    view.setVisibility((item) => item['armId'] === 'a1' && item['subjectId'] === 'S1');
    expect(document.getElementById(DOM.id.reveal)?.hidden).toBe(true);

    view.setVisibility(() => true);
    expect(document.getElementById(DOM.id.reveal)?.hidden).toBe(false);
    expect(revealLabel()).toMatch(/of 3 frames/u);
  });

  it('reveals past a batch that matches nothing, so a click always puts a frame on screen', () => {
    const view = renderSheet({ root: root(), manifest: fourCells(), imageBudget: 1 });

    // Only the LAST cell matches. One batch is one cell, so a single-batch
    // reveal would draw a screen with nothing on it.
    view.setVisibility((item) => item['armId'] === 'a2' && item['subjectId'] === 'S2');
    expect(revealLabel()).toMatch(/1 more of 1 frame$/u);

    document.getElementById(DOM.id.reveal)?.click();

    expect(view.isComplete).toBe(true);
    expect([...view.root.querySelectorAll<HTMLElement>(`[${DOM.attr.item}]`)].filter((f) => !f.hidden)).toHaveLength(1);
  });
});

describe('boot — the page entry point', () => {
  it('reads the manifest named by the shell and renders it', async () => {
    const manifest = sightedManifest();
    const requested: string[] = [];
    const fetchImpl = async (url: string): Promise<Response> => {
      requested.push(url);
      return { ok: true, status: 200, json: async () => manifest } as unknown as Response;
    };

    const view = await boot({ doc: document, fetchImpl, imageBudget: 999 });

    expect(requested).toEqual(['manifest.json']);
    expect(view.manifest).toBe(manifest);
    expect(document.querySelectorAll(`[${DOM.attr.row}]`)).toHaveLength(2);
  });

  it('reads the manifest with cache: no-store — a blind manifest is a fresh permutation every run', async () => {
    const manifest = sightedManifest();
    const seen: (string | undefined)[] = [];
    const fetchImpl = async (url: string, init?: { cache?: string }): Promise<Response> => {
      seen.push(`${url}:${init?.cache ?? 'default'}`);
      return { ok: true, status: 200, json: async () => manifest } as unknown as Response;
    };

    await boot({ doc: document, fetchImpl, imageBudget: 999 });

    expect(seen).toEqual(['manifest.json:no-store']);
  });

  it('reports a failed manifest read in the status region rather than a blank page', async () => {
    const fetchImpl = async (): Promise<Response> =>
      ({ ok: false, status: 404, json: async () => ({}) }) as unknown as Response;

    await expect(boot({ doc: document, fetchImpl })).rejects.toThrow(/manifest\.json/u);
    expect(document.getElementById(DOM.id.status)?.textContent).toMatch(/manifest\.json/u);
  });

  it('runs every registered extension against the rendered view, in registration order', async () => {
    const manifest = sightedManifest();
    const fetchImpl = async (): Promise<Response> =>
      ({ ok: true, status: 200, json: async () => manifest }) as unknown as Response;

    const calls: string[] = [];
    registerExtension((view) => {
      calls.push(`grading:${String(view.order.length)}`);
    });
    registerExtension(() => calls.push('overlay'));

    await boot({ doc: document, fetchImpl, imageBudget: 999 });

    expect(calls).toEqual(['grading:12', 'overlay']);
  });

  it('surfaces an extension failure without losing the rendered sheet', async () => {
    const manifest = sightedManifest();
    const fetchImpl = async (): Promise<Response> =>
      ({ ok: true, status: 200, json: async () => manifest }) as unknown as Response;

    registerExtension(() => {
      throw new Error('grading blew up');
    });

    const view = await boot({ doc: document, fetchImpl, imageBudget: 999 });

    expect(view.order).toHaveLength(12);
    expect(document.getElementById(DOM.id.status)?.textContent).toMatch(/grading blew up/u);
  });
});
