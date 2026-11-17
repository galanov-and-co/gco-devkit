// @ts-check
/**
 * `@ts-check` is this file's static gate, and it is deliberately a pragma
 * rather than a `tsconfig` flag. `tsconfig.json` must NOT gain `allowJs`: it
 * emits into `dist/`, so a compiled copy of this file would collide with the
 * `postbuild` asset copy that puts the real one there.
 *
 * The checking half therefore lives in `tsconfig.test.json`, which **this change
 * added it to**: `allowJs`, `checkJs: false` and `lib: ["es2022","dom",
 * "dom.iterable"]` are all there for this file, not pre-existing settings this
 * pragma leans on. `allowJs` is what puts this file in front of the checker at
 * all and `checkJs: false` is what keeps the pragma opt-in; the DOM libs are
 * what let it resolve. **Removing `allowJs` from that config does not merely
 * relax a suite setting — it silently drops the largest file in the phase out of
 * every gate**, with `// @ts-check` still sitting at the top saying otherwise.
 * `pnpm lint:tsc` is what runs it.
 *
 * It is worth the line: this is the largest file in the phase, it holds all
 * five of contract §7's data-loss guards, and `gradeShapeProblem` below must
 * not drift from `grades.ts`'s `shapeProblem` — the drift that deletes.
 */
/**
 * The contact sheet's viewer — plan steps 4.2, 4.6 and 4.14.
 *
 * **One emitted file, three units.** Contract §4 fixes the emitted asset list
 * at `sheet.html`, `manifest.json` and `viewer.js`, so this file is never split
 * into several modules: unit 2b (keyboard grading and grades persistence,
 * contract §7) and unit 2c (the dummy-text overlay, click-to-zoom and the
 * filters) land *inside* it. Everything they need is a named export or a
 * documented DOM attribute, listed under "Seams" below.
 *
 * **One viewer, two pages.** `sheet.html` and `sheet.blind.html` differ by a
 * single line — the `#manifest-src` JSON script naming the manifest to fetch
 * (contract §4). This module reads that line rather than being emitted twice.
 *
 * **Blind mode omits; it does not hide** (contract §7). The blind manifest is
 * an allowlist of six keys, and this module renders *only what is present*: a
 * field the emitter omitted is never synthesised, defaulted or labelled. That
 * is why every optional field is read through {@link present} rather than with
 * `??` — a default is exactly the identity affordance blind mode exists to
 * remove, and `item.outcome ?? 'ok'` would label every blind cell with the
 * enum contract §7 refuses to send.
 *
 * ## Layout (step 4.6)
 *
 * A **column is one arm** and a **row is one subject**; the cell where they
 * meet holds **every replicate of that subject × arm, side by side in one
 * row**. That grouping is the point of the surface: *"is the worst of these
 * acceptable?"* is a different question from *"is the best good?"*, and it is
 * the one that predicts production.
 *
 * ## The render budget (step 4.14)
 *
 * A full sweep is ~48 full-resolution objects, ~250 MB if the page loads them
 * eagerly. No thumbnail exists to load instead — the tool writes one object per
 * request and contract §10 forbids re-encoding — so the budget is spent three
 * ways: every image is `loading="lazy"` and `decoding="async"` inside a
 * **fixed box** it reserves before it decodes, and only a bounded batch of
 * cells is materialised at a time ({@link cellsPerBatch}). The batch is sized
 * in *whole cells*, never in images, or a cell's replicates would be split
 * across two screens and the comparison the grouping exists for would be gone.
 *
 * ## Seams for the follow-on units
 *
 * - {@link registerExtension} — unit 2b registers grading, unit 2c registers
 *   the overlay, zoom and filters. Each receives the rendered {@link SheetView}
 *   after {@link boot} renders, in registration order, and a throw is reported
 *   in the status region rather than blanking the page.
 * - {@link SheetView.figures} / {@link SheetView.order} — the rendered figures
 *   by `requestKey`, and the visual order `←`/`→` navigates.
 * - {@link SheetView.ensureRendered} — reveals batches until a given key is
 *   materialised, so navigation can reach a cell the budget has not drawn yet.
 * - {@link SheetView.setVisibility} — the predicate seam unit 2c's filters
 *   drive; it also re-applies to cells revealed later.
 * - {@link SheetView.isVisible} / {@link SheetView.nextVisible} — the read side
 *   of that same predicate, which is what lets unit 2b's `←`/`→` and `z` act on
 *   the **visible** set without reaching across into unit 2c's filters.
 * - `DOM.attr.overlaySlot` — an empty, pointer-transparent element pinned to
 *   the **lower third** of every frame, which is where step 4.9's dummy
 *   paragraph composites.
 * - `DOM.id.toolbar` — the empty control region for unit 2b's unsaved-grade
 *   indicator and unit 2c's filter controls.
 * - {@link setStatus} — the one place the page speaks to the grader.
 *
 * ## Grading (unit 2b — plan steps 4.7 and 4.8, contract §7)
 *
 * Everything below {@link GRADE_RECORD_VERSION} is the grading half, landed
 * *inside* this file for the emitted-asset reason above. It is additive: it
 * registers one extension, mounts into `DOM.id.toolbar`, decorates figures with
 * `data-verdict`, and adds nothing to the render path. Unit 2c's seams are
 * listed on {@link installGrading}.
 */

/**
 * The id contract §4 fixes on the JSON script naming this page's manifest.
 * The **only** difference between `sheet.html` and `sheet.blind.html`.
 */
export const MANIFEST_SRC_ID = 'manifest-src';

/**
 * The page's DOM contract, frozen so a follow-on unit extends it rather than
 * redefining it. `id` values are element ids (`getElementById`); `attr` values
 * are attribute names, used as `[data-cell]`-style selectors.
 */
export const DOM = Object.freeze({
  id: Object.freeze({
    manifestSrc: MANIFEST_SRC_ID,
    /** The mount point `renderSheet` owns and clears. */
    root: 'sheet',
    /** Empty control region for units 2b and 2c. */
    toolbar: 'sheet-toolbar',
    /** The polite live region every *transient* message goes to. */
    status: 'sheet-status',
    /**
     * The **sticky** region, for a message that must outlive the next one.
     * {@link setStatus} overwrites its single line on every filter change and
     * every verdict keystroke, so a warning the grader gets exactly once — the
     * store file is torn, or could not be read at all — cannot live there.
     */
    notices: 'sheet-notices',
    /** The run line in the masthead. */
    run: 'sheet-run',
    /** The render-budget reveal control (step 4.14). */
    reveal: 'sheet-reveal',

    // --- unit 2b (grading) additions. Extending this object rather than
    // declaring a second one keeps the page's DOM contract in one place.
    /** The grading control group mounted into the toolbar. */
    grading: 'sheet-grading',
    /** `N grades not yet saved to disk` (contract §7). */
    unsaved: 'sheet-unsaved',
    /** The keymap panel `?` toggles. */
    help: 'sheet-help',
    /** The `?` button — the same affordance for a grader who reaches for a mouse. */
    helpToggle: 'sheet-help-toggle',
    /** Export route 1: File System Access. */
    save: 'sheet-save',
    /** Export route 2: a Blob to `~/Downloads`. */
    download: 'sheet-download',
    /** Export route 3: JSONL to the clipboard. */
    copy: 'sheet-copy',

    // --- unit 2c (overlay, zoom, filters) additions. Extending this object
    // rather than declaring a second one keeps the page's DOM contract in one
    // place, exactly as unit 2b did above.
    /** The filter and toggle control group, mounted alongside the grading one. */
    review: 'sheet-review',
    /** The arm filter. Absent when the manifest carries no arm labels at all. */
    filterArm: 'sheet-filter-arm',
    /** The subject filter. Absent when the manifest carries no subject labels. */
    filterSubject: 'sheet-filter-subject',
    /** The verdict filter, fed by unit 2b's store. */
    filterVerdict: 'sheet-filter-verdict',
    /** Toggles step 4.9's paragraph. */
    overlayToggle: 'sheet-overlay',
    /** Toggles the per-frame object path. */
    pathsToggle: 'sheet-paths',
    /** Restores every per-item hide. Hidden while nothing is hidden. */
    restore: 'sheet-restore',
    /** Step 4.10's zoom layer. */
    zoom: 'sheet-zoom',
    /** The zoomed object, at native resolution. */
    zoomImage: 'sheet-zoom-image',
    /** The zoom layer's close control. */
    zoomClose: 'sheet-zoom-close',
  }),
  attr: Object.freeze({
    grid: 'data-grid',
    armHead: 'data-arm-head',
    row: 'data-row',
    cell: 'data-cell',
    replicates: 'data-replicates',
    item: 'data-item',
    caption: 'data-caption',
    overlaySlot: 'data-overlay-slot',
    missing: 'data-missing',
    outcome: 'data-outcome',
    /** One sticky line inside {@link DOM.id.notices}. */
    notice: 'data-notice',

    // --- unit 2b (grading) additions.
    /** The recorded verdict, on the figure: `keep` | `maybe` | `reject`. */
    verdict: 'data-verdict',
    /** The verdict's visible badge inside the caption. */
    verdictBadge: 'data-verdict-badge',
    /** Present on the one figure the keymap acts against. */
    cursor: 'data-cursor',
    /** Present on a figure carrying contract §7's optional `note`. */
    note: 'data-note',
    /** The grading control group. */
    grading: 'data-grading',

    // --- unit 2c (overlay, zoom, filters) additions.
    /** The filter/toggle control group. */
    review: 'data-review',
    /** Step 4.9's composited paragraph, inside `overlaySlot`. */
    overlayText: 'data-overlay-text',
    /** The frame's object path — how a rejected image is found on disk. */
    objectPath: 'data-object-path',
    /** The per-item hide control inside a caption. */
    hideItem: 'data-hide-item',
    /** The zoom layer's frame, which carries the overlay at reader size. */
    zoomFrame: 'data-zoom-frame',
  }),
});

/**
 * The fixed pixel box every image reserves, matching `--cell-box` in
 * `sheet.html`. Set as `width`/`height` **attributes** rather than only in CSS:
 * a lazily-loaded image with no intrinsic size reserves nothing, and the page
 * reflows on every decode as the grader scrolls — which is the jank step 4.14
 * exists to prevent. `object-fit: contain` keeps the aspect ratio honest inside
 * the square box.
 */
export const CELL_BOX_PX = 240;

/**
 * Images materialised per batch (step 4.14). Half a full sweep's ~48 objects:
 * enough that a two-arm study draws in one batch, bounded enough that a wide
 * study does not transfer a quarter of a gigabyte before the first paint.
 */
export const DEFAULT_IMAGE_BUDGET = 24;

/** Outcomes that render identically, so the viewer draws no badge for them. */
const SUCCESS_OUTCOMES = Object.freeze(['ok', 'cached']);

/** @type {((view: SheetView) => void)[]} */
const registered = [];

/**
 * Registers an extension to run after {@link boot} renders. Units 2b and 2c
 * each call this once at module scope; order is registration order.
 *
 * @param {(view: SheetView) => void} extension
 */
export function registerExtension(extension) {
  registered.push(extension);
}

/** Drops every registered extension. Exists for the tests. */
export function clearExtensions() {
  registered.length = 0;
}

/**
 * Is a field actually present on this item? Blind mode's whole guarantee rests
 * on asking this rather than reaching for a default.
 *
 * @param {Record<string, unknown>} item
 * @param {string} field
 * @returns {boolean}
 */
function present(item, field) {
  return Object.hasOwn(item, field) && item[field] !== null && item[field] !== undefined;
}

/**
 * The column label for an item — `armId` when the manifest is sighted,
 * `armToken` when it is blind. `null` when neither is present, which is a
 * manifest this viewer cannot lay out rather than a label to invent.
 *
 * @param {Record<string, unknown>} item
 * @returns {string | null}
 */
export function itemArm(item) {
  if (typeof item['armId'] === 'string') return item['armId'];
  if (typeof item['armToken'] === 'string') return item['armToken'];
  return null;
}

/**
 * The row label for an item — `subjectId` sighted, `subjectToken` blind.
 *
 * @param {Record<string, unknown>} item
 * @returns {string | null}
 */
export function itemSubject(item) {
  if (typeof item['subjectId'] === 'string') return item['subjectId'];
  if (typeof item['subjectToken'] === 'string') return item['subjectToken'];
  return null;
}

/**
 * Blind mode is **declared** by the emitter, never inferred from a missing
 * field: inference would make a sighted manifest that happens to omit a field
 * silently blind, and a blind one that gained a field silently sighted.
 *
 * @param {Record<string, unknown>} manifest
 * @returns {boolean}
 */
export function isBlind(manifest) {
  return manifest['blind'] === true;
}

/**
 * Reads the manifest URL from the `#manifest-src` line (contract §4).
 *
 * @param {Document} doc
 * @returns {string}
 */
export function readManifestSrc(doc) {
  const element = doc.getElementById(MANIFEST_SRC_ID);
  if (element === null) {
    throw new Error(`no #${MANIFEST_SRC_ID} element: this page is not a media-lab contact sheet`);
  }

  let value;
  try {
    value = JSON.parse(element.textContent ?? '');
  } catch (error) {
    throw new Error(`#${MANIFEST_SRC_ID} is not valid JSON: ${describe(error)}`, { cause: error });
  }

  if (typeof value !== 'string' || value === '') {
    throw new Error(`#${MANIFEST_SRC_ID} must name a manifest file as a JSON string`);
  }

  return value;
}

/**
 * How many whole cells fit in one image budget.
 *
 * Rounded **down** to whole cells and floored at one: a cell whose replicates
 * are split across two batches loses the side-by-side comparison step 4.6
 * exists for, and a study with more replicates than the budget must still draw
 * something.
 *
 * @param {number} imageBudget
 * @param {number} replicateCount
 * @returns {number}
 */
export function cellsPerBatch(imageBudget, replicateCount) {
  const perCell = Math.max(1, Math.trunc(replicateCount));
  return Math.max(1, Math.trunc(imageBudget / perCell));
}

/**
 * @typedef {object} LayoutCell
 * @property {string} arm            the column label
 * @property {string} subject        the row label
 * @property {number} armIndex       the column's position in `arms`
 * @property {number} subjectIndex   the row's position in `subjects`
 * @property {Record<string, unknown>[]} items  this cell's replicates, ascending
 */

