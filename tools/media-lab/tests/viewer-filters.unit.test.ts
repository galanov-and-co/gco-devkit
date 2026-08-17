// @vitest-environment jsdom
/**
 * The dummy-text overlay, click-to-zoom and the filters — plan steps 4.9, 4.10
 * and 4.11.
 *
 * **What this file is defending.** Three of the bake-off's five zero-cost
 * habits are structural in this surface, and two of them land here:
 *
 * - **Habit 4 — composite a dummy paragraph over every page.** A page is never
 *   seen bare in the product, and the reserved lower third has *no other test*.
 *   So the tests below assert the paragraph is really 40 words, that it really
 *   lands in the lower-third slot, and that it is sized against the product's
 *   own body step rather than the viewer's — a paragraph set at the *viewer's*
 *   type scale would be a different, easier test than the one the habit names.
 * - **Habit 3 — zoom on faces.** Native resolution is free here: contract §10
 *   forbids re-encoding, so no thumbnail artifact exists and the full object is
 *   already the `<img src>`. The test asserts the zoomed image carries *no*
 *   dimension attributes, because a `width`/`height` pair is exactly how the
 *   grid's fixed box would silently follow the image into the zoom.
 *
 * **Why the verdict filter is tested against an unrendered cell.** The render
 * budget draws a bounded batch of cells (step 4.14), so a filter built on the
 * `data-verdict` attribute would be honest only about the cells that happen to
 * be drawn and would silently reveal the rest. The test therefore grades a cell
 * the budget has *not* materialised, filters, and only then reveals — a
 * DOM-reading filter passes every other test in this file and fails that one.
 *
 * **Blind mode omits, it does not hide.** The arm and subject filters are built
 * from the tokens the manifest actually carries; the last describe scans the
 * whole rendered page — controls, captions and the object paths this unit puts
 * on screen — for identity. The path is checked rather than assumed: an earlier
 * draft of this plan wrote outputs to a path carrying the subject name while its
 * test asserted only that manifest *fields* were omitted, and it passed green
 * while the blinding was defeated by the image path.
 *
 * jsdom is selected per file by the docblock above, matching `viewer.unit.test.ts`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it } from 'vitest';

import {
  CELL_BOX_PX,
  DOM,
  OVERLAY_ASSUMED_PAGE_PX,
  OVERLAY_BODY_PX,
  OVERLAY_PARAGRAPH,
  OVERLAY_PARAGRAPH_URL,
  installGrading,
  installReview,
  overlayScale,
  readOverlayParagraph,
  renderSheet,
  setZoomHandler,
} from '../src/viewer/viewer.js';

const VIEWER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'viewer');

function sheetHtml(): string {
  return readFileSync(path.join(VIEWER_DIR, 'sheet.html'), 'utf8');
}

function installShell(doc: Document): void {
  const html = sheetHtml();
  const body = /<body[^>]*>([\s\S]*)<\/body>/u.exec(html)?.[1] ?? '';
  const head = /<head[^>]*>([\s\S]*)<\/head>/u.exec(html)?.[1] ?? '';
  doc.head.innerHTML = head.replace(/<script\b[^>]*\bsrc=[^>]*><\/script>/gu, '');
  doc.body.innerHTML = body.replace(/<script\b[^>]*\bsrc=[^>]*><\/script>/gu, '');
}

function key(n: number): string {
  return `k${String(n)}`.padEnd(64, '0');
}

/** A sighted manifest: 2 arms × 2 subjects × 2 replicates = 8 items. */
function sightedManifest(): Record<string, unknown> {
  const items: Record<string, unknown>[] = [];
  let n = 0;
  for (const subjectId of ['S1', 'S2']) {
    for (const armId of ['gpt-image-2', 'flux-flash']) {
      for (const replicate of [0, 1]) {
        n += 1;
        items.push({
          requestKey: key(n),
          file: `../objects/${key(n)}.png`,
          armId,
          subjectId,
          replicate,
          hasObject: true,
          outcome: 'ok',
        });
      }
    }
  }
  return { v: 1, runId: 'r1', blind: false, arms: ['gpt-image-2', 'flux-flash'], subjects: ['S1', 'S2'], replicates: [0, 1], items };
}

/** The blind manifest: contract §7's six-key allowlist, tokens, permuted axes. */
function blindManifest(): Record<string, unknown> {
  const items: Record<string, unknown>[] = [];
  let n = 0;
  for (const subjectToken of ['B', 'A']) {
    for (const armToken of ['B', 'A']) {
      for (const replicate of [0, 1]) {
        n += 1;
        items.push({
          requestKey: key(n),
          file: `../objects/${key(n)}.png`,
          armToken,
          subjectToken,
          replicate,
          hasObject: true,
        });
      }
    }
  }
  return { v: 1, runId: 'r1', blind: true, arms: ['B', 'A'], subjects: ['B', 'A'], replicates: [0, 1], items };
}

interface Page {
  doc: Document;
  win: Window & typeof globalThis;
  view: Record<string, unknown>;
  grading: Record<string, unknown>;
  review: Record<string, unknown>;
  figures: Map<string, HTMLElement>;
  press: (k: string) => void;
  visible: () => string[];
  destroy: () => void;
}

const openPages: Page[] = [];