/**
 * @typedef {object} Layout
 * @property {string[]} arms
 * @property {string[]} subjects
 * @property {number[]} replicates
 * @property {LayoutCell[]} cells  row-major: every cell of a subject, then the next
 * @property {boolean} blind
 * @property {number} unplaced  items carrying no arm or subject label at all
 */

/**
 * Groups a manifest into the row-and-column layout step 4.6 fixes.
 *
 * **Axis order comes from the manifest and is never re-sorted here.** The
 * emitter owns it: a sighted emission keeps the config's arm order, and a blind
 * one is deliberately permuted (contract §7) — a viewer that sorted would undo
 * the blinding.
 *
 * A cell with no items is kept rather than dropped, so one arm failing every
 * cell leaves a visible gap in the grid instead of silently collapsing a column
 * and making the study look narrower than it is.
 *
 * **Cells are keyed two-dimensionally, never by a concatenated string.** Contract
 * §2 bounds an `arm.id` and a `subject.id` only by a 64-byte cap, so both are
 * arbitrary text: `subject + arm` puts `('s1', 'a')` and `('s', '1a')` in one
 * bucket, which renders an object under an arm that did not produce it — on the
 * one surface whose entire purpose is arm-vs-arm comparison — while duplicating
 * a key in `order` and orphaning a figure the filters can never hide again.
 *
 * @param {Record<string, unknown>} manifest
 * @returns {Layout}
 */
export function buildLayout(manifest) {
  const items = Array.isArray(manifest['items']) ? /** @type {Record<string, unknown>[]} */ (manifest['items']) : [];
  const arms = stringAxis(manifest['arms'], items.map(itemArm));
  const subjects = stringAxis(manifest['subjects'], items.map(itemSubject));
  const replicates = Array.isArray(manifest['replicates'])
    ? [.../** @type {number[]} */ (manifest['replicates'])]
    : [...new Set(items.map((item) => Number(item['replicate'])))].sort((a, b) => a - b);

  /** @type {Map<string, Map<string, Record<string, unknown>[]>>} subject → arm → items */
  const grouped = new Map();
  let unplaced = 0;
  for (const item of items) {
    const arm = itemArm(item);
    const subject = itemSubject(item);
    if (arm === null || subject === null) {
      unplaced += 1;
      continue;
    }

    let byArm = grouped.get(subject);
    if (byArm === undefined) {
      byArm = new Map();
      grouped.set(subject, byArm);
    }
    const bucket = byArm.get(arm);
    if (bucket === undefined) byArm.set(arm, [item]);
    else bucket.push(item);
  }

  /** @type {LayoutCell[]} */
  const cells = [];
  subjects.forEach((subject, subjectIndex) => {
    arms.forEach((arm, armIndex) => {
      const bucket = grouped.get(subject)?.get(arm) ?? [];
      cells.push({
        arm,
        subject,
        armIndex,
        subjectIndex,
        items: [...bucket].sort((a, b) => Number(a['replicate']) - Number(b['replicate'])),
      });
    });
  });

  return { arms, subjects, replicates, cells, blind: isBlind(manifest), unplaced };
}

/**
 * @typedef {object} SheetView
 * @property {HTMLElement} root
 * @property {Record<string, unknown>} manifest
 * @property {Layout} layout
 * @property {boolean} blind
 * @property {Map<string, HTMLElement>} figures  every materialised figure, by `requestKey`
 * @property {string[]} order                    every item's key in visual order
 * @property {number} totalCells
 * @property {number} renderedCells
 * @property {boolean} isComplete
 * @property {*} [fetchImpl]  the reader {@link boot} used; extensions reuse it
 * @property {*} [grades]     unit 2b's controller, set by {@link installGrading}
 * @property {*} [review]     unit 2c's controller, set by {@link installReview}
 * @property {() => number} revealMore           materialises the next batch; returns how many cells
 * @property {() => number} revealAll
 * @property {(requestKey: string) => HTMLElement | null} ensureRendered
 * @property {(predicate: (item: Record<string, unknown>) => boolean) => number} setVisibility
 * @property {(requestKey: string) => boolean} isVisible
 * @property {(from: number, direction: number) => number} nextVisible
 */

/**
 * @typedef {object} RenderSheetOptions
 * @property {HTMLElement} root
 * @property {Record<string, unknown>} manifest
 * @property {number} [imageBudget]  images per batch; defaults to {@link DEFAULT_IMAGE_BUDGET}
 */

/**
 * Renders the sheet into `root`, replacing whatever was there.
 *
 * The grid's shells — column heads, subject rows and empty cells — are built in
 * full up front, because they are cheap and they are what gives the page its
 * final width immediately. Only the **frames**, which carry the images, are
 * materialised per batch.
 *
 * @param {RenderSheetOptions} options
 * @returns {SheetView}
 */
export function renderSheet(options) {
  const { root, manifest } = options;
  const doc = root.ownerDocument;
  const layout = buildLayout(manifest);
  const budget = options.imageBudget ?? DEFAULT_IMAGE_BUDGET;
  const batchSize = cellsPerBatch(budget, layout.replicates.length);

  root.replaceChildren();
  root.dataset['blind'] = String(layout.blind);

  const runLine = doc.getElementById(DOM.id.run);
  if (runLine !== null && typeof manifest['runId'] === 'string') runLine.textContent = manifest['runId'];

  const grid = doc.createElement('div');
  grid.className = 'grid';
  grid.setAttribute(DOM.attr.grid, '');
  grid.style.setProperty('--grid-columns', `repeat(${String(Math.max(1, layout.arms.length))}, minmax(0, max-content))`);
  root.append(grid);

  const heads = doc.createElement('div');
  heads.className = 'grid__heads';
  for (const arm of layout.arms) {
    const head = doc.createElement('div');
    head.className = 'arm-head';
    head.setAttribute(DOM.attr.armHead, '');
    head.dataset['arm'] = arm;
    head.textContent = arm;
    heads.append(head);
  }
  grid.append(heads);

  // Grouped once, rather than a `layout.cells.filter(...)` inside the loop over
  // subjects — which is O(subjects × cells) for a result the row-major build
  // already knows.
  /** @type {Map<number, LayoutCell[]>} */
  const cellsBySubject = new Map();
  for (const cell of layout.cells) {
    const list = cellsBySubject.get(cell.subjectIndex);
    if (list === undefined) cellsBySubject.set(cell.subjectIndex, [cell]);
    else list.push(cell);
  }

  /** @type {Map<string, Map<string, HTMLElement>>} subject → arm → the replicate strip */
  const cellNodes = new Map();
  layout.subjects.forEach((subject, subjectIndex) => {
    const row = doc.createElement('section');
    row.className = 'row';
    row.setAttribute(DOM.attr.row, '');
    row.dataset['subject'] = subject;

    const label = doc.createElement('h2');
    label.className = 'row__label';
    label.textContent = subject;
    row.append(label);

    for (const cell of cellsBySubject.get(subjectIndex) ?? []) {
      const node = doc.createElement('div');
      node.className = 'cell';
      node.setAttribute(DOM.attr.cell, '');
      node.dataset['arm'] = cell.arm;
      node.dataset['subject'] = cell.subject;
      node.dataset['armIndex'] = String(cell.armIndex);
      node.dataset['subjectIndex'] = String(cell.subjectIndex);

      const strip = doc.createElement('div');
      strip.className = 'replicates';
      strip.setAttribute(DOM.attr.replicates, '');
      node.append(strip);

      row.append(node);
      let byArm = cellNodes.get(cell.subject);
      if (byArm === undefined) {
        byArm = new Map();
        cellNodes.set(cell.subject, byArm);
      }
      byArm.set(cell.arm, strip);
    }

    grid.append(row);
  });

  // **The empty state — a message, never a frame.** A run whose manifest holds
  // no records renders a grid with no columns and no rows, and without this the
  // page is a masthead over nothing: indistinguishable from a page that failed
  // to load, which is the reading that sends an operator to debug the wrong
  // thing. It names the command that fills it (foundation §11 — an empty state
  // invites action).
  //
  // It changes nothing about the keymap. `view.order` is empty here, so the
  // cursor is `-1`, `cursorKey()` is `null`, and every grading branch already
  // returns before it reaches the store. The `unplaced` guard keeps this from
  // firing alongside the notice below, which is about a *different* emptiness —
  // records that exist but cannot be placed on either axis.
  if (layout.cells.length === 0 && layout.unplaced === 0) {
    addNotice(
      doc,
      'This run has no cells to show — its manifest holds no records. Generate some with `media-lab run` ' +
        'from the study directory, then re-emit this page with `media-lab sheet <runId>`.',
    );
  }

  if (layout.unplaced > 0) {
    addNotice(
      doc,
      `${String(layout.unplaced)} item(s) in this manifest carry no arm or subject label, so they are not in the grid below — ` +
        'the frame counter still counts them, and they cannot be graded here.',
      'error',
    );
  }

  const reveal = doc.createElement('button');
  reveal.type = 'button';
  reveal.id = DOM.id.reveal;
  reveal.className = 'reveal';
  root.append(reveal);

  /** @type {Map<string, HTMLElement>} */
  const figures = new Map();
  /** @type {string[]} */
  const order = [];
  /**
   * Every **placed** item by `requestKey` — built from `layout.cells`, so it
   * excludes the items `buildLayout` counted as `unplaced`. It is what lets the
   * visibility predicate be asked about a frame the render budget has not drawn
   * yet, which is the difference between a cursor that skips hidden frames and
   * one that skips only the hidden frames that happen to be on screen.
   * @type {Map<string, Record<string, unknown>>}
   */
  const itemsByKey = new Map();
  for (const cell of layout.cells) {
    for (const item of cell.items) {
      const requestKey = String(item['requestKey']);
      order.push(requestKey);
      itemsByKey.set(requestKey, item);
    }
  }
  /** @type {(item: Record<string, unknown>) => boolean} */
  let visibility = () => true;
  let rendered = 0;

  const view = /** @type {SheetView} */ ({
    root,
    manifest,
    layout,
    blind: layout.blind,
    figures,
    order,
    totalCells: layout.cells.length,
    get renderedCells() {
      return rendered;
    },
    get isComplete() {
      return rendered >= layout.cells.length;
    },
    revealMore,
    revealAll,
    ensureRendered,
    setVisibility,
    isVisible,
    nextVisible,
  });

  /** Materialises the next batch of cells. Returns how many it drew. */
  function revealMore() {
    const from = rendered;
    const to = Math.min(layout.cells.length, from + batchSize);
    for (let index = from; index < to; index += 1) {
      const cell = layout.cells[index];
      if (cell === undefined) continue;
      const strip = cellNodes.get(cell.subject)?.get(cell.arm);
      if (strip === undefined) continue;

      for (const item of cell.items) {
        const figure = renderFigure(doc, item, layout.blind);
        figure.hidden = !visibility(item);
        strip.append(figure);
        figures.set(String(item['requestKey']), figure);
      }
    }
    rendered = to;
    syncReveal();
    return to - from;
  }

  /**
   * Reveals batches until one of them puts a **matching** frame on screen.
   *
   * Under a verdict filter a whole batch can match nothing, and a control that
   * draws a screen of hidden frames is a control that did nothing. Bounded by
   * completion, and by {@link syncReveal} hiding the control when no unrendered
   * frame matches at all — so this never spins.
   */
  function revealToNextMatch() {
    let drawn = 0;
    while (!view.isComplete) {
      const from = rendered;
      drawn += revealMore();
      if (countMatching(from, rendered) > 0) break;
    }
    return drawn;
  }

  /**
   * Matching frames in `layout.cells[from … to)` under the current predicate.
   *
   * @param {number} from
   * @param {number} to
   * @returns {number}
   */
  function countMatching(from, to) {
    let matching = 0;
    for (let index = Math.max(0, from); index < Math.min(layout.cells.length, to); index += 1) {
      for (const item of layout.cells[index]?.items ?? []) {
        if (visibility(item)) matching += 1;
      }
    }
    return matching;
  }

  function revealAll() {
    let drawn = 0;
    while (!view.isComplete) drawn += revealMore();
    return drawn;
  }

  /**
   * @param {string} requestKey
   * @returns {HTMLElement | null}
   */
  function ensureRendered(requestKey) {
    while (!figures.has(requestKey) && !view.isComplete) revealMore();
    return figures.get(requestKey) ?? null;
  }

  /**
   * @param {(item: Record<string, unknown>) => boolean} predicate
   * @returns {number} how many materialised figures are now hidden
   */
  function setVisibility(predicate) {
    visibility = predicate;
    let hidden = 0;
    for (const cell of layout.cells) {
      for (const item of cell.items) {
        const figure = figures.get(String(item['requestKey']));
        if (figure === undefined) continue;

        const visible = predicate(item);
        figure.hidden = !visible;
        if (!visible) hidden += 1;
      }
    }
    // The control speaks in frames under the *current* predicate, so it has to
    // be re-read whenever the predicate changes — including when a filter is
    // cleared and the control must come back.
    syncReveal();
    return hidden;
  }

  /**
   * Is this frame on screen under the **current** predicate?
   *
   * Answered from the manifest item, never from `figure.hidden`: the render
   * budget draws a bounded batch, so a DOM answer would be `false` for every
   * frame that simply has not been drawn yet — and navigation would then refuse
   * to walk past the cap's edge instead of revealing through it.
   *
   * A key that is not in the grid at all (an `unplaced` item, contract §7 says
   * nothing about placing one) is not visible: it has no figure to move to.
   *
   * @param {string} requestKey
   * @returns {boolean}
   */
  function isVisible(requestKey) {
    const item = itemsByKey.get(requestKey);
    return item !== undefined && visibility(item);
  }

  /**
   * The index of the next **visible** frame from `from`, walking `direction`.
   * `-1` when there is none, which the caller reads as "clamp here".
   *
   * This is the seam the keymap's `←`/`→` need and {@link setVisibility} alone
   * could not give them: the predicate lives here, `view.order` is subject-major
   * with arms inner, and a cursor that walked `order` blindly left the filtered
   * column on its second press. Extending unit 2a's view rather than letting
   * unit 2b reach into unit 2c's `matches()` keeps the predicate in one place.
   *
   * @param {number} from       the index to start from; it is never returned
   * @param {number} direction  `+1` forwards, `-1` backwards
   * @returns {number}
   */
  function nextVisible(from, direction) {
    const stride = direction < 0 ? -1 : 1;
    for (let index = from + stride; index >= 0 && index < order.length; index += stride) {
      const requestKey = order[index];
      if (requestKey !== undefined && isVisible(requestKey)) return index;
    }
    return -1;
  }

  /**
   * The reveal control, **counted in matching frames rather than in cells**.
   *
   * Under a verdict filter `Show 12 more of 12 cells` can reveal twelve cells
   * and zero visible frames while the counter beside it reads `showing 5 of 48
   * frames` — two numbers about one page that cannot both be about the same
   * thing. So the label counts what a click will actually put on screen, and
   * the control hides itself when the answer is none.
   */
  function syncReveal() {
    const remainingMatching = countMatching(rendered, layout.cells.length);

    // What the next click reveals: batches until one of them matches, matching
    // `revealToNextMatch` exactly.
    let nextMatching = 0;
    for (let index = rendered; index < layout.cells.length && nextMatching === 0; index += batchSize) {
      nextMatching = countMatching(rendered, index + batchSize);
    }

    // Written only when it changes. The control lives inside `view.root`, which
    // both units watch with a `MutationObserver` — and one of those observers
    // re-applies the filters, which lands back here. An unconditional
    // `textContent` write is a childList mutation even when the text is
    // identical, so writing blind would close that circle into a loop.
    const hidden = view.isComplete || remainingMatching === 0;
    const label = `Show ${String(nextMatching)} more of ${String(remainingMatching)} ${remainingMatching === 1 ? 'frame' : 'frames'}`;
    if (reveal.hidden !== hidden) reveal.hidden = hidden;
    if (reveal.textContent !== label) reveal.textContent = label;
  }

  reveal.addEventListener('click', () => {
    revealToNextMatch();
  });

  revealMore();
  observeReveal(root, reveal, revealToNextMatch);

  return view;
}

/**
 * @typedef {object} BootOptions
 * @property {Document} [doc]
 * @property {(url: string, init?: RequestInit) => Promise<Response>} [fetchImpl]
 * @property {number} [imageBudget]
 */

/**
 * Reads the manifest this page names, renders it, and runs every registered
 * extension against the result.
 *
 * A failed read is reported in the status region **and** rethrown: a blank page
 * with a silent console error is the single worst outcome for a surface whose
 * whole job is to show what a run produced.
 *
 * @param {BootOptions} [options]
 * @returns {Promise<SheetView>}
 */
export async function boot(options = {}) {
  const doc = options.doc ?? document;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const root = doc.getElementById(DOM.id.root);
  if (root === null) throw new Error(`no #${DOM.id.root} element to render into`);

  const src = readManifestSrc(doc);
  setStatus(doc, '');

  let manifest;
  try {
    // `cache: 'no-store'`, for the same reason the grades read carries it:
    // `sheet` rewrites this file on every regeneration, and a **blind** manifest
    // carries a fresh per-invocation token permutation (contract §7). A cached
    // one is a coherent old sheet pointing at a stale token mapping — every
    // verdict lands on the right `requestKey` and every conclusion on the wrong
    // arm.
    const response = await fetchImpl(src, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
    manifest = await response.json();
  } catch (error) {
    const message = `could not read ${src}: ${describe(error)}`;
    setStatus(doc, message, 'error');
    throw new Error(message, { cause: error });
  }

  const view = renderSheet({ root, manifest, imageBudget: options.imageBudget });
  // Hand the reader down. An extension that needs to read a sibling file —
  // unit 2b reads `../grades.jsonl` — must use the same seam the page was
  // booted with, or a test driving `boot` with a fake would still hit the
  // network.
  view.fetchImpl = fetchImpl;

  for (const extension of registered) {
    try {
      extension(view);
    } catch (error) {
      setStatus(doc, `an extension failed: ${describe(error)}`, 'error');
    }
  }

  return view;
}

/**
 * Writes the page's one message. `tone` is `'error'` or omitted.
 *
 * @param {Document} doc
 * @param {string} message
 * @param {'error'} [tone]
 */
export function setStatus(doc, message, tone) {
  const status = doc.getElementById(DOM.id.status);
  if (status === null) return;

  status.textContent = message;
  if (tone === undefined) status.removeAttribute('data-tone');
  else status.dataset['tone'] = tone;
}

/**
 * Writes a message that must **outlive the next one**, and is never overwritten.
 *
 * {@link setStatus} owns a single line, and that line is rewritten on every
 * filter change, every `MutationObserver` re-apply and every verdict keystroke.
 * Three messages cannot live there: the lenient read's *"N line(s) could not be
 * read"* — the only notice a grader ever gets that `out/grades.jsonl` is torn —
 * a store file that could not be read at all, and an item the grid could not
 * place. Each is seen once, is not about the frame in front of the grader, and
 * is gone before it is read if it shares the status line.
 *
 * Repeats are dropped, so a merge before every write does not stack the same
 * warning three deep.
 *
 * Falls back to {@link setStatus} where the region is absent: plan step 4.5
 * re-emits `manifest.json` but leaves an existing `sheet.html` alone, so a
 * newer `viewer.js` really can run against an older page.
 *
 * @param {Document} doc
 * @param {string} message
 * @param {'error'} [tone]
 */
export function addNotice(doc, message, tone) {
  const region = doc.getElementById(DOM.id.notices);
  if (region === null) {
    setStatus(doc, message, tone);
    return;
  }

  for (const existing of region.children) {
    if (existing.textContent === message) return;
  }

  const line = doc.createElement('p');
  line.className = 'notice';
  line.setAttribute(DOM.attr.notice, '');
  if (tone !== undefined) line.dataset['tone'] = tone;
  line.textContent = message;
  region.append(line);
}

/**
 * One frame: the fixed image box, the lower-third overlay slot step 4.9 fills,
 * and the caption carrying the replicate's frame number.
 *
 * @param {Document} doc
 * @param {Record<string, unknown>} item
 * @param {boolean} blind
 * @returns {HTMLElement}
 */
function renderFigure(doc, item, blind) {
  const replicate = String(item['replicate']);
  const figure = doc.createElement('figure');
  figure.className = 'frame';
  figure.setAttribute(DOM.attr.item, '');
  figure.dataset['requestKey'] = String(item['requestKey']);
  figure.dataset['replicate'] = replicate;
  figure.dataset['hasObject'] = String(item['hasObject'] === true);

  const arm = itemArm(item);
  const subject = itemSubject(item);
  if (arm !== null) figure.dataset['arm'] = arm;
  if (subject !== null) figure.dataset['subject'] = subject;

  const box = doc.createElement('div');
  box.className = 'frame__box';

  if (item['hasObject'] === true && typeof item['file'] === 'string') {
    const image = doc.createElement('img');
    image.setAttribute('src', item['file']);
    image.setAttribute('alt', `Replicate ${replicate}`);
    image.setAttribute('loading', 'lazy');
    image.setAttribute('decoding', 'async');
    image.setAttribute('width', String(CELL_BOX_PX));
    image.setAttribute('height', String(CELL_BOX_PX));
    box.append(image);
  } else {
    const missing = doc.createElement('div');
    missing.className = 'frame__missing';
    missing.setAttribute(DOM.attr.missing, '');
    missing.textContent = 'no object';
    box.append(missing);
  }

  const overlay = doc.createElement('div');
  overlay.className = 'frame__overlay';
  overlay.setAttribute(DOM.attr.overlaySlot, '');
  box.append(overlay);

  const caption = doc.createElement('figcaption');
  caption.className = 'frame__caption';
  caption.setAttribute(DOM.attr.caption, '');

  const number = doc.createElement('span');
  number.className = 'frame__number';
  number.textContent = replicate;
  caption.append(number);

  // Only a *failed* outcome is drawn. Contract §6 makes `ok` and `cached` the
  // same result — a re-run is genuinely free — and plan step 4.5 requires the
  // viewer not to distinguish them; a badge reading "cached" would be a stable
  // per-column label naming the untouched arm after the ordinary loop edit,
  // which is exactly what contract §7 keeps out of the blind manifest. And in
  // blind mode the field is absent, so nothing is drawn at all.
  if (!blind && present(item, 'outcome') && !SUCCESS_OUTCOMES.includes(String(item['outcome']))) {
    const outcome = doc.createElement('span');
    outcome.className = 'frame__flag';
    outcome.setAttribute(DOM.attr.outcome, String(item['outcome']));
    outcome.textContent = String(item['outcome']);
    caption.append(outcome);
  }

  figure.append(box, caption);
  return figure;
}

/**
 * Reveals the next batch when the control scrolls into view, so a grader
 * working down a long study never has to reach for it. Purely additive: where
 * `IntersectionObserver` is unavailable — jsdom, an old browser — the control
 * is still a button.
 *
 * @param {HTMLElement} root
 * @param {HTMLElement} reveal
 * @param {() => number} revealMore
 */
function observeReveal(root, reveal, revealMore) {
  const view = root.ownerDocument.defaultView;
  if (view === null || typeof view.IntersectionObserver !== 'function') return;

  const observer = new view.IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting && !reveal.hidden) revealMore();
    }
  });
  observer.observe(reveal);
}

/**
 * The declared axis, **then every label an item actually carries that the
 * declaration missed**, appended in first-seen order and de-duplicated.
 *
 * The declared half comes first because the emitter owns that order: a sighted
 * emission keeps the config's arm order and a blind one is deliberately
 * permuted (contract §7), so re-sorting would undo the blinding.
 *
 * The appended half is what keeps the fallback's promise honest. Returning the
 * declaration verbatim drops every item whose label is not in it — out of the
 * grid, out of `order`, out of `figures`: never rendered, never navigable,
 * never gradable — while the frame counter, built from `manifest.items`, still
 * counts it. A paid cell invisible to the review surface is exactly the failure
 * contract §6's `cached` row exists to prevent, arriving through another door,
 * and silence is the one response that is wrong. An item carrying *no* label at
 * all cannot be placed on either axis; `buildLayout` counts those and
 * {@link renderSheet} says so.
 *
 * @param {unknown} declared
 * @param {(string | null)[]} observed
 * @returns {string[]}
 */
function stringAxis(declared, observed) {
  /** @type {string[]} */
  const axis = [];
  /** @param {unknown} value */
  const push = (value) => {
    if (typeof value === 'string' && !axis.includes(value)) axis.push(value);
  };

  if (Array.isArray(declared)) for (const value of declared) push(value);
  for (const value of observed) push(value);
  return axis;
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function describe(error) {
  return error instanceof Error ? error.message : String(error);
}

/* ===========================================================================
 * UNIT 2b — KEYBOARD GRADING AND GRADE PERSISTENCE
 * Plan steps 4.7 and 4.8; contract.md §7 governs every line of it.
 *
 * `decisions.md` §9 prices a full sweep at ~20 minutes of generation against
 * 1.5–2 hours of grading. A lost object is re-paid for in minutes; a lost
 * verdict is re-earned in hours. Five guards below exist only because removing
 * any one of them destroys verdicts *silently*, and each is named where it is
 * implemented:
 *
 *   G1  merge on load AND again immediately before every write
 *   G2  the pre-write merge reads through the handle's `getFile()`, never a
 *       relative `fetch`; where no handle exists the fetch is `cache: no-store`
 *   G3  within a session: permission on the first gesture, THEN merge, then write
 *   G4  last-wins is by FILE POSITION, never `gradedAt`
 *   G5  a leniently skipped line fed to a truncating writer is *deleted*, so
 *       every skipped line is carried through verbatim
 * ======================================================================== */

/** The `v` contract §7 fixes on every grade record. Mirrors `grades.ts`. */
export const GRADE_RECORD_VERSION = 1;

/**
 * Contract §7's verdicts, in the keymap's order (`1` keep · `2` maybe ·
 * `3` reject). A **closed** set, exactly as `grades.ts` declares it: the page
 * and the CLI read and write one file, so a value either surface cannot
 * interpret must not enter it.
 */
export const VERDICTS = Object.freeze(['keep', 'maybe', 'reject']);

/**
 * The study-level store, relative to this page at `out/<runId>/` (contract §4).
 * **Study-level, never per-run**: `requestKey` is run-independent and the File
 * System Access handle persists across runs, so a per-run file would write run
 * 2's accumulated superset into run 1's file.
 */
export const GRADES_URL = '../grades.jsonl';

/** The filename the save dialog and the download both suggest. */
export const GRADES_FILE_NAME = 'grades.jsonl';

/**
 * Contract §7's keymap, **fixed there** because the Definition of Done depends
 * on it: `1` keep · `2` maybe · `3` reject · `←`/`→` navigate · `n` note ·
 * `z` zoom · `?` help.
 *
 * The three export routes are **buttons, not keys**, and that is deliberate on
 * two counts: the keymap above is closed, and File System Access requires
 * transient user activation — a click is the cleanest gesture to hang a
 * permission prompt off (G3).
 */
export const KEYMAP = Object.freeze({
  '1': 'keep',
  '2': 'maybe',
  '3': 'reject',
  ArrowLeft: 'previous',
  ArrowRight: 'next',
  n: 'note',
  z: 'zoom',
  '?': 'help',
});

/** The `localStorage` payload version, so a later shape change is detectable. */
const STORE_VERSION = 1;

/** @type {((view: SheetView, requestKey: string) => void) | null} */
let zoomHandler = null;

/**
 * Registers what `z` does. **Unit 2c owns zoom's behaviour** (step 4.10,
 * click-to-zoom at native resolution for face crops); this unit only wires the
 * key to this hook and says so in the status region when nothing is registered.
 * Pass `null` to unregister.
 *
 * @param {((view: SheetView, requestKey: string) => void) | null} handler
 */
export function setZoomHandler(handler) {
  zoomHandler = handler;
}

/**
 * @typedef {object} ParsedGradeText
 * @property {Record<string, unknown>[]} records  every line carrying §7's shape, in file order
 * @property {string[]} carried                   every skipped line, VERBATIM (G5)
 * @property {string[]} warnings                  one named message per skipped line
 */

/**
 * Parses JSONL into contract §7's records, skipping what it cannot use with a
 * named warning — contract §6's leniency posture, which §7 adopts.
 *
 * **G5.** The CLI's read is lenient *safely* only because `importGrades`
 * **appends**. This page's writer **truncates** (`createWritable()`), so a
 * skipped line fed to it is not skipped, it is *deleted*. Every skipped line is
 * therefore returned in `carried`, byte-for-byte as it appeared — untrimmed —
 * and written back out ahead of the records. Losing them would be losing
 * exactly the torn line a previous interrupted write left behind, which is the
 * one line most likely to hold a verdict nothing else holds.
 *
 * The shape rulings are `grades.ts`'s `shapeProblem`, field for field. They
 * must stay identical: contract §7 requires the page and the CLI to make the
 * same choice about one file, and a shape either surface reads differently is
 * that disagreement wearing a disguise.
 *
 * @param {string} text
 * @returns {ParsedGradeText}
 */
export function parseGradeLines(text) {
  /** @type {Record<string, unknown>[]} */
  const records = [];
  /** @type {string[]} */
  const carried = [];
  /** @type {string[]} */
  const warnings = [];

  text.split(/\r?\n/u).forEach((line, index) => {
    if (line.trim() === '') return;

    const at = `line ${String(index + 1)}`;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      warnings.push(`${at}: skipped — not valid JSON (${describe(error)})`);
      carried.push(line);
      return;
    }

    const problem = gradeShapeProblem(parsed);
    if (problem !== null) {
      warnings.push(`${at}: skipped — ${problem}`);
      carried.push(line);
      return;
    }

    records.push(/** @type {Record<string, unknown>} */ (parsed));
  });

  return { records, carried, warnings };
}