function openPage(
  options: {
    manifest?: Record<string, unknown>;
    imageBudget?: number;
    paragraphBody?: string | null;
  } = {},
): Page {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'http://localhost:63342/study/out/r1/sheet.html',
  });
  const win = dom.window as unknown as Window & typeof globalThis;
  const doc = win.document;
  installShell(doc);

  const rootElement = doc.getElementById(DOM.id.root);
  if (rootElement === null) throw new Error('no #sheet in the shell');

  const rendered = renderSheet({
    root: rootElement,
    manifest: options.manifest ?? sightedManifest(),
    imageBudget: options.imageBudget ?? 999,
  });

  const gradesFetch = async (): Promise<unknown> => ({ ok: false, status: 404, text: async (): Promise<string> => '' });
  const grading = installGrading(rendered, {
    storage: null,
    fetchImpl: gradesFetch,
    handles: { get: async (): Promise<unknown> => null, set: async (): Promise<void> => undefined },
  }) as unknown as Record<string, unknown>;

  const paragraphFetch = async (url: string): Promise<unknown> => {
    if (url !== OVERLAY_PARAGRAPH_URL) throw new Error(`unexpected read of ${url}`);
    if (options.paragraphBody == null) return { ok: false, status: 404, text: async (): Promise<string> => '' };
    return { ok: true, status: 200, text: async (): Promise<string> => options.paragraphBody as string };
  };
  const review = installReview(rendered, { fetchImpl: paragraphFetch }) as unknown as Record<string, unknown>;

  const figures = rendered.figures;
  const page: Page = {
    doc,
    win,
    view: rendered as unknown as Record<string, unknown>,
    grading,
    review,
    figures,
    press: (k: string): void => {
      doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    },
    visible: (): string[] => [...figures].filter(([, figure]) => !figure.hidden).map(([requestKey]) => requestKey),
    destroy: (): void => {
      (review['dispose'] as () => void)();
      (grading['dispose'] as () => void)();
      dom.window.close();
    },
  };
  openPages.push(page);
  return page;
}

async function ready(page: Page): Promise<void> {
  await (page.grading['ready'] as Promise<void>);
  await (page.review['ready'] as Promise<void>);
}

function click(page: Page, element: Element): void {
  element.dispatchEvent(new page.win.MouseEvent('click', { bubbles: true, cancelable: true }));
}

afterEach(() => {
  while (openPages.length > 0) openPages.pop()?.destroy();
  setZoomHandler(null);
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

// ---------------------------------------------------------------------------
// Step 4.9 — the dummy paragraph overlay
// ---------------------------------------------------------------------------

describe('the dummy-text overlay (step 4.9)', () => {
  it('is exactly forty words, because the habit names the length', () => {
    expect(OVERLAY_PARAGRAPH.trim().split(/\s+/u)).toHaveLength(40);
  });

  it('composites the constant into the lower-third slot of every materialised frame', async () => {
    const page = await withPage();

    const slots = [...page.figures.values()].map((figure) => figure.querySelector(`[${DOM.attr.overlaySlot}]`));
    expect(slots).toHaveLength(8);
    for (const slot of slots) {
      const text = slot?.querySelector(`[${DOM.attr.overlayText}]`);
      expect(text?.textContent).toBe(OVERLAY_PARAGRAPH);
    }
  });

  it('reserves the lower third in the stylesheet, so the paragraph lands where the product puts text', () => {
    expect(sheetHtml()).toMatch(/inset:\s*66\.667%\s+0\s+0/u);
  });

  it('lets `in/style/paragraph.txt` override the constant when the study ships one', async () => {
    const page = await withPage({ paragraphBody: '  A different forty words entirely.  ' });

    expect(page.review['paragraph']).toBe('A different forty words entirely.');
    const text = [...page.figures.values()][0]?.querySelector(`[${DOM.attr.overlayText}]`);
    expect(text?.textContent).toBe('A different forty words entirely.');
  });

  it('keeps the constant when the file is absent, empty, or unreadable', async () => {
    expect((await readOverlayParagraph(async () => ({ ok: false, status: 404 }))).text).toBe(OVERLAY_PARAGRAPH);
    expect((await readOverlayParagraph(async () => ({ ok: true, status: 200, text: async () => '   ' }))).text).toBe(OVERLAY_PARAGRAPH);
    expect(
      (
        await readOverlayParagraph(async () => {
          throw new Error('offline');
        })
      ).text,
    ).toBe(OVERLAY_PARAGRAPH);
    expect((await readOverlayParagraph(null)).source).toBe('constant');
  });

  it('reads the override from the study’s own input directory, two levels up from out/<runId>/', () => {
    expect(OVERLAY_PARAGRAPH_URL).toBe('../../in/style/paragraph.txt');
  });

  it('sets the paragraph at the PRODUCT’s body step, scaled by how far the object is scaled down', () => {
    // The frame box is a shrunken page. Setting 17px there would render the
    // paragraph several times larger, relative to the art, than the reader ever
    // sees it — a different and much easier test than the habit names.
    expect(overlayScale(CELL_BOX_PX, 1024)).toBeCloseTo(CELL_BOX_PX / 1024, 10);
    expect(overlayScale(512, 1024)).toBe(0.5);
    expect(overlayScale(1024, 1024)).toBe(1);
    // Until the image reports its own width, the assumed page width stands in.
    expect(overlayScale(CELL_BOX_PX, 0)).toBeCloseTo(CELL_BOX_PX / OVERLAY_ASSUMED_PAGE_PX, 10);
    expect(overlayScale(0, 0)).toBeGreaterThan(0);

    const html = sheetHtml();
    expect(html).toContain(`--overlay-body: ${String(OVERLAY_BODY_PX)}px`);
    expect(html).toMatch(/font-size:\s*calc\(var\(--overlay-body\)\s*\*\s*var\(--overlay-scale/u);
  });

  it('carries the computed scale on the frame itself, so each frame is honest about its own object', async () => {
    const page = await withPage();
    const figure = [...page.figures.values()][0];

    expect(Number(figure?.style.getPropertyValue('--overlay-scale'))).toBeCloseTo(CELL_BOX_PX / OVERLAY_ASSUMED_PAGE_PX, 10);
  });

  it('is toggleable — a page is never seen bare, but the bare page still has to be inspectable', async () => {
    const page = await withPage();
    const toggle = page.doc.getElementById(DOM.id.overlayToggle);
    const root = page.doc.getElementById(DOM.id.root);

    expect(root?.dataset['overlay']).toBe('on');
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');

    click(page, toggle as Element);
    expect(root?.dataset['overlay']).toBe('off');
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');

    click(page, toggle as Element);
    expect(root?.dataset['overlay']).toBe('on');
    expect(sheetHtml()).toMatch(/\[data-overlay="off"\]/u);
  });

  it('composites onto frames the render budget reveals later', async () => {
    const page = await withPage({ imageBudget: 2 });
    expect(page.figures.size).toBeLessThan(8);

    (page.view['revealAll'] as () => number)();
    // A batch arrives without a click — the `IntersectionObserver` reveals it —
    // so the overlay follows the DOM through a `MutationObserver`, which is a
    // microtask. Settling it is what a browser does before the next paint.
    await settle(page);

    for (const figure of page.figures.values()) {
      expect(figure.querySelector(`[${DOM.attr.overlayText}]`)?.textContent).toBe(OVERLAY_PARAGRAPH);
    }
  });
});

// ---------------------------------------------------------------------------
// Step 4.10 — click-to-zoom at native resolution
// ---------------------------------------------------------------------------

describe('click-to-zoom (step 4.10)', () => {
  it('opens on z — the key contract §7 fixes — for the frame under the cursor', async () => {
    const page = await withPage();
    const layer = page.doc.getElementById(DOM.id.zoom);

    expect(layer?.hidden).toBe(true);
    page.press('z');

    expect(layer?.hidden).toBe(false);
    expect(page.review['zoomedKey']).toBeDefined();
    expect((page.review['zoomedKey'] as () => string | null)()).toBe(key(1));
  });

  it('opens on a click on the image itself', async () => {
    const page = await withPage();
    const box = page.figures.get(key(3))?.querySelector('img');

    click(page, box as Element);

    expect((page.review['zoomedKey'] as () => string | null)()).toBe(key(3));
  });

  it('shows the object at NATIVE resolution — no dimension attributes follow it out of the grid', async () => {
    const page = await withPage();
    page.press('z');
    const image = page.doc.getElementById(DOM.id.zoomImage);

    expect(image?.getAttribute('src')).toBe(`../objects/${key(1)}.png`);
    expect(image?.getAttribute('width')).toBeNull();
    expect(image?.getAttribute('height')).toBeNull();
    expect(sheetHtml()).toMatch(/#sheet-zoom-image[\s\S]{0,200}max-width:\s*none/u);
  });

  it('carries the overlay at reader size — scale 1 — because zoom is where the paragraph is judged', async () => {
    const page = await withPage();
    page.press('z');

    const zoomText = page.doc.querySelector(`#${DOM.id.zoom} [${DOM.attr.overlayText}]`);
    expect(zoomText?.textContent).toBe(OVERLAY_PARAGRAPH);
    expect(sheetHtml()).toMatch(/\.zoom__frame[\s\S]{0,200}--overlay-scale:\s*1/u);
  });

  it('closes on z again, on Escape and on the close control, and gives focus back to the frame', async () => {
    const page = await withPage();
    const layer = page.doc.getElementById(DOM.id.zoom);

    page.press('z');
    page.press('z');
    expect(layer?.hidden).toBe(true);

    page.press('z');
    page.doc.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(layer?.hidden).toBe(true);

    page.press('z');
    click(page, page.doc.getElementById(DOM.id.zoomClose) as Element);
    expect(layer?.hidden).toBe(true);
    expect(page.doc.activeElement).toBe(page.figures.get(key(1)));
  });

  it('does not open on a frame with no object, and says why', async () => {
    const manifest = sightedManifest();
    (manifest['items'] as Record<string, unknown>[])[0]!['hasObject'] = false;
    const page = await withPage({ manifest });

    page.press('z');

    expect(page.doc.getElementById(DOM.id.zoom)?.hidden).toBe(true);
    expect(page.doc.getElementById(DOM.id.status)?.textContent).toMatch(/no object/u);
  });

  /**
   * The layer declares `role="dialog" aria-modal="true"`, which is a promise to
   * assistive technology that the rest of the page is unreachable while it is
   * open. `foundation.md` §9 puts keyboard behaviour on the non-negotiable
   * floor, so the promise has to be kept rather than merely declared: without
   * containment Tab walks straight into the grid underneath, and the grader is
   * typing verdicts at frames they cannot see.
   */
  describe('the zoom layer keeps the guarantee aria-modal claims', () => {
    it('declares itself modal', async () => {
      const page = await withPage();
      const layer = page.doc.getElementById(DOM.id.zoom);

      expect(layer?.getAttribute('role')).toBe('dialog');
      expect(layer?.getAttribute('aria-modal')).toBe('true');
    });

    it('pulls Tab back into the layer from a frame in the grid underneath', async () => {
      const page = await withPage();
      page.press('z');

      page.figures.get(key(1))?.focus();
      const event = new page.win.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      page.doc.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(page.doc.getElementById(DOM.id.zoom)?.contains(page.doc.activeElement)).toBe(true);
    });

    it('cycles within the layer rather than leaving it, forwards and backwards', async () => {
      const page = await withPage();
      page.press('z');

      for (const shiftKey of [false, true]) {
        const event = new page.win.KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
        page.doc.dispatchEvent(event);

        expect(event.defaultPrevented).toBe(true);
        expect(page.doc.getElementById(DOM.id.zoom)?.contains(page.doc.activeElement)).toBe(true);
      }
    });

    it('leaves Tab entirely alone while nothing is zoomed', async () => {
      const page = await withPage();
      const event = new page.win.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      page.doc.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
    });
  });

  it('leaves the verdict keys working while it is open — grading is why the grader zoomed', async () => {
    const page = await withPage();
    page.press('z');
    page.press('1');

    expect((page.grading['store'] as Record<string, unknown>) as unknown).toBeDefined();
    expect(page.figures.get(key(1))?.dataset['verdict']).toBe('keep');
  });
});

// ---------------------------------------------------------------------------
// Step 4.11 — the filters
// ---------------------------------------------------------------------------

describe('the filters (step 4.11)', () => {
  it('filters by arm', async () => {
    const page = await withPage();

    const hidden = (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'flux-flash');

    expect(hidden).toBe(4);
    for (const [requestKey, figure] of page.figures) {
      expect(figure.hidden).toBe(figure.dataset['arm'] !== 'flux-flash');
      expect(typeof requestKey).toBe('string');
    }
  });

  it('filters by subject', async () => {
    const page = await withPage();

    (page.review['setFilter'] as (name: string, value: string) => number)('subject', 'S2');

    expect(page.visible()).toHaveLength(4);
    for (const figure of page.figures.values()) {
      if (!figure.hidden) expect(figure.dataset['subject']).toBe('S2');
    }
  });

  it('composes arm with subject rather than replacing it', async () => {
    const page = await withPage();
    const setFilter = page.review['setFilter'] as (name: string, value: string) => number;

    setFilter('arm', 'flux-flash');
    setFilter('subject', 'S2');

    expect(page.visible()).toHaveLength(2);
  });

  it('clears a filter when it is set back to the empty value', async () => {
    const page = await withPage();
    const setFilter = page.review['setFilter'] as (name: string, value: string) => number;

    setFilter('arm', 'flux-flash');
    setFilter('arm', '');

    expect(page.visible()).toHaveLength(8);
  });

  it('drives the filters from the mounted controls, not only from the API', async () => {
    const page = await withPage();
    const select = page.doc.getElementById(DOM.id.filterArm) as HTMLSelectElement;

    expect([...select.options].map((option) => option.value)).toEqual(['', 'gpt-image-2', 'flux-flash']);
    select.value = 'gpt-image-2';
    select.dispatchEvent(new page.win.Event('change', { bubbles: true }));

    expect(page.visible()).toHaveLength(4);
  });

  it('filters by verdict, reading the grade store — never a data-verdict attribute off the DOM', async () => {
    // The budget draws 2 cells of 4, so half the run is not in the DOM at all.
    // A filter built on the attribute is honest only about what is drawn, and
    // reveals the rest.
    const page = await withPage({ imageBudget: 2 });
    const store = (page.grading['store'] as Record<string, unknown>);
    const record = store['recordVerdict'] as (requestKey: string, verdict: string) => void;

    record(key(1), 'keep');
    record(key(8), 'keep'); // in the LAST cell — not materialised yet
    expect(page.figures.has(key(8))).toBe(false);

    (page.review['setFilter'] as (name: string, value: string) => number)('verdict', 'keep');
    (page.view['revealAll'] as () => number)();

    expect(page.visible().sort()).toEqual([key(1), key(8)].sort());
  });

  it('filters to the ungraded frames, which is how a grader finds what is left', async () => {
    const page = await withPage();
    ((page.grading['store'] as Record<string, unknown>)['recordVerdict'] as (k: string, v: string) => void)(key(1), 'reject');

    (page.review['setFilter'] as (name: string, value: string) => number)('verdict', 'ungraded');

    expect(page.visible()).toHaveLength(7);
    expect(page.visible()).not.toContain(key(1));
  });

  /**
   * Driven from the `ungraded` filter rather than from an empty `reject` one.
   * Both re-apply on a verdict change, but only this one is a flow a grader can
   * actually be in: the keymap refuses a verdict against a frame no filter
   * leaves on screen, so grading from a page showing nothing is not a state
   * this surface can reach.
   */
  it('re-applies when a verdict changes under an active verdict filter', async () => {
    const page = await withPage();
    (page.review['setFilter'] as (name: string, value: string) => number)('verdict', 'ungraded');
    expect(page.visible()).toHaveLength(8);

    page.press('3');
    (page.review['apply'] as () => number)();

    expect(page.visible()).toHaveLength(7);
    expect(page.visible()).not.toContain(key(1));
  });

  it('hides one item at a time from its own control, and restores them together', async () => {
    const page = await withPage();
    const hide = page.figures.get(key(2))?.querySelector(`[${DOM.attr.hideItem}]`);

    click(page, hide as Element);

    expect(page.figures.get(key(2))?.hidden).toBe(true);
    expect(page.visible()).toHaveLength(7);

    const restore = page.doc.getElementById(DOM.id.restore);
    expect(restore?.hidden).toBe(false);
    expect(restore?.textContent).toMatch(/1/u);

    click(page, restore as Element);
    expect(page.visible()).toHaveLength(8);
    expect(page.doc.getElementById(DOM.id.restore)?.hidden).toBe(true);
  });

  it('re-applies every filter to frames the render budget reveals later', async () => {
    const page = await withPage({ imageBudget: 2 });
    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'flux-flash');

    (page.view['revealAll'] as () => number)();

    expect(page.figures.size).toBe(8);
    for (const figure of page.figures.values()) {
      expect(figure.hidden).toBe(figure.dataset['arm'] !== 'flux-flash');
    }
  });

  it('moves the keyboard cursor off a frame a filter just hid', async () => {
    const page = await withPage();
    expect(page.figures.get(key(1))?.hasAttribute(DOM.attr.cursor)).toBe(true);

    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'flux-flash');

    expect((page.grading['cursorKey'] as () => string | null)()).toBe(key(3));
    expect(page.figures.get(key(3))?.hasAttribute(DOM.attr.cursor)).toBe(true);
  });

  it('reports what is showing, in the page’s one voice', async () => {
    const page = await withPage();
    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'flux-flash');

    expect(page.doc.getElementById(DOM.id.status)?.textContent).toMatch(/4 of 8/u);
  });

  /**
   * **Grading a frame must reach a fixed point.** Both units re-decorate from a
   * `MutationObserver` on `view.root`, and every write those passes make is
   * inside it: `badge.textContent = verdict` queues a childList record even
   * when the text is identical, and `setAttribute` queues an attribute record
   * even when the value is (the DOM spec's "change an attribute" step does not
   * compare). One unguarded write closes the circle — and because observer
   * callbacks are microtasks, the page then never reaches its next *task*
   * again: not a slow page, a frozen tab, on the single most common action the
   * surface has.
   *
   * Asserted by counting records rather than by waiting on a timer: a timer
   * inside a microtask loop never fires, so a wait would hang CI instead of
   * failing it.
   */
  it('reaches a fixed point after a verdict rather than re-decorating forever', async () => {
    const page = await withPage({ imageBudget: 2 });
    (page.review['setFilter'] as (name: string, value: string) => number)('verdict', 'ungraded');

    const records: MutationRecord[] = [];
    const observer = new page.win.MutationObserver((batch) => records.push(...batch));
    const rootElement = page.doc.getElementById(DOM.id.root);
    observer.observe(rootElement as Node, { childList: true, subtree: true, attributes: true });

    page.press('1');
    const drain = async (times: number): Promise<void> => {
      for (let tick = 0; tick < times; tick += 1) await Promise.resolve();
    };

    await drain(10);
    const settled = records.length;
    await drain(30);
    observer.disconnect();

    expect(records.length).toBe(settled);
    expect(page.doc.getElementById(DOM.id.status)?.textContent).toMatch(/showing 7 of 8 frames/u);
    expect(page.figures.get(key(1))?.hidden).toBe(true);
  });

  /**
   * The **other half** of that guard, and until now the untested one: removing
   * the change-check from `scaleOverlay` leaves every test above green.
   *
   * It cannot be caught from the DOM here. `decorate()` re-scales every
   * materialised frame on each observer pass, and per the DOM spec an identical
   * `style` write still queues an attribute record — but **jsdom queues nothing
   * when the serialized value is unchanged**, so the very records that would
   * expose the missing guard do not exist in this environment. The browser is
   * where it bites and the browser is not what runs CI, so the guard is asserted
   * where it *is* observable: in the source of the write itself.
   */
  it('guards the overlay-scale write on an actual change — asserted in the source, because jsdom cannot see it', () => {
    const source = readFileSync(path.join(VIEWER_DIR, 'viewer.js'), 'utf8');

    expect(source).toMatch(/if \(figure\.style\.getPropertyValue\('--overlay-scale'\) !== scale\)\s*figure\.style\.setProperty/u);
    expect(source).not.toMatch(/^\s*figure\.style\.setProperty\('--overlay-scale', scale\);/mu);
  });

  it('shows each object’s path, so a rejected image is findable on disk', async () => {
    const page = await withPage();
    const paths = [...page.figures.values()].map((figure) => figure.querySelector(`[${DOM.attr.objectPath}]`)?.textContent);

    expect(paths).toHaveLength(8);
    expect(paths[0]).toBe(`../objects/${key(1)}.png`);
    expect(new Set(paths).size).toBe(8);
  });

  it('keeps a rejected frame’s path on screen even while the path toggle is off', async () => {
    const page = await withPage();
    const root = page.doc.getElementById(DOM.id.root);

    expect(root?.dataset['paths']).toBe('off');
    click(page, page.doc.getElementById(DOM.id.pathsToggle) as Element);
    expect(root?.dataset['paths']).toBe('on');
    click(page, page.doc.getElementById(DOM.id.pathsToggle) as Element);

    // The stylesheet, not a class toggle, is what keeps the rejected one visible.
    expect(sheetHtml()).toMatch(/\[data-paths="off"\]\s*\.frame:not\(\[data-verdict="reject"\]\)\s*\.frame__path/u);
  });
});

// ---------------------------------------------------------------------------
// Navigation under an active filter — the keymap over the *visible* set
// ---------------------------------------------------------------------------

/**
 * **What this describe is defending.** A filter that hides frames and a cursor
 * that walks every frame are the same defect twice: `←`/`→` stepped through
 * `view.order`, which is subject-major with arms inner, so the *second* `→` of
 * any arm-filtered session left the filtered column — and in a real browser
 * `focus()` on a `display: none` figure is a no-op, so `document.activeElement`
 * does not move and there is **no visible feedback at all**. The grader sees the
 * same frame, presses `3`, and the reject lands on another arm's image. Under
 * the `ungraded` filter — the "find what's left" flow — the same walk silently
 * re-grades the frames that just vanished.
 *
 * The filter-change hand-off (`ensureCursorVisible`) closes this hole only on a
 * filter change; these tests close it on every keystroke in between.
 */
describe('the keymap navigates the visible set, not the hidden one', () => {
  it('walks → over the frames the arm filter left on screen, in the exact order the grid shows them', async () => {
    const page = await withPage();
    const cursorKey = page.grading['cursorKey'] as () => string | null;
    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'gpt-image-2');

    // The reported walk: order is k1 k2 | k3 k4 | k5 k6 | k7 k8, subject-major
    // with arms inner, so k3/k4 are the *other* arm and are off screen.
    expect(cursorKey()).toBe(key(1));
    page.press('ArrowRight');
    expect(cursorKey()).toBe(key(2));
    page.press('ArrowRight');
    expect(cursorKey()).toBe(key(5));
    page.press('ArrowRight');
    expect(cursorKey()).toBe(key(6));

    for (const requestKey of [key(1), key(2), key(5), key(6)]) {
      expect(page.figures.get(requestKey)?.hidden).toBe(false);
    }
  });

  it('never lets a verdict key land on a frame the grader cannot see', async () => {
    const page = await withPage();
    const store = page.grading['store'] as Record<string, unknown>;
    const verdictOf = store['verdictOf'] as (k: string) => string | null;
    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'gpt-image-2');

    page.press('ArrowRight');
    page.press('ArrowRight');
    page.press('3');

    expect(verdictOf(key(3))).toBeNull();
    expect(verdictOf(key(5))).toBe('reject');
    expect(page.figures.get(key(5))?.dataset['verdict']).toBe('reject');
  });

  it('clamps on the last visible frame rather than walking past it into hidden ones', async () => {
    const page = await withPage();
    const cursorKey = page.grading['cursorKey'] as () => string | null;
    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'gpt-image-2');

    for (let index = 0; index < 10; index += 1) page.press('ArrowRight');
    expect(cursorKey()).toBe(key(6));

    for (let index = 0; index < 10; index += 1) page.press('ArrowLeft');
    expect(cursorKey()).toBe(key(1));
  });

  it('skips backwards too — ← is the same walk in reverse', async () => {
    const page = await withPage();
    const cursorKey = page.grading['cursorKey'] as () => string | null;
    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'flux-flash');

    expect(cursorKey()).toBe(key(3));
    page.press('ArrowRight');
    page.press('ArrowRight');
    expect(cursorKey()).toBe(key(7));
    page.press('ArrowLeft');
    expect(cursorKey()).toBe(key(4));
  });

  it('does not walk back onto a frame the verdict filter just removed', async () => {
    // The `ungraded` flow: every grade the grader records vanishes, and a cursor
    // that walks the whole order re-grades what it just graded.
    const page = await withPage();
    const cursorKey = page.grading['cursorKey'] as () => string | null;
    const store = page.grading['store'] as Record<string, unknown>;
    const record = store['recordVerdict'] as (k: string, verdict: string) => void;
    record(key(2), 'keep');
    record(key(3), 'keep');

    (page.review['setFilter'] as (name: string, value: string) => number)('verdict', 'ungraded');

    expect(cursorKey()).toBe(key(1));
    page.press('ArrowRight');

    expect(cursorKey()).toBe(key(4));
    page.press('1');
    expect((store['verdictOf'] as (k: string) => string | null)(key(2))).toBe('keep');
    expect((store['verdictOf'] as (k: string) => string | null)(key(4))).toBe('keep');
  });

  it('reaches a visible frame the render budget has not drawn yet', async () => {
    // Skipping must still work past a batch that matches nothing: the walk goes
    // through `ensureRendered`, which reveals batch after batch until the frame
    // it was asked for is materialised.
    const page = await withPage({ imageBudget: 2 });
    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'gpt-image-2');
    expect(page.figures.has(key(5))).toBe(false);

    page.press('ArrowRight');
    page.press('ArrowRight');

    expect((page.grading['cursorKey'] as () => string | null)()).toBe(key(5));
    expect(page.figures.get(key(5))?.hidden).toBe(false);
  });

  it('stays put and says so when the filter leaves nothing on screen', async () => {
    const page = await withPage();
    const cursorKey = page.grading['cursorKey'] as () => string | null;
    (page.review['setFilter'] as (name: string, value: string) => number)('verdict', 'reject');
    expect(page.visible()).toHaveLength(0);

    page.press('ArrowRight');

    expect(cursorKey()).toBe(key(1));
    expect(page.doc.getElementById(DOM.id.status)?.textContent).toMatch(/no frames match/u);
  });

  /**
   * **The walk is not the whole hole.** `nextVisible` keeps ←/→ on the visible
   * set and `ensureCursorVisible` moves the cursor off a frame a filter just
   * hid — but when the filter leaves *nothing* visible there is no frame to
   * move to, so the cursor stays parked on a hidden one. A verdict key then
   * records against a `requestKey` the grader never saw, which is the same
   * data-integrity defect the walk fix closed, arriving through the one door it
   * left open.
   */
  it('refuses a verdict key outright while the filter leaves nothing on screen', async () => {
    const page = await withPage();
    const store = page.grading['store'] as Record<string, unknown>;
    const verdictOf = store['verdictOf'] as (k: string) => string | null;
    (page.review['setFilter'] as (name: string, value: string) => number)('verdict', 'reject');
    expect(page.visible()).toHaveLength(0);

    page.press('1');
    page.press('n');

    expect(verdictOf(key(1))).toBeNull();
    expect((store['noteOf'] as (k: string) => string | null)(key(1))).toBeNull();
    expect(page.doc.getElementById(DOM.id.status)?.textContent).toMatch(/hidden by the current filter/u);
  });

  it('refuses a verdict key on a frame a caller of the focusKey seam parked the cursor on', async () => {
    const page = await withPage();
    const store = page.grading['store'] as Record<string, unknown>;
    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'gpt-image-2');

    (page.grading['focusKey'] as (k: string) => void)(key(3));
    page.press('2');

    expect((store['verdictOf'] as (k: string) => string | null)(key(3))).toBeNull();
  });

  it('zooms the frame the walk landed on, and refuses one the filter hid', async () => {
    const page = await withPage();
    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'gpt-image-2');

    page.press('ArrowRight');
    page.press('ArrowRight');
    page.press('z');
    expect((page.review['zoomedKey'] as () => string | null)()).toBe(key(5));
    page.press('z');

    // Parked on a hidden frame by a caller of the `focusKey` seam: `z` must not
    // enlarge a frame the filter removed from the page.
    (page.grading['focusKey'] as (k: string) => void)(key(3));
    page.press('z');

    expect((page.review['zoomedKey'] as () => string | null)()).toBeNull();
    expect(page.doc.getElementById(DOM.id.zoom)?.hidden).toBe(true);
    expect(page.doc.getElementById(DOM.id.status)?.textContent).toMatch(/hidden by the current filter/u);
  });

  it('counts only the frames the grid actually holds, so “showing X of Y” names no unreachable frame', async () => {
    const manifest = sightedManifest();
    (manifest['items'] as Record<string, unknown>[]).push({
      requestKey: key(9),
      file: `../objects/${key(9)}.png`,
      replicate: 0,
      hasObject: true,
    });
    const page = await withPage({ manifest });

    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'gpt-image-2');

    expect(page.doc.getElementById(DOM.id.status)?.textContent).toMatch(/showing 4 of 8 frames/u);
  });
});