/**
 * Folds records **last-wins per `requestKey`, by FILE POSITION** (G4), keeping
 * first-appearance order — the same rule contract §6's fold uses and the same
 * rule `grades.ts`'s `foldGrades` already implements.
 *
 * `gradedAt` is deliberately *not* the tiebreak. Two machines, or one tab held
 * open across a system-clock change, make it non-monotonic, and the grader's
 * later verdict is the one they meant. It stays on the record as provenance.
 *
 * @param {readonly Record<string, unknown>[]} records
 * @returns {Record<string, unknown>[]}
 */
export function foldGradeRecords(records) {
  /** @type {Map<string, Record<string, unknown>>} */
  const folded = new Map();
  for (const record of records) folded.set(String(record['requestKey']), record);
  return [...folded.values()];
}

/**
 * Serialises a store to JSONL.
 *
 * **Carried lines go first** (G5). They are unparseable *to this reader*; a
 * later, more forgiving reader that could parse one must not have it outrank a
 * verdict the grader actually left, and last-wins is positional. Putting them
 * ahead of the records makes that impossible rather than unlikely.
 *
 * An empty store serialises to `''`, not to a lone newline: `grades.ts`'s
 * append refuses to splice onto a file that does not end in a newline, and an
 * empty file trivially satisfies it.
 *
 * @param {readonly Record<string, unknown>[]} records
 * @param {readonly string[]} [carried]
 * @returns {string}
 */