// ---------------------------------------------------------------------------
// Blind mode — omits, does not hide
// ---------------------------------------------------------------------------

describe('the filters in blind mode', () => {
  it('offers the tokens the manifest actually carries, and labels no field it omitted', async () => {
    const page = await withPage({ manifest: blindManifest() });
    const arms = page.doc.getElementById(DOM.id.filterArm) as HTMLSelectElement;
    const subjects = page.doc.getElementById(DOM.id.filterSubject) as HTMLSelectElement;

    expect([...arms.options].map((option) => option.value)).toEqual(['', 'B', 'A']);
    expect([...subjects.options].map((option) => option.value)).toEqual(['', 'B', 'A']);

    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'A');
    expect(page.visible()).toHaveLength(4);
  });

  it('leaks no identity anywhere in the rendered page — controls, captions and the object paths included', async () => {
    const page = await withPage({ manifest: blindManifest() });
    (page.review['setFilter'] as (name: string, value: string) => number)('arm', 'A');
    page.press('z');

    const source = page.doc.documentElement.outerHTML;
    for (const leak of ['gpt-image-2', 'flux-flash', 'S1', 'S2', 'armId', 'subjectId', 'openai/']) {
      expect(source).not.toContain(leak);
    }
  });

  it('shows an object path that is hash-named — checked, not assumed', async () => {
    const page = await withPage({ manifest: blindManifest() });

    for (const figure of page.figures.values()) {
      const shown = figure.querySelector(`[${DOM.attr.objectPath}]`)?.textContent ?? '';
      expect(shown).toMatch(/^\.\.\/objects\/[A-Za-z0-9]+\.png$/u);
      expect(shown).toBe(figure.querySelector('img')?.getAttribute('src'));
    }
  });

  it('omits a filter for an axis the manifest does not carry at all', async () => {
    const manifest = blindManifest();
    for (const item of manifest['items'] as Record<string, unknown>[]) delete item['subjectToken'];
    delete manifest['subjects'];
    const page = await withPage({ manifest });

    expect(page.doc.getElementById(DOM.id.filterSubject)).toBeNull();
    expect(page.doc.getElementById(DOM.id.filterArm)).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The craft floor — the surface as it now stands
// ---------------------------------------------------------------------------

describe('sheet.html — the additive styling this unit needs, and no fourth asset', () => {
  it('styles the overlay, the zoom layer, the paths and the filter controls inline', () => {
    const html = sheetHtml();

    for (const selector of ['.overlay__text', '.zoom', '.frame__path', '.review', '.frame__hide']) {
      expect(html).toContain(selector);
    }
    expect([...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gu)].map((match) => match[1])).toEqual(['./viewer.js']);
    expect(html).not.toMatch(/<link\b[^>]*\brel="stylesheet"/u);
    // No network host is reached for an asset — the page must render with the
    // machine offline. (The prose comments name `http://localhost`, which is
    // where the page is *served* from, so the check is on asset references.)
    expect(html).not.toMatch(/\b(?:src|href)="https?:/u);
    expect(html).not.toMatch(/url\(\s*["']?https?:/u);
    expect(html).not.toMatch(/@import\b/u);
  });

  /**
   * **WCAG 1.4.11's 3:1 non-text floor, asserted as a token boundary.**
   *
   * `--ink-frame` measures 1.45:1 against `--ink-ground` (OKLCH → linear sRGB →
   * WCAG relative luminance), which is fine for a decorative hairline and fails
   * for the visual boundary of a control. The split is the fix; this test is
   * what stops a future editor collapsing the two tokens back together, which
   * is a one-character regression with no visible symptom.
   */
  it('gives control borders --ink-edge and leaves decorative rules on --ink-frame', () => {
    const html = sheetHtml();
    const block = (selector: string): string =>
      new RegExp(`\\${selector}\\s*\\{[^}]*\\}`, 'u').exec(html)?.[0] ?? '';

    expect(html).toMatch(/--ink-edge:\s*oklch\(0\.52\s+0\.016\s+264\)/u);
    // Controls.
    for (const selector of ['.control', '.select']) {
      expect(block(selector)).toMatch(/border:\s*1px solid var\(--ink-edge\)/u);
    }
    // Decorative rules stay quiet.
    expect(block('.masthead')).toMatch(/border-bottom:\s*1px solid var\(--ink-frame\)/u);
    expect(block('.frame__box')).toMatch(/border:\s*1px solid var\(--ink-frame\)/u);
  });

  it('sets the masthead in the mono, so two families carry two roles', () => {
    const html = sheetHtml();
    const masthead = /\.masthead h1\s*\{[^}]*\}/u.exec(html)?.[0] ?? '';

    expect(masthead).toMatch(/font-family:\s*var\(--font-mono\)/u);
    // And the scale is untouched: display-to-body stays above foundation §3's 3x.
    expect(masthead).toMatch(/font-size:\s*var\(--step-6\)/u);
  });

  it('declares no token it never uses', () => {
    const html = sheetHtml();
    const declared = [...html.matchAll(/^\s*(--[a-z0-9-]+):/gmu)].map((match) => match[1]);

    expect(declared.length).toBeGreaterThan(10);
    for (const token of declared) {
      // `--grid-columns` and `--overlay-scale` are set from viewer.js, so the
      // stylesheet only ever reads them.
      expect(html).toContain(`var(${String(token)}`);
    }
  });

  /**
   * **A reject is not dimmed.** Judging pixels is this surface's entire job, and
   * a grader re-examining a reject has to see what the model produced. The
   * border hue and the caption word carry the state on two channels already —
   * one of which is not colour, per foundation §4.
   */
  it('never alters the image of a rejected frame', () => {
    const html = sheetHtml();

    expect(html).not.toMatch(/\[data-verdict="reject"\][^{]*img\s*\{[^}]*opacity/u);
    expect(html).not.toMatch(/\[data-verdict="reject"\][^{]*img\s*\{[^}]*filter/u);
    // The state is still carried, and still on two channels.
    expect(html).toMatch(/\.frame\[data-verdict="reject"\] \.frame__box\s*\{[^}]*border-color/u);
  });

  it('keeps the per-frame hide control quiet until the frame is reached, and keyboard-reachable', async () => {
    const html = sheetHtml();
    const page = await withPage();

    // Quiet by default, revealed by hover AND by focus — `:focus-within` is what
    // keeps a keyboard grader able to reach it at all.
    expect(html).toMatch(/\.frame__hide\s*\{\s*opacity:\s*0;\s*\}/u);
    expect(html).toMatch(/\.frame:hover \.frame__hide/u);
    expect(html).toMatch(/\.frame:focus-within \.frame__hide/u);
    // Never removed from the tree or the tab order: `display`/`visibility` would
    // take it off the keyboard entirely.
    expect(html).not.toMatch(/\.frame__hide\s*\{[^}]*(?:display:\s*none|visibility:\s*hidden)/u);

    // And it still works — paint is all that changed.
    const hide = page.figures.get(key(2))?.querySelector(`[${DOM.attr.hideItem}]`);
    click(page, hide as Element);
    expect(page.figures.get(key(2))?.hidden).toBe(true);
  });

  it('names each toggle by what pressing it does', async () => {
    const page = await withPage();

    expect(page.doc.getElementById(DOM.id.overlayToggle)?.textContent).toBe('Show overlay');
    expect(page.doc.getElementById(DOM.id.pathsToggle)?.textContent).toBe('Show paths');
    expect(page.doc.getElementById(DOM.id.overlayToggle)?.getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps every control on the 44px touch floor and adds no motion', () => {
    const html = sheetHtml();
    const block = /\.select\s*\{[^}]*\}/u.exec(html)?.[0] ?? '';
    const hide = /\.frame__hide\s*\{[^}]*\}/u.exec(html)?.[0] ?? '';

    expect(block).toMatch(/min-height:\s*44px/u);
    expect(hide).toMatch(/min-height:\s*44px/u);
    expect(html).not.toMatch(/transition:\s*all/u);
    expect(html).not.toMatch(/animation:/u);
  });
});

/** Lets the document's queued `MutationObserver` callbacks run. */
async function settle(page: Page): Promise<void> {
  await new Promise<void>((resolve) => {
    page.win.setTimeout(resolve, 0);
  });
}

/** Opens a page and settles both asynchronous installs. */
async function withPage(options: Parameters<typeof openPage>[0] = {}): Promise<Page> {
  const page = openPage(options);
  await ready(page);
  return page;
}