export function serializeGrades(records, carried = []) {
  const lines = [...carried, ...records.map((record) => JSON.stringify(record))];
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

/**
 * The `localStorage` bucket for a page at `href`, scoped to the **study**.
 *
 * `localStorage` is per *origin*, and one static server on `http://localhost`
 * serves every study on the machine — so an unscoped key would pour study A's
 * verdicts into study B's `grades.jsonl`. The scope is the study directory
 * (`../../` from `out/<runId>/sheet.html`), which is exactly the granularity
 * contract §4 gives the file itself: two runs of one study share a bucket, the
 * blind and sighted pages of one run share a bucket, and two studies never do.
 *
 * @param {string} href
 * @returns {string}
 */
export function gradesStorageKey(href) {
  let scope;
  try {
    scope = new URL('../../', href).pathname;
  } catch {
    scope = '';
  }
  return `media-lab:grades:v${String(STORE_VERSION)}:${scope}`;
}

/**
 * @typedef {object} GradeStoreOptions
 * @property {*} [storage]     a `localStorage`-shaped object, or nothing
 * @property {string} [storageKey]
 * @property {*} [now]         `() => ISO-8601 UTC`
 * @property {*} [onWarn]      called with a named message when persistence fails
 */

/**
 * The in-memory grade store — contract §7's "`localStorage` is the durable
 * store *within* a session; the file is the durable store *across* them".
 *
 * **Provenance, and why every entry carries it.** Each entry records whether
 * its record is believed to be *the disk's own content* (`fromDisk`). That one
 * bit is what makes the merge safe in both directions:
 *
 * - A verdict just typed is **not** from disk, so a merge never overwrites it.
 *   Without this, the pre-write merge would undo the keystroke that triggered
 *   the write — the fastest possible way to lose work.
 * - A verdict this page merely *read* from disk **is** from disk, so a newer
 *   value written by the other tab wins on the next merge. Without this, tab B
 *   would clobber tab A's newer verdict back to the stale one it happens to
 *   hold in memory — the two-tab failure contract §7 calls the normal
 *   configuration.
 *
 * The unsaved *count* is a separate set, because it answers a different
 * question: "has this been handed off to any of §7's three routes yet". A
 * download hands off without touching the file, so it clears the count while
 * leaving provenance alone — and the FSA write then still carries those records
 * out, because they are not `fromDisk`.
 *
 * @param {GradeStoreOptions} [options]
 */
export function createGradeStore(options = {}) {
  const storage = options.storage ?? null;
  const storageKey = options.storageKey ?? `media-lab:grades:v${String(STORE_VERSION)}:`;
  const now = options.now ?? (() => new Date().toISOString());
  const onWarn = options.onWarn ?? (() => undefined);

  /** @type {Map<string, {record: Record<string, unknown>, fromDisk: boolean}>} */
  let entries = new Map();
  /** @type {Set<string>} */
  const unsaved = new Set();
  /** @type {string[]} Lines the most recent read could not parse (G5). */
  let carried = [];

  function persist() {
    if (storage === null) return;
    try {
      storage.setItem(
        storageKey,
        JSON.stringify({
          v: STORE_VERSION,
          entries: [...entries].map(([requestKey, entry]) => [requestKey, entry.record, entry.fromDisk]),
          unsaved: [...unsaved],
          carried,
        }),
      );
    } catch (error) {
      // A full or disabled `localStorage` must not stop the grading. The
      // in-memory store still holds every verdict and the indicator still
      // counts them; what is lost is only survival across a reload, and the
      // grader has to be told that rather than discovering it.
      onWarn(`grades could not be saved in this browser: ${describe(error)}. Export before closing the tab.`);
    }
  }

  const store = {
    /** Restores the previous session's verdicts (the DoD's reload line). */
    load() {
      if (storage === null) return;
      let raw;
      try {
        raw = storage.getItem(storageKey);
      } catch {
        return;
      }
      if (typeof raw !== 'string' || raw === '') return;

      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
      if (parsed === null || typeof parsed !== 'object') return;

      const stored = Array.isArray(parsed['entries']) ? parsed['entries'] : [];
      for (const entry of stored) {
        if (!Array.isArray(entry)) continue;
        const [requestKey, record, fromDisk] = entry;
        if (typeof requestKey !== 'string' || gradeShapeProblem(record) !== null) continue;
        entries.set(requestKey, { record, fromDisk: fromDisk === true });
      }
      for (const requestKey of Array.isArray(parsed['unsaved']) ? parsed['unsaved'] : []) {
        if (typeof requestKey === 'string' && entries.has(requestKey)) unsaved.add(requestKey);
      }
      carried = (Array.isArray(parsed['carried']) ? parsed['carried'] : []).filter((line) => typeof line === 'string');
    },

    /**
     * Records a verdict against `requestKey`. Unknown fields on an existing
     * record are preserved — contract §6's posture, and what lets a later
     * field (a grader name, a score) survive a re-grade.
     *
     * @param {string} requestKey
     * @param {string} verdict
     */
    recordVerdict(requestKey, verdict) {
      if (!VERDICTS.includes(verdict)) {
        throw new Error(`verdict ${JSON.stringify(verdict)} is outside contract §7’s closed set (${VERDICTS.join(' | ')})`);
      }

      const previous = entries.get(requestKey)?.record ?? {};
      const record = { ...previous, v: GRADE_RECORD_VERSION, requestKey, verdict, gradedAt: now() };
      entries.set(requestKey, { record, fromDisk: false });
      unsaved.add(requestKey);
      persist();
    },

    /**
     * Attaches contract §7's optional `note`. Refused on a frame that has no
     * verdict yet: §7 declares `verdict` without a `?`, so a note-only record
     * is not §7's shape and every reader — including `grades.ts` — would skip
     * it. An empty note removes the field.
     *
     * @param {string} requestKey
     * @param {string} note
     * @returns {boolean} whether the note landed
     */
    setNote(requestKey, note) {
      const entry = entries.get(requestKey);
      if (entry === undefined) return false;

      const record = { ...entry.record };
      if (note === '') delete record['note'];
      else record['note'] = note;
      record['gradedAt'] = now();
      entries.set(requestKey, { record, fromDisk: false });
      unsaved.add(requestKey);
      persist();
      return true;
    },

    /**
     * **G1 + G4 + G5.** Merges the store file's text into this store.
     *
     * The disk's records fold positionally (G4), then this page's own
     * *ungraded-elsewhere* entries are laid over them by provenance, then
     * anything this page holds that the disk does not is appended. The result
     * is ordered disk-first, so what {@link payload} writes is a file in which
     * positional last-wins is literally true of the bytes.
     *
     * @param {string} text
     * @returns {string[]} the named warnings for every skipped line
     */
    mergeText(text) {
      const parsed = parseGradeLines(text);
      carried = parsed.carried;

      /** @type {Map<string, {record: Record<string, unknown>, fromDisk: boolean}>} */
      const merged = new Map();
      for (const record of foldGradeRecords(parsed.records)) {
        const requestKey = String(record['requestKey']);
        const mine = entries.get(requestKey);
        if (mine === undefined || mine.fromDisk) merged.set(requestKey, { record, fromDisk: true });
        else merged.set(requestKey, mine);
      }
      for (const [requestKey, entry] of entries) {
        if (!merged.has(requestKey)) merged.set(requestKey, entry);
      }

      entries = merged;
      persist();
      return parsed.warnings;
    },

    /**
     * What to write. `carried` is included for the **truncating** File System
     * Access write (G5) and excluded from the download and clipboard routes:
     * those append through `media-lab grades import`, which leaves the file's
     * own bytes — carried lines included — exactly where they are, and handing
     * it lines it will only warn about would be noise about a file it is not
     * being asked to repair.
     *
     * @param {{carried?: boolean}} [payloadOptions]
     * @returns {string}
     */
    payload(payloadOptions = {}) {
      const withCarried = payloadOptions.carried !== false;
      return serializeGrades(
        [...entries.values()].map((entry) => entry.record),
        withCarried ? carried : [],
      );
    },

    /**
     * Every entry is now the file's own content. Called **only** after a write
     * to `out/grades.jsonl` actually closed — never after a download or a
     * clipboard copy, which do not touch that file.
     */
    markFiled() {
      for (const [requestKey, entry] of entries) entries.set(requestKey, { record: entry.record, fromDisk: true });
      unsaved.clear();
      persist();
    },

    /** Handed off through a route that does not write the file itself. */
    markExported() {
      unsaved.clear();
      persist();
    },

    /** @param {string} requestKey */
    verdictOf(requestKey) {
      const verdict = entries.get(requestKey)?.record['verdict'];
      return typeof verdict === 'string' ? verdict : null;
    },

    /** @param {string} requestKey */
    noteOf(requestKey) {
      const note = entries.get(requestKey)?.record['note'];
      return typeof note === 'string' ? note : null;
    },

    /** @param {string} requestKey */
    has(requestKey) {
      return entries.has(requestKey);
    },

    keys() {
      return [...entries.keys()];
    },

    records() {
      return [...entries.values()].map((entry) => entry.record);
    },

    carriedLines() {
      return [...carried];
    },

    unsavedCount() {
      return unsaved.size;
    },

    size() {
      return entries.size;
    },
  };

  return store;
}

/**
 * @typedef {object} GradingOptions
 * @property {*} [storage]          a `localStorage`-shaped object
 * @property {string} [storageKey]
 * @property {*} [store]            a prebuilt {@link createGradeStore}
 * @property {*} [fetchImpl]        the no-handle read route (G2: `cache: no-store`)
 * @property {*} [handles]          `{get(), set(handle)}` — the IndexedDB seam
 * @property {*} [picker]           `showSaveFilePicker`
 * @property {*} [promptImpl]       `window.prompt`, for `n`
 * @property {*} [clipboard]        `navigator.clipboard`
 * @property {*} [createObjectURL]
 * @property {*} [revokeObjectURL]
 * @property {*} [now]
 * @property {number} [handleTimeoutMs]  how long the stored-handle read may block Save
 */

/**
 * How long the stored-handle read may keep the Save control disabled before the
 * page gives up on it. Long enough that an ordinary IndexedDB open wins the
 * race on a cold profile; short enough that a blocked one costs a dialog rather
 * than the session.
 */
export const HANDLE_READ_TIMEOUT_MS = 3000;

/** One installed grading controller per document, so a re-install replaces it. */
const installedByDocument = new WeakMap();

/**
 * Installs keyboard grading and the three export routes over a rendered sheet.
 *
 * ## Seams left for unit 2c (overlay, click-to-zoom, filters)
 *
 * - {@link setZoomHandler} — `z` calls it with `(view, requestKey)`. Zoom's
 *   *behaviour* is step 4.10 and is deliberately not implemented here.
 * - `view.grades.focusKey(requestKey)` — move the keyboard cursor. A filter
 *   that hides the cursor's frame should call it.
 * - `view.grades.cursorKey()` — what `z` and a zoom overlay act on.
 * - `view.grades.store.verdictOf(requestKey)` — the verdict filter's predicate
 *   feeds `view.setVisibility`, which is unit 2a's seam.
 * - `view.grades.sync()` — re-applies verdict decoration to figures the render
 *   budget revealed since the last call. Call it after revealing.
 * - `DOM.id.grading` — this unit's control group inside the toolbar; unit 2c's
 *   filters mount alongside it, not inside it.
 *
 * @param {SheetView} view
 * @param {GradingOptions} [options]
 */
export function installGrading(view, options = {}) {
  const doc = view.root.ownerDocument;
  const win = doc.defaultView;

  installedByDocument.get(doc)?.dispose();

  const warn = (/** @type {string} */ message) => {
    setStatus(doc, message, 'error');
  };
  const store =
    options.store ??
    createGradeStore({
      storage: options.storage ?? safeStorage(win),
      storageKey: options.storageKey ?? gradesStorageKey(hrefOf(win)),
      now: options.now,
      onWarn: warn,
    });
  store.load();

  const fetchImpl = options.fetchImpl ?? view.fetchImpl ?? (win !== null && typeof win.fetch === 'function' ? win.fetch.bind(win) : null);
  const handles = options.handles ?? createHandleStore(win);
  // `showSaveFilePicker` is not on lib.dom's `Window` in this TypeScript
  // version, and the seam is a fake in every test anyway.
  const nativePicker = /** @type {*} */ (win)?.['showSaveFilePicker'];
  const picker = options.picker ?? (typeof nativePicker === 'function' ? nativePicker.bind(win) : null);
  const clipboard = options.clipboard ?? win?.navigator?.clipboard ?? null;
  const createObjectURL = options.createObjectURL ?? win?.URL?.createObjectURL?.bind(win.URL) ?? null;
  const revokeObjectURL = options.revokeObjectURL ?? win?.URL?.revokeObjectURL?.bind(win.URL) ?? null;

  const ui = mountGradingUi(doc);
  let cursor = view.order.length > 0 ? 0 : -1;
  let disposed = false;

  /**
   * The stored handle, resolved **eagerly at install**. G3: the click handler
   * must reach `requestPermission()` without an awaited read in front of it, or
   * the transient user activation the prompt needs can already have expired.
   *
   * **The control is disabled until that read lands**, which is the other half
   * of the same guard. `handles.get()` opens IndexedDB, and a click arriving
   * before it resolves sees `handle === null` and opens a fresh
   * `showSaveFilePicker` dialog although a handle is stored — defeating the
   * pick-once-per-study property outright, and only ever on a cold profile,
   * which is exactly where nobody reproduces it. Gating the *enabled state* is
   * what fixes it without putting an `await` between the gesture and the
   * prompt; awaiting inside the handler would trade this defect for a lost
   * permission prompt.
   * **Bounded, because "disabled until it lands" and "never lands" are the same
   * state to the grader.** `handles.get()` opens IndexedDB, which can be blocked
   * indefinitely by another tab holding an upgrade, or refused with no
   * settlement at all — and the control would then stay disabled for the whole
   * session, leaving no File System Access route and no message saying why. The
   * timeout degrades that to `handle = null`: one extra picker dialog, exactly
   * what a study with no stored handle already costs.
   * @type {*}
   */
  let handle = null;
  ui.save.disabled = true;
  /** @type {*} */
  let handleTimer = null;
  const timedOut = new Promise((resolve) => {
    const timeout = options.handleTimeoutMs ?? HANDLE_READ_TIMEOUT_MS;
    // No clock (a document with no view) means no timeout: the read is then the
    // only signal there is, and racing against nothing would resolve instantly.
    if (win === null || typeof win.setTimeout !== 'function') return;
    handleTimer = win.setTimeout(() => {
      resolve(null);
    }, timeout);
  });
  const handleReady = Promise.race([Promise.resolve(handles.get()), timedOut])
    .then((stored) => {
      handle = stored ?? null;
    })
    .catch(() => {
      handle = null;
    })
    .then(() => {
      if (handleTimer !== null) win?.clearTimeout(handleTimer);
      if (!disposed) ui.save.disabled = false;
    });

  // -- decoration ---------------------------------------------------------

  /**
   * Re-applies verdict decoration to every materialised figure.
   *
   * **Every write is guarded on a change, and that is load-bearing rather than
   * tidy.** This runs from a `MutationObserver` on `view.root`, and every write
   * below is inside it: `badge.textContent = verdict` queues a childList record
   * even when the text is identical, and `setAttribute` queues an attribute
   * record even when the value is identical (the DOM spec's "change an
   * attribute" step does not compare). An unguarded write therefore re-triggers
   * the observer that called it — and since observer callbacks are microtasks,
   * the page never reaches its next task again. Measured before this guard: one
   * verdict keystroke produced an unbounded `data-verdict → childList →
   * data-cursor → …` cycle. Idempotence here is what makes the observer safe.
   */
  function sync() {
    /**
     * @param {Element} element
     * @param {string} name
     * @param {string | null} value  `null` removes it
     */
    const setAttr = (element, name, value) => {
      if (element.getAttribute(name) === value) return;
      if (value === null) element.removeAttribute(name);
      else element.setAttribute(name, value);
    };

    for (const [requestKey, figure] of view.figures) {
      if (figure.getAttribute('tabindex') === null) figure.setAttribute('tabindex', '-1');

      const verdict = store.verdictOf(requestKey);
      const badge = ensureBadge(doc, figure);
      setAttr(figure, DOM.attr.verdict, verdict);
      if (badge.textContent !== (verdict ?? '')) badge.textContent = verdict ?? '';
      if (badge.hidden !== (verdict === null)) badge.hidden = verdict === null;

      setAttr(figure, DOM.attr.note, store.noteOf(requestKey));

      const isCursor = cursor >= 0 && view.order[cursor] === requestKey;
      setAttr(figure, DOM.attr.cursor, isCursor ? '' : null);
    }
    updateIndicator();
  }

  function updateIndicator() {
    const count = store.unsavedCount();
    ui.unsaved.hidden = count === 0;
    ui.unsaved.textContent = count === 0 ? '' : `${String(count)} ${count === 1 ? 'grade' : 'grades'} not yet saved to disk`;
  }

  // -- the cursor ---------------------------------------------------------

  function cursorKey() {
    return cursor >= 0 ? (view.order[cursor] ?? null) : null;
  }

  /**
   * Moves the cursor to `index`, **materialising the frame first**. The order
   * carries every item, including cells the render budget has not drawn, so
   * anything but `ensureRendered` walks silently past the cap's edge.
   *
   * @param {number} index
   */
  function moveTo(index) {
    if (view.order.length === 0) return;

    // Clamped, not wrapped: jumping from the last frame of a 48-object sweep
    // back to the first reads as a lost place, not as navigation.
    cursor = Math.min(view.order.length - 1, Math.max(0, index));
    const requestKey = view.order[cursor];
    if (requestKey === undefined) return;

    const figure = view.ensureRendered(requestKey);
    sync();
    if (figure === null) return;

    if (typeof figure.scrollIntoView === 'function') figure.scrollIntoView({ block: 'nearest' });
    if (typeof figure.focus === 'function') figure.focus({ preventScroll: true });
  }

  /** @param {string} requestKey */
  function focusKey(requestKey) {
    const index = view.order.indexOf(requestKey);
    if (index >= 0) moveTo(index);
  }

  /**
   * Moves the cursor one frame in `direction` **over the visible set**.
   *
   * `view.order` is subject-major with arms inner, so under an arm filter the
   * *second* `→` of a session walks off the filtered column; and a real browser
   * cannot even show that it happened, because `figure.focus()` on a
   * `display: none` element is a no-op — the grader sees the same frame, presses
   * a verdict key, and grades a different arm's image. Under the `ungraded`
   * filter the same walk silently re-grades the frames that just vanished.
   * {@link SheetView.nextVisible} is the seam that closes it, and it goes
   * through {@link moveTo} → `ensureRendered`, so a match the budget has not
   * drawn is revealed batch by batch exactly as an unfiltered walk is.
   *
   * Three edges, decided here rather than left to fall out:
   *
   * - **Nothing visible in that direction** — clamp, as an unfiltered walk
   *   clamps at the ends: the cursor stays, and {@link moveTo} re-focuses it so
   *   the key still gives feedback. Wrapping would read as a lost place.
   * - **The cursor's own frame is hidden** — a caller of the `focusKey` seam can
   *   park it there. Then there is nothing to clamp *to*, so the walk searches
   *   the travel direction first and the opposite one second, and the grader
   *   lands on a frame they can see either way.
   * - **Nothing visible at all** — every frame is filtered out, so there is no
   *   move to make. The cursor stays put and the page says so, rather than
   *   moving a cursor no-one can see.
   *
   * @param {number} direction  `+1` for `→`, `-1` for `←`
   */
  function step(direction) {
    if (view.order.length === 0) return;

    const from = cursor < 0 ? (direction > 0 ? -1 : view.order.length) : cursor;
    const current = cursorKey();
    const onVisible = current !== null && view.isVisible(current);

    let target = view.nextVisible(from, direction);
    if (target < 0 && !onVisible) target = view.nextVisible(from, -direction);
    if (target < 0) {
      if (onVisible) moveTo(cursor);
      else setStatus(doc, 'no frames match the current filter — clear it to grade.');
      return;
    }

    moveTo(target);
  }

  /**
   * Is the frame the keymap is about to act on actually in front of the grader?
   *
   * Says so when it is not, because a key that silently does nothing reads as a
   * dropped keystroke and invites a second press.
   *
   * @param {string} requestKey
   * @returns {boolean}
   */
  function onScreen(requestKey) {
    if (view.isVisible(requestKey)) return true;

    setStatus(doc, 'this frame is hidden by the current filter — clear the filter, or ← / → to a frame on screen.');
    return false;
  }

  // -- the keymap (contract §7) -------------------------------------------

  /** @param {KeyboardEvent} event */
  function onKeyDown(event) {
    if (disposed || event.defaultPrevented) return;
    // A note is typed into a prompt or a future inline field; a verdict key
    // must never be stolen from it. Modifier chords belong to the browser.
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTextEntry(event.target)) return;

    const requestKey = cursorKey();
    // `Object.hasOwn`, not a bare index: a plain object reads through its
    // prototype chain, so `KEYMAP['toString']` is a *function* rather than
    // `undefined` and falls into the verdict branch below. The keymap is a
    // closed table (contract §7); asking whether the table itself carries the
    // key is what makes it one.
    const table = /** @type {Record<string, string | undefined>} */ (KEYMAP);
    const action = Object.hasOwn(table, event.key) ? table[event.key] : undefined;
    if (action === undefined) return;

    switch (action) {
      case 'previous':
        step(-1);
        break;
      case 'next':
        step(1);
        break;
      case 'help':
        toggleHelp();
        break;
      case 'zoom':
        if (requestKey === null) return;
        // Zoom enlarges what is on screen. A frame the filter removed has no
        // pixels in front of the grader, so enlarging it shows an image they did
        // not choose and cannot place — the same defect the walk above fixes,
        // one key over.
        if (!view.isVisible(requestKey)) {
          setStatus(doc, 'this frame is hidden by the current filter — ← / → move to one that is on screen.');
          return;
        }
        if (zoomHandler === null) setStatus(doc, 'zoom is not wired up on this page yet.');
        else zoomHandler(view, requestKey);
        break;
      case 'note':
        if (requestKey === null) return;
        if (!onScreen(requestKey)) return;
        takeNote(requestKey);
        break;
      default:
        if (requestKey === null) return;
        // The same guard `z` carries, one key over and with more at stake.
        // {@link step} keeps the cursor on the visible set and unit 2c's
        // `ensureCursorVisible` moves it off a frame a filter just hid — but
        // neither can help when the filter leaves **nothing** visible: there is
        // no frame to move to, so the cursor stays parked on a hidden one and
        // the next `1`/`2`/`3` writes a verdict against a `requestKey` the
        // grader never saw. A verdict is the one thing on this page that is
        // expensive to re-earn (decisions §9), so it is refused rather than
        // recorded.
        if (!onScreen(requestKey)) return;
        store.recordVerdict(requestKey, action);
        sync();
        setStatus(doc, `${action} — ${String(store.unsavedCount())} not yet saved to disk`);
        break;
    }
    event.preventDefault();
  }

  /** @param {string} requestKey */
  function takeNote(requestKey) {
    if (store.verdictOf(requestKey) === null) {
      setStatus(doc, 'grade this frame first — 1 keep, 2 maybe, 3 reject — then n adds a note to it.');
      return;
    }

    let answer = null;
    if (options.promptImpl !== undefined) answer = options.promptImpl('Note for this frame', store.noteOf(requestKey) ?? '');
    else if (win !== null && typeof win.prompt === 'function') {
      try {
        answer = win.prompt('Note for this frame', store.noteOf(requestKey) ?? '');
      } catch {
        answer = null;
      }
    }
    if (answer === null) {
      setStatus(doc, 'no note taken.');
      return;
    }

    store.setNote(requestKey, answer);
    sync();
  }

  function toggleHelp() {
    ui.help.hidden = !ui.help.hidden;
  }

  // -- reading the store file ---------------------------------------------

  /**
   * **G2, the no-handle half.** A relative `fetch` of `../grades.jsonl` can be
   * served from the browser's cache, replaying the bytes read at page load —
   * which turns a merge into a silent no-op. `cache: 'no-store'` is what makes
   * this route honest; the handle route below does not use it at all.
   *
   * @returns {Promise<string | null>}
   */
  async function readThroughFetch() {
    if (fetchImpl === null) return null;
    try {
      const response = await fetchImpl(GRADES_URL, { cache: 'no-store' });
      if (response === null || response === undefined) return null;
      if (response.status === 404) return '';
      if (response.ok !== true) return null;
      return await response.text();
    } catch {
      return null;
    }
  }

  /**
   * **G2, in full.** Contract §7: *"the pre-write merge reads through the File
   * System Access handle's `getFile()`, not a `fetch`"* — on every route that
   * merges, not only on the one that writes the file. A relative `fetch` can be
   * served from the browser's cache and replay the bytes read at page load,
   * which makes the merge a silent no-op; the download and clipboard routes
   * then hand `media-lab grades import` a payload built on stale bytes.
   *
   * The `cache: 'no-store'` fetch stays the fallback contract §7 names for
   * "where no handle exists" — which is also the honest reading of a handle
   * whose read permission has lapsed since it was stored.
   *
   * @returns {Promise<string | null>}
   */
  async function readStoreText() {
    if (handle !== null) {
      try {
        return await (await handle.getFile()).text();
      } catch {
        // Fall through: a stored handle without read permission is, for this
        // purpose, no handle.
      }
    }
    return await readThroughFetch();
  }

  /**
   * @param {string | null} text  `null` when the read failed outright
   * @param {string} source       what was read, for the message
   */
  function mergeAndReport(text, source) {
    if (text === null) {
      // A failed read is not "no grades". The page then holds only what this
      // browser saved, and every export route is about to write a possible
      // strict subset of the file — so the grader is told rather than left to
      // discover it. (A 404 is an answer and never reaches here: it reads as an
      // empty file.)
      addNotice(
        doc,
        `${GRADES_URL} could not be read (${source}), so this page may hold fewer grades than the file does. ` +
          'Prefer Download or Copy and `media-lab grades import`, which append, over overwriting the file.',
        'error',
      );
      return;
    }

    const warnings = store.mergeText(text);
    if (warnings.length > 0) {
      // Sticky: this is the only notice a grader ever gets that the store file
      // is torn, and the status line is overwritten by their next keystroke.
      addNotice(
        doc,
        `${GRADES_URL}: ${String(warnings.length)} line(s) could not be read and were skipped (${String(warnings[0])}). ` +
          'They are carried through unchanged when this page writes the file.',
        'error',
      );
    }
  }

  // -- contract §7's three export routes ----------------------------------

  /**
   * Route 1 — File System Access.
   *
   * **G3 fixes this order and nothing may be inserted into it:** obtain the
   * handle (already resolved at install, or picked now by this very gesture),
   * `requestPermission()`, **then** merge, **then** write. `requestPermission()`
   * needs transient user activation, and an awaited read between the gesture
   * and the prompt can expire it — after which the write fails and the grader
   * is told nothing until they look.
   *
   * **G1 + G2:** the merge immediately before the write is what covers a second
   * tab, a second machine and a cleared profile, and it reads through
   * `handle.getFile()` — never a relative `fetch`, whose cached response would
   * make the whole guard a no-op.
   *
   * @returns {Promise<boolean>}
   */
  async function exportToFile() {
    if (handle === null && picker === null) {
      setStatus(doc, 'this browser has no File System Access — use Download or Copy, then `media-lab grades import`.', 'error');
      return false;
    }

    try {
      if (handle === null) {
        handle = await picker({
          suggestedName: GRADES_FILE_NAME,
          types: [{ description: 'media-lab grades', accept: { 'application/x-ndjson': ['.jsonl'] } }],
        });
      }

      // Chrome does NOT persist write permission across sessions; it re-prompts
      // once per page load. Asking every time is therefore correct, not
      // defensive — and it is the first await after the gesture.
      const granted = await requestWritePermission(handle);
      if (granted !== 'granted') {
        setStatus(doc, 'write permission was not granted, so nothing was written. Use Download or Copy instead.', 'error');
        return false;
      }

      const file = await handle.getFile();
      mergeAndReport(await file.text(), 'through the file handle');

      const writable = await handle.createWritable();
      await writable.write(store.payload());
      await writable.close();

      await Promise.resolve(handles.set(handle)).catch(() => undefined);
      store.markFiled();
      sync();
      setStatus(doc, `saved ${String(store.size())} grades to ${GRADES_FILE_NAME}.`);
      return true;
    } catch (error) {
      setStatus(doc, `could not write ${GRADES_FILE_NAME}: ${describe(error)}. Your grades are still held in this tab — use Download or Copy.`, 'error');
      return false;
    }
  }

  /** Route 2 — a Blob to `~/Downloads`, then `media-lab grades import <file>`. */
  async function exportToDownload() {
    mergeAndReport(await readStoreText(), 'before the download');

    const text = store.payload({ carried: false });
    try {
      if (createObjectURL === null || win === null) throw new Error('this browser cannot create a download');

      const url = createObjectURL(new win.Blob([text], { type: 'application/x-ndjson' }));
      const anchor = doc.createElement('a');
      anchor.href = url;
      anchor.download = GRADES_FILE_NAME;
      anchor.hidden = true;
      doc.body.append(anchor);
      anchor.click();
      anchor.remove();
      if (revokeObjectURL !== null) revokeObjectURL(url);
    } catch (error) {
      setStatus(doc, `could not start the download: ${describe(error)}`, 'error');
      return false;
    }

    store.markExported();
    sync();
    setStatus(doc, `downloaded ${GRADES_FILE_NAME} — run \`media-lab grades import <file>\` to merge it.`);
    return true;
  }

  /** Route 3 — JSONL to the clipboard, then `media-lab grades import -`. */
  async function exportToClipboard() {
    mergeAndReport(await readStoreText(), 'before the copy');

    try {
      if (clipboard === null || typeof clipboard.writeText !== 'function') throw new Error('no clipboard access');
      await clipboard.writeText(store.payload({ carried: false }));
    } catch (error) {
      setStatus(doc, `could not copy to the clipboard: ${describe(error)}`, 'error');
      return false;
    }

    store.markExported();
    sync();
    setStatus(doc, 'copied — run `media-lab grades import -` to merge it.');
    return true;
  }

  // -- wiring -------------------------------------------------------------

  /** @param {Event} event */
  function onClick(event) {
    const target = /** @type {Element | null} */ (event.target);
    const figure = target === null || typeof target.closest !== 'function' ? null : target.closest(`[${DOM.attr.item}]`);
    if (figure !== null && figure instanceof Object && 'dataset' in figure) {
      const requestKey = /** @type {HTMLElement} */ (figure).dataset['requestKey'];
      if (typeof requestKey === 'string') {
        focusKey(requestKey);
        return;
      }
    }
    // The reveal control lives in the root too: anything it materialised needs
    // its verdict drawn on it.
    sync();
  }

  doc.addEventListener('keydown', onKeyDown);
  view.root.addEventListener('click', onClick);
  ui.save.addEventListener('click', () => void exportToFile());
  ui.download.addEventListener('click', () => void exportToDownload());
  ui.copy.addEventListener('click', () => void exportToClipboard());
  ui.helpToggle.addEventListener('click', toggleHelp);

  // Batches revealed by the IntersectionObserver arrive without a click, so the
  // decoration has to follow the DOM rather than the input.
  /** @type {*} */
  let observer = null;
  if (win !== null && typeof win.MutationObserver === 'function') {
    observer = new win.MutationObserver(() => {
      if (!disposed) sync();
    });
    observer.observe(view.root, { childList: true, subtree: true });
  }

  /**
   * **G1, the load half.** Without it a page whose `localStorage` is empty — a
   * fresh profile, cleared site data, a second machine — holds nothing, and its
   * first truncating write puts that nothing over the whole file.
   *
   * **Through {@link readStoreText}, so the handle is preferred here too.** It
   * runs inside `handleReady.then(...)`, so a stored handle has already
   * resolved and is available — and contract §7 mandates `getFile()` only for
   * the *pre-write* merge, so a bare fetch here would not violate it. It would
   * still be wrong: phase-4-review-surface.md records that IntelliJ's built-in
   * server returns **no response at all** on a failed token validation, which is
   * exactly where a relative fetch dies and `getFile()` does not. The failure is
   * silent and total — the page loads, holds no on-disk grades, and its first
   * export truncates the file to whatever this browser happened to have.
   * `readStoreText` still falls back to the `cache: 'no-store'` fetch where
   * there is no handle, so nothing is lost on the ordinary path.
   */
  const ready = handleReady
    .then(async () => {
      mergeAndReport(await readStoreText(), 'on load');
      sync();
    })
    .catch(() => {
      sync();
    });

  function dispose() {
    disposed = true;
    doc.removeEventListener('keydown', onKeyDown);
    view.root.removeEventListener('click', onClick);
    observer?.disconnect();
    ui.group.remove();
    ui.help.remove();
    installedByDocument.delete(doc);
  }

  const controller = {
    store,
    ready,
    sync,
    focusKey,
    cursorKey,
    exportToFile,
    exportToDownload,
    exportToClipboard,
    unsavedCount: () => store.unsavedCount(),
    dispose,
  };

  installedByDocument.set(doc, controller);
  view.grades = controller;
  sync();
  if (cursor >= 0) moveTo(cursor);

  return controller;
}

/**
 * Builds the toolbar group and the keymap panel. Mounted into
 * `DOM.id.toolbar` — unit 2a's control region — and styled entirely by
 * `sheet.html`, since contract §4 fixes the emitted asset list at three files.
 *
 * @param {Document} doc
 */
function mountGradingUi(doc) {
  const toolbar = doc.getElementById(DOM.id.toolbar) ?? doc.body;

  const group = doc.createElement('div');
  group.className = 'grading';
  group.id = DOM.id.grading;
  group.setAttribute(DOM.attr.grading, '');

  const unsaved = doc.createElement('output');
  unsaved.className = 'unsaved';
  unsaved.id = DOM.id.unsaved;
  unsaved.hidden = true;

  const save = button(doc, DOM.id.save, `Save to ${GRADES_FILE_NAME}`);
  const download = button(doc, DOM.id.download, 'Download');
  const copy = button(doc, DOM.id.copy, 'Copy');
  const helpToggle = button(doc, DOM.id.helpToggle, '?');
  helpToggle.setAttribute('aria-label', 'Keyboard shortcuts');

  group.append(unsaved, save, download, copy, helpToggle);

  const help = doc.createElement('section');
  help.className = 'help';
  help.id = DOM.id.help;
  help.hidden = true;
  const list = doc.createElement('dl');
  /** @type {[string, string][]} */
  const rows = [
    ['1', 'keep'],
    ['2', 'maybe'],
    ['3', 'reject'],
    ['← →', 'previous / next frame'],
    ['n', 'note on this frame'],
    ['z', 'zoom'],
    ['?', 'this panel'],
  ];
  for (const [keys, meaning] of rows) {
    const term = doc.createElement('dt');
    term.textContent = keys;
    const definition = doc.createElement('dd');
    definition.textContent = meaning;
    list.append(term, definition);
  }
  help.append(list);

  toolbar.append(group, help);
  return { group, unsaved, save, download, copy, helpToggle, help };
}

/**
 * @param {Document} doc
 * @param {string} id
 * @param {string} label
 */
function button(doc, id, label) {
  const element = doc.createElement('button');
  element.type = 'button';
  element.id = id;
  element.className = 'control';
  element.textContent = label;
  return element;
}

/**
 * The verdict badge inside a figure's caption, created once.
 *
 * @param {Document} doc
 * @param {HTMLElement} figure
 * @returns {HTMLElement}
 */
function ensureBadge(doc, figure) {
  const existing = figure.querySelector(`[${DOM.attr.verdictBadge}]`);
  if (existing !== null) return /** @type {HTMLElement} */ (existing);

  const badge = doc.createElement('span');
  badge.className = 'frame__verdict';
  badge.setAttribute(DOM.attr.verdictBadge, '');
  badge.hidden = true;
  (figure.querySelector(`[${DOM.attr.caption}]`) ?? figure).append(badge);
  return badge;
}

/**
 * `requestPermission()` on a handle, defaulting to granted where the API is not
 * present — a fake or an older implementation must not read as a denial.
 *
 * @param {*} handle
 * @returns {Promise<string>}
 */
async function requestWritePermission(handle) {
  if (typeof handle.requestPermission !== 'function') return 'granted';
  return await handle.requestPermission({ mode: 'readwrite' });
}

/**
 * The IndexedDB seam contract §7 names: the picked handle persists across page
 * loads, so the grader picks `out/grades.jsonl` once per study rather than once
 * per save. Write *permission* still does not persist — that is what
 * {@link requestWritePermission} re-asks for on every load.
 *
 * Where IndexedDB is unavailable the handle simply lives for the session, which
 * costs one extra dialog and loses nothing.
 *
 * @param {*} win
 */
function createHandleStore(win) {
  const db = win?.indexedDB ?? null;
  /** @type {*} */
  let session = null;
  if (db === null) {
    return {
      get: () => session,
      set: (/** @type {*} */ value) => {
        session = value;
      },
    };
  }

  const NAME = 'media-lab-viewer';
  const STORE = 'handles';
  const KEY = 'grades-file';

  /** @returns {Promise<*>} */
  function open() {
    return new Promise((resolve, reject) => {
      const request = db.open(NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  /**
   * @param {IDBTransactionMode} mode
   * @param {(store: *) => *} run
   */
  async function withStore(mode, run) {
    const database = await open();
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  return {
    get: () => withStore('readonly', (store) => store.get(KEY)),
    set: (/** @type {*} */ value) => withStore('readwrite', (store) => store.put(value, KEY)),
  };
}

/**
 * `localStorage`, or `null` where the browser refuses it (a blocked third-party
 * context throws on *access*, not on use).
 *
 * @param {*} win
 */
function safeStorage(win) {
  try {
    return win?.localStorage ?? null;
  } catch {
    return null;
  }
}

/** @param {*} win */
function hrefOf(win) {
  try {
    return String(win?.location?.href ?? '');
  } catch {
    return '';
  }
}

/**
 * Is the event's target a field the grader is typing into? A verdict key stolen
 * from a text field is a wrong verdict recorded silently.
 *
 * @param {*} target
 * @returns {boolean}
 */
function isTextEntry(target) {
  if (target === null || typeof target !== 'object') return false;

  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable === true;
}

/**
 * Why `value` is not contract §7's grade shape, or `null` when it is.
 *
 * **This is `grades.ts`'s `shapeProblem`, field for field.** Contract §7
 * requires the page and the CLI to make the identical choice about one file; if
 * these two predicates drift, the two surfaces silently disagree about which
 * lines exist — and this one feeds a *truncating* writer, so its disagreement
 * is the one that deletes.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function gradeShapeProblem(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return 'not a JSON object carrying contract §7’s grade shape';
  }

  const record = /** @type {Record<string, unknown>} */ (value);
  if (record['v'] !== GRADE_RECORD_VERSION) {
    return `v is ${JSON.stringify(record['v']) ?? 'absent'}, and contract §7 fixes it at ${String(GRADE_RECORD_VERSION)}`;
  }

  const requestKey = record['requestKey'];
  if (typeof requestKey !== 'string' || requestKey === '') {
    return 'requestKey is absent or empty, and grades are keyed by it — this record cannot be merged';
  }

  const verdict = record['verdict'];
  if (typeof verdict !== 'string' || !VERDICTS.includes(verdict)) {
    return `verdict is ${JSON.stringify(verdict) ?? 'absent'}, outside contract §7’s closed set (${VERDICTS.join(' | ')})`;
  }

  if (typeof record['gradedAt'] !== 'string') {
    return 'gradedAt is absent or not a string, and contract §7 declares it without `?`';
  }

  if (record['note'] !== undefined && typeof record['note'] !== 'string') {
    return 'note is present but not a string, and contract §7 declares it as optional text';
  }

  return null;
}

/* ===========================================================================
 * UNIT 2c — THE DUMMY-TEXT OVERLAY, CLICK-TO-ZOOM, AND THE FILTERS
 * Plan steps 4.9, 4.10 and 4.11.
 *
 * Landed *inside* this file for the same reason unit 2b was: contract §4 fixes
 * the emitted asset list at three files, so there is no fourth asset and no
 * second module. Everything below is additive — it registers one extension,
 * mounts alongside unit 2b's control group in `DOM.id.toolbar`, fills the
 * `data-overlay-slot` unit 2a left empty, and drives visibility through unit
 * 2a's `setVisibility` seam rather than touching `figure.hidden` itself.
 *
 * **Nothing here touches the grades path.** The verdict filter *reads*
 * `store.verdictOf`; it never records, merges, serialises or writes. Unit 2b's
 * five data-loss guards are untouched by this unit.
 * ======================================================================== */

/**
 * The dummy paragraph (step 4.9) — **exactly forty words**, which is the length
 * the bake-off's habit 4 names.
 *
 * **This is not decoration.** A page is never seen bare in the product: every
 * one carries a paragraph over its lower third, and the reserved text zone has
 * no other test in the whole harness. A sheet judged without it measures a
 * picture nobody will ever see.
 *
 * The words are the product's own — a bedtime picture book — rather than lorem
 * ipsum, because ascender/descender density, sentence length and the ragged
 * right of real prose are what decide whether a quiet zone actually carries
 * text. A study overrides it with `in/style/paragraph.txt`.
 */
export const OVERLAY_PARAGRAPH =
  'The moon slipped behind the hill and the whole valley went quiet. Nobody moved. ' +
  'Somewhere below, a small light was still burning, and whoever had lit it was ' +
  'waiting, patiently, for the three of them to come home again tonight.';

/**
 * The override, relative to this page at `out/<runId>/` — so `../../` is the
 * study directory and `in/` is the study's own input tree (contract §4). Text
 * inputs are never LFS-tracked there, so this really is the paragraph and not a
 * 130-byte pointer.
 */
export const OVERLAY_PARAGRAPH_URL = '../../in/style/paragraph.txt';

/**
 * The **product's** body step, in CSS px — `nightale`'s design system sets body
 * at 17/1.55. Mirrored by `--overlay-body` in `sheet.html`.
 */
export const OVERLAY_BODY_PX = 17;

/**
 * The page width assumed until an image reports its own `naturalWidth`. Only a
 * stand-in for the scale factor below; a loaded image replaces it with the
 * truth.
 */
export const OVERLAY_ASSUMED_PAGE_PX = 1024;

/**
 * How far this object is scaled down in its frame — the factor the paragraph is
 * set at.
 *
 * **Why the paragraph is not simply set at 17px in the grid.** A frame box is a
 * shrunken page. Setting the product's literal body size inside a 240px box
 * would render the paragraph five times larger *relative to the art* than the
 * reader will ever see it, and the habit would be testing a caption rather than
 * a page. Scaling by `box ÷ object` keeps the paragraph at the reader's own
 * proportion in the grid — and the zoom layer, which shows the object at native
 * resolution, sets the scale to 1, so that is where the paragraph is literally
 * at the size the reader sees. The two steps are one design: 4.10 is where
 * 4.9's Definition-of-Done line is checkable.
 *
 * @param {number} boxWidth       the rendered width of the frame's box
 * @param {number} naturalWidth   the object's own pixel width, or 0 until known
 * @returns {number}
 */
export function overlayScale(boxWidth, naturalWidth) {
  const box = Number.isFinite(boxWidth) && boxWidth > 0 ? boxWidth : CELL_BOX_PX;
  const page = Number.isFinite(naturalWidth) && naturalWidth > 0 ? naturalWidth : OVERLAY_ASSUMED_PAGE_PX;
  return box / page;
}

/**
 * @typedef {object} OverlayParagraph
 * @property {string} text
 * @property {'constant' | 'file'} source
 */

/**
 * Reads `in/style/paragraph.txt`, falling back to {@link OVERLAY_PARAGRAPH}.
 *
 * Every failure — no file, an empty file, no reader, a throwing reader —
 * resolves to the constant **silently**. The overlay is a judging aid, not a
 * result: a study that ships no paragraph is the ordinary case, and an error
 * banner for it would train the grader to ignore the one region contract §7's
 * grade warnings also use.
 *
 * @param {*} fetchImpl
 * @returns {Promise<OverlayParagraph>}
 */
export async function readOverlayParagraph(fetchImpl) {
  /** @type {OverlayParagraph} */
  const fallback = { text: OVERLAY_PARAGRAPH, source: 'constant' };
  if (typeof fetchImpl !== 'function') return fallback;

  try {
    // `cache: 'no-store'`, like every other read this page makes: a study edits
    // its paragraph between runs, and a cached one silently judges the reserved
    // text zone against text the study replaced.
    const response = await fetchImpl(OVERLAY_PARAGRAPH_URL, { cache: 'no-store' });
    if (response === null || response === undefined || response.ok !== true) return fallback;
    const text = String(await response.text()).trim();
    return text === '' ? fallback : { text, source: 'file' };
  } catch {
    return fallback;
  }
}

/** The filter axes, in the order they are mounted. */
const FILTER_AXES = Object.freeze(['arm', 'subject', 'verdict']);

/** One installed review controller per document, so a re-install replaces it. */
const reviewByDocument = new WeakMap();

/**
 * @typedef {object} ReviewOptions
 * @property {*} [fetchImpl]   the reader for `in/style/paragraph.txt`
 * @property {string} [paragraph]  skip the read and use this text
 */

/**
 * Installs the overlay, click-to-zoom and the filters over a rendered sheet.
 *
 * @param {SheetView} view
 * @param {ReviewOptions} [options]
 */
export function installReview(view, options = {}) {
  const doc = view.root.ownerDocument;
  const win = doc.defaultView;

  reviewByDocument.get(doc)?.dispose();

  const items = Array.isArray(view.manifest['items']) ? /** @type {Record<string, unknown>[]} */ (view.manifest['items']) : [];
  /** @type {Map<string, Record<string, unknown>>} */
  const itemsByKey = new Map(items.map((item) => [String(item['requestKey']), item]));

  let paragraph = options.paragraph ?? OVERLAY_PARAGRAPH;
  let disposed = false;
  let applying = false;

  /** @type {{arm: string, subject: string, verdict: string}} */
  const filters = { arm: '', subject: '', verdict: '' };
  /** @type {Set<string>} Per-item hides, which compose with the axes above. */
  const hiddenKeys = new Set();

  const ui = mountReviewUi(doc, {
    arms: axisTokens(view.layout.arms, items.map(itemArm)),
    subjects: axisTokens(view.layout.subjects, items.map(itemSubject)),
    verdicts: view.grades === undefined ? [] : [...VERDICTS, 'ungraded'],
  });

  view.root.dataset['overlay'] = 'on';
  view.root.dataset['paths'] = 'off';

  // -- the predicate (step 4.11) ------------------------------------------

  /**
   * **Built on the manifest item and unit 2b's store, never on the DOM.** The
   * render budget materialises a bounded batch of cells, so a predicate that
   * read `data-verdict` off a figure would be honest only about the cells that
   * happen to be drawn and would quietly reveal every cell that is not.
   *
   * Blind mode omits, it does not hide: {@link itemArm} and {@link itemSubject}
   * return `null` for an absent field rather than a default, so a filter can
   * only ever match a token the manifest actually carries.
   *
   * @param {Record<string, unknown>} item
   * @returns {boolean}
   */
  function matches(item) {
    const requestKey = String(item['requestKey']);
    if (hiddenKeys.has(requestKey)) return false;
    if (filters.arm !== '' && itemArm(item) !== filters.arm) return false;
    if (filters.subject !== '' && itemSubject(item) !== filters.subject) return false;

    if (filters.verdict !== '') {
      const verdict = view.grades?.store.verdictOf(requestKey) ?? null;
      if (filters.verdict === 'ungraded' ? verdict !== null : verdict !== filters.verdict) return false;
    }
    return true;
  }

  /**
   * Re-applies the predicate through unit 2a's seam — which also re-applies it
   * to every cell the budget reveals later, so a filter set now still holds
   * three screens down.
   *
   * @returns {number} how many materialised figures are hidden
   */
  function apply() {
    if (disposed) return 0;
    applying = true;
    try {
      const hidden = view.setVisibility(matches);
      // Counted over `view.order` — the frames the grid actually holds — rather
      // than over every manifest item. `buildLayout` counts an item carrying no
      // arm or subject label as `unplaced` and never renders it, so counting
      // items would make `showing 10 of 12 frames` name two frames no control on
      // this page can reach. Those two already have their own sticky notice.
      const total = view.order.length;
      const showing = view.order.filter((requestKey) => visibleKey(requestKey)).length;

      ui.restore.hidden = hiddenKeys.size === 0;
      ui.restore.textContent = `Restore ${String(hiddenKeys.size)} hidden`;
      setStatus(doc, `showing ${String(showing)} of ${String(total)} frames`);
      ensureCursorVisible();
      return hidden;
    } finally {
      applying = false;
    }
  }

  /**
   * Moves the keyboard cursor off a frame the filter just hid. Without it the
   * grader's next verdict key lands on a frame that is not on screen.
   */
  function ensureCursorVisible() {
    const grades = view.grades;
    if (grades === undefined) return;

    const current = grades.cursorKey();
    if (current !== null && visibleKey(current)) return;

    const next = view.order.find((requestKey) => visibleKey(requestKey));
    if (next !== undefined && next !== current) grades.focusKey(next);
  }

  /** @param {string} requestKey */
  function visibleKey(requestKey) {
    const item = itemsByKey.get(requestKey);
    return item !== undefined && matches(item);
  }

  /**
   * @param {string} axis   `arm` | `subject` | `verdict`
   * @param {string} value  the empty string clears it
   * @returns {number}
   */
  function setFilter(axis, value) {
    if (!FILTER_AXES.includes(axis)) throw new Error(`no such filter: ${JSON.stringify(axis)}`);
    filters[/** @type {'arm'} */ (axis)] = value;
    return apply();
  }

  /** @param {string} requestKey */
  function hideItem(requestKey) {
    hiddenKeys.add(requestKey);
    return apply();
  }

  function restoreHidden() {
    hiddenKeys.clear();
    return apply();
  }

  // -- decoration: the overlay, the path, the per-item hide ---------------

  /**
   * Fills every materialised frame's overlay slot, path line and hide control.
   * Idempotent, and re-run for every batch the budget reveals.
   */
  function decorate() {
    if (disposed) return;
    for (const [requestKey, figure] of view.figures) {
      const item = itemsByKey.get(requestKey);
      if (item === undefined) continue;

      const slot = figure.querySelector(`[${DOM.attr.overlaySlot}]`);
      if (slot !== null) {
        let text = slot.querySelector(`[${DOM.attr.overlayText}]`);
        if (text === null) {
          text = doc.createElement('p');
          text.className = 'overlay__text';
          text.setAttribute(DOM.attr.overlayText, '');
          slot.append(text);
        }
        if (text.textContent !== paragraph) text.textContent = paragraph;
      }

      scaleOverlay(figure);

      // The object path (step 4.11) — hash-named by construction (contract §4:
      // `out/objects/<requestKey>.<ext>`), which is why it is safe to show on
      // the blind page. Rendered verbatim from the manifest and never
      // synthesised: a frame whose record carries no `file` gets no path line.
      if (typeof item['file'] === 'string' && figure.querySelector(`[${DOM.attr.objectPath}]`) === null) {
        const line = doc.createElement('p');
        line.className = 'frame__path';
        line.setAttribute(DOM.attr.objectPath, '');
        line.textContent = item['file'];
        figure.append(line);
      }

      const caption = figure.querySelector(`[${DOM.attr.caption}]`);
      if (caption !== null && caption.querySelector(`[${DOM.attr.hideItem}]`) === null) {
        const hide = doc.createElement('button');
        hide.type = 'button';
        hide.className = 'frame__hide';
        hide.setAttribute(DOM.attr.hideItem, '');
        hide.setAttribute('aria-label', 'Hide this frame');
        hide.textContent = 'hide';
        caption.append(hide);
      }
    }
  }

  /**
   * Sets `--overlay-scale` on one frame, and re-sets it once the object has
   * decoded and can report its own width.
   *
   * @param {HTMLElement} figure
   */
  function scaleOverlay(figure) {
    const image = /** @type {HTMLImageElement | null} */ (figure.querySelector('img'));
    const box = /** @type {HTMLElement | null} */ (figure.querySelector('.frame__box'));
    const width = box?.clientWidth ?? 0;
    // Guarded on a change for the same reason `sync()`'s writes are: this runs
    // from a `MutationObserver`, and a `style` write queues an attribute record
    // whether or not the value moved.
    const scale = String(overlayScale(width, image?.naturalWidth ?? 0));
    if (figure.style.getPropertyValue('--overlay-scale') !== scale) figure.style.setProperty('--overlay-scale', scale);

    if (image === null || image.dataset['overlayBound'] === 'true') return;
    image.dataset['overlayBound'] = 'true';
    image.addEventListener('load', () => {
      if (!disposed) scaleOverlay(figure);
    });
  }

  // -- click-to-zoom (step 4.10) ------------------------------------------

  /** @type {string | null} */
  let zoomed = null;
  /** @type {HTMLElement | null} */
  let returnFocusTo = null;

  /**
   * Opens the zoom layer on one frame **at native resolution**.
   *
   * Native resolution costs nothing here: contract §10 forbids re-encoding, so
   * the tool writes exactly one object per request and no thumbnail artifact
   * exists — the full-resolution object is *already* what the grid's `<img>`
   * points at. The zoomed image therefore carries no `width`/`height` and no
   * `object-fit`, and its stage scrolls; anything else would silently re-impose
   * the grid's fixed box on the one view whose whole job is face detail.
   *
   * @param {string} requestKey
   */
  function openZoom(requestKey) {
    const item = itemsByKey.get(requestKey);
    if (item === undefined) return;

    if (item['hasObject'] !== true || typeof item['file'] !== 'string') {
      setStatus(doc, 'this frame has no object to zoom into.');
      return;
    }

    zoomed = requestKey;
    returnFocusTo = view.figures.get(requestKey) ?? null;

    ui.zoomImage.setAttribute('src', item['file']);
    ui.zoomImage.setAttribute('alt', `Replicate ${String(item['replicate'])} at native resolution`);
    ui.zoomMeta.textContent = zoomMetaText(item);
    ui.zoomPath.textContent = item['file'];
    ui.zoomText.textContent = paragraph;
    ui.zoom.hidden = false;
    ui.zoomClose.focus?.();
  }

  function closeZoom() {
    if (zoomed === null) return;
    zoomed = null;
    ui.zoom.hidden = true;
    // The grader zoomed *from* a frame and grades it next: the cursor never
    // moved, so the focus has to come back to it or the next verdict key is
    // typed at a closed dialog.
    returnFocusTo?.focus?.({ preventScroll: true });
    returnFocusTo = null;
  }

  /** @param {string} requestKey */
  function toggleZoom(requestKey) {
    if (zoomed === requestKey) closeZoom();
    else openZoom(requestKey);
  }

  // -- wiring -------------------------------------------------------------

  /** @param {Event} event */
  function onClick(event) {
    const target = /** @type {Element | null} */ (event.target);
    if (target === null || typeof target.closest !== 'function') return;

    const hide = target.closest(`[${DOM.attr.hideItem}]`);
    const figure = target.closest(`[${DOM.attr.item}]`);
    if (hide !== null && figure !== null) {
      hideItem(/** @type {HTMLElement} */ (figure).dataset['requestKey'] ?? '');
      return;
    }

    if (figure !== null && target.closest('.frame__box') !== null) {
      toggleZoom(/** @type {HTMLElement} */ (figure).dataset['requestKey'] ?? '');
    }
  }

  /** @param {KeyboardEvent} event */
  function onKeyDown(event) {
    if (zoomed === null) return;

    // Escape is not in contract §7's keymap and this does not add it to one: it
    // dismisses an open layer, which is the browser-wide behaviour a grader
    // already has in their hands, and it does nothing when nothing is open.
    if (event.key === 'Escape') {
      closeZoom();
      event.preventDefault();
      return;
    }

    if (event.key === 'Tab') trapTab(event);
  }

  /**
   * Keeps Tab inside the zoom layer while it is open.
   *
   * The layer declares `role="dialog" aria-modal="true"`, which tells assistive
   * technology the rest of the page is unreachable. Without containment that is
   * a claim the layer does not honour: Tab walks straight into the grid
   * underneath, where the frames carry `tabindex="-1"` for the cursor but the
   * filters, toggles and export controls are all reachable — so a grader on the
   * keyboard ends up operating a page they cannot see. `foundation.md` §9 puts
   * keyboard behaviour on the floor that is never traded away, and the choice is
   * to keep the guarantee or to stop claiming it.
   *
   * Cycling over whatever the layer actually contains, rather than over the one
   * control it holds today, is what keeps this true if the layer gains a second.
   *
   * @param {KeyboardEvent} event
   */
  function trapTab(event) {
    const focusable = [
      .../** @type {NodeListOf<HTMLElement>} */ (
        ui.zoom.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')
      ),
    ].filter((element) => !element.hidden && element.getAttribute('disabled') === null);
    if (focusable.length === 0) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = doc.activeElement;

    /** @param {HTMLElement | undefined} target */
    const send = (target) => {
      event.preventDefault();
      target?.focus?.();
    };

    if (active === null || !ui.zoom.contains(active)) send(event.shiftKey ? last : first);
    else if (event.shiftKey && active === first) send(last);
    else if (!event.shiftKey && active === last) send(first);
  }

  view.root.addEventListener('click', onClick);
  ui.zoom.addEventListener('click', (event) => {
    if (event.target === ui.zoom) closeZoom();
  });
  ui.zoomClose.addEventListener('click', closeZoom);
  doc.addEventListener('keydown', onKeyDown);

  ui.overlayToggle.addEventListener('click', () => {
    setOverlayEnabled(view.root.dataset['overlay'] !== 'on');
  });
  ui.pathsToggle.addEventListener('click', () => {
    const on = view.root.dataset['paths'] !== 'on';
    view.root.dataset['paths'] = on ? 'on' : 'off';
    ui.pathsToggle.setAttribute('aria-pressed', String(on));
  });
  ui.restore.addEventListener('click', () => {
    restoreHidden();
  });

  for (const [axis, select] of Object.entries(ui.selects)) {
    select?.addEventListener('change', () => {
      setFilter(axis, select.value);
    });
  }

  /** @param {boolean} on */
  function setOverlayEnabled(on) {
    view.root.dataset['overlay'] = on ? 'on' : 'off';
    ui.overlayToggle.setAttribute('aria-pressed', String(on));
    ui.zoom.dataset['overlay'] = on ? 'on' : 'off';
  }

  // `z` is wired to this by unit 2b; the *behaviour* is this step's.
  setZoomHandler((_view, requestKey) => {
    toggleZoom(requestKey);
  });

  /**
   * Batches the render budget reveals arrive without a click, so the overlay
   * has to follow the DOM rather than the input — the same reason unit 2b
   * observes. `data-verdict` is watched too, so grading a frame under an active
   * verdict filter re-applies it; `hidden` deliberately is not, or the
   * re-application would observe itself.
   * @type {*}
   */
  let observer = null;
  if (win !== null && typeof win.MutationObserver === 'function') {
    observer = new win.MutationObserver(() => {
      if (disposed) return;
      decorate();
      if (!applying && filters.verdict !== '') apply();
    });
    observer.observe(view.root, { childList: true, subtree: true, attributes: true, attributeFilter: [DOM.attr.verdict] });
  }

  const ready = readOverlayParagraph(options.paragraph === undefined ? (options.fetchImpl ?? view.fetchImpl ?? null) : null)
    .then((read) => {
      if (disposed) return;
      if (options.paragraph === undefined) paragraph = read.text;
      decorate();
    })
    .catch(() => undefined);

  function dispose() {
    disposed = true;
    view.root.removeEventListener('click', onClick);
    doc.removeEventListener('keydown', onKeyDown);
    observer?.disconnect();
    ui.group.remove();
    ui.zoom.remove();
    setZoomHandler(null);
    reviewByDocument.delete(doc);
  }

  const controller = {
    get paragraph() {
      return paragraph;
    },
    ready,
    apply,
    setFilter,
    hideItem,
    restoreHidden,
    setOverlayEnabled,
    openZoom,
    closeZoom,
    zoomedKey: () => zoomed,
    dispose,
  };

  reviewByDocument.set(doc, controller);
  view.review = controller;
  decorate();
  apply();

  return controller;
}

/**
 * The zoom layer's one identifying line. **Only fields the manifest carries**:
 * blind mode omits `armId`/`subjectId` entirely, and the tokens that replace
 * them are exactly what {@link itemArm} returns, so nothing here can name an
 * arm the emitter refused to send.
 *
 * @param {Record<string, unknown>} item
 * @returns {string}
 */
function zoomMetaText(item) {
  const parts = [`frame ${String(item['replicate'])}`];
  const arm = itemArm(item);
  const subject = itemSubject(item);
  if (subject !== null) parts.push(`subject ${subject}`);
  if (arm !== null) parts.push(`arm ${arm}`);
  return parts.join(' · ');
}

/**
 * The tokens an axis actually carries, in the manifest's declared order.
 *
 * Declared order first — it is the grid's column order, and in blind mode it is
 * the permutation, which a re-sort would undo. Then **filtered to values that
 * appear on a real item**: an option that matches nothing is a control that can
 * only empty the page. An axis with nothing observed returns empty, and its
 * control is not mounted at all rather than mounted with a synthesised label.
 *
 * @param {readonly string[]} declared
 * @param {readonly (string | null)[]} observed
 * @returns {string[]}
 */
function axisTokens(declared, observed) {
  const present = new Set(observed.filter((value) => typeof value === 'string'));
  const ordered = declared.filter((value) => present.has(value));
  for (const value of present) {
    if (!ordered.includes(value)) ordered.push(value);
  }
  return ordered;
}

/**
 * Builds the filter group and the zoom layer.
 *
 * Mounted into `DOM.id.toolbar` **alongside** unit 2b's group, and styled
 * entirely by `sheet.html` — contract §4 fixes the emitted asset list at three
 * files, so this unit adds no fourth one either.
 *
 * @param {Document} doc
 * @param {{arms: string[], subjects: string[], verdicts: string[]}} axes
 */
function mountReviewUi(doc, axes) {
  const toolbar = doc.getElementById(DOM.id.toolbar) ?? doc.body;

  const group = doc.createElement('div');
  group.className = 'review';
  group.id = DOM.id.review;
  group.setAttribute(DOM.attr.review, '');

  /** @type {Record<string, HTMLSelectElement | undefined>} */
  const selects = {};
  for (const [axis, id, label, values] of [
    ['arm', DOM.id.filterArm, 'Arm', axes.arms],
    ['subject', DOM.id.filterSubject, 'Subject', axes.subjects],
    ['verdict', DOM.id.filterVerdict, 'Verdict', axes.verdicts],
  ]) {
    if (/** @type {string[]} */ (values).length === 0) continue;
    const field = doc.createElement('label');
    field.className = 'review__field';

    const name = doc.createElement('span');
    name.textContent = /** @type {string} */ (label);

    const select = doc.createElement('select');
    select.className = 'select';
    select.id = /** @type {string} */ (id);
    for (const value of ['', .../** @type {string[]} */ (values)]) {
      const option = doc.createElement('option');
      option.value = value;
      option.textContent = value === '' ? 'all' : value;
      select.append(option);
    }

    field.append(name, select);
    group.append(field);
    selects[/** @type {string} */ (axis)] = select;
  }

  // Named for the action, not the noun (foundation §11): `aria-pressed` says
  // which way the toggle currently sits, and the label says what pressing it
  // does. "Overlay" alone left the grader guessing which state they were in.
  const overlayToggle = button(doc, DOM.id.overlayToggle, 'Show overlay');
  overlayToggle.setAttribute('aria-pressed', 'true');
  const pathsToggle = button(doc, DOM.id.pathsToggle, 'Show paths');
  pathsToggle.setAttribute('aria-pressed', 'false');
  const restore = button(doc, DOM.id.restore, 'Restore 0 hidden');
  restore.hidden = true;
  group.append(overlayToggle, pathsToggle, restore);

  const zoom = doc.createElement('div');
  zoom.className = 'zoom';
  zoom.id = DOM.id.zoom;
  zoom.hidden = true;
  zoom.dataset['overlay'] = 'on';
  zoom.setAttribute('role', 'dialog');
  zoom.setAttribute('aria-modal', 'true');
  zoom.setAttribute('aria-label', 'Zoomed frame');

  const bar = doc.createElement('div');
  bar.className = 'zoom__bar';
  const zoomMeta = doc.createElement('span');
  zoomMeta.className = 'zoom__meta';
  const zoomPath = doc.createElement('span');
  zoomPath.className = 'zoom__path';
  zoomPath.setAttribute(DOM.attr.objectPath, '');
  const zoomClose = button(doc, DOM.id.zoomClose, 'Close');
  bar.append(zoomMeta, zoomPath, zoomClose);

  const stage = doc.createElement('div');
  stage.className = 'zoom__stage';
  const frame = doc.createElement('figure');
  frame.className = 'zoom__frame';
  frame.setAttribute(DOM.attr.zoomFrame, '');

  const zoomImage = doc.createElement('img');
  zoomImage.id = DOM.id.zoomImage;
  zoomImage.setAttribute('decoding', 'async');

  const slot = doc.createElement('div');
  slot.className = 'frame__overlay';
  slot.setAttribute(DOM.attr.overlaySlot, '');
  const zoomText = doc.createElement('p');
  zoomText.className = 'overlay__text';
  zoomText.setAttribute(DOM.attr.overlayText, '');
  slot.append(zoomText);

  frame.append(zoomImage, slot);
  stage.append(frame);
  zoom.append(bar, stage);

  // **Prepended**, not appended: the filters are touched continuously through a
  // 1.5–2 hour pass and the export controls a handful of times, so the reading
  // order of the one toolbar should be frequency order. Unit 2b's group is not
  // restyled or moved relative to itself.
  toolbar.prepend(group);
  doc.body.append(zoom);

  return { group, selects, overlayToggle, pathsToggle, restore, zoom, zoomImage, zoomMeta, zoomPath, zoomClose, zoomText };
}

// Grading is an extension like any other: registered once, at module scope, and
// run by `boot` against the rendered view. `clearExtensions()` in a test
// removes it along with everything else, which is what keeps unit 2a's suite
// unaffected by this file.
registerExtension((view) => {
  installGrading(view);
});

// Unit 2c, registered *after* grading so `view.grades` — which the verdict
// filter and the cursor hand-off both read — already exists when it installs.
registerExtension((view) => {
  installReview(view);
});

// Auto-boot only on a page that actually *is* a contact sheet — both the
// manifest line and the mount point present. A test importing this module into
// a bare document gets the exports and no side effect, which is what lets the
// follow-on units drive it directly.
if (typeof document !== 'undefined' && document.getElementById(MANIFEST_SRC_ID) !== null) {
  if (document.getElementById(DOM.id.root) !== null) {
    void boot().catch((error) => {
      console.error(error);
    });
  }
}
