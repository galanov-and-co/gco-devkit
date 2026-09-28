// @vitest-environment jsdom
/**
 * The page-shell reader's own refusals.
 *
 * `page-shell.ts` replaced three copies of a helper that turned a shell it could not parse into
 * `''`, which every caller then reported forty lines later as `no #sheet in the shell` -- a message
 * that names neither the file nor the read, and which is all 23 failing tests said on 2026-09-28
 * in galanov-and-co/gco-devkit#626. The refusals below are the reason that cannot happen again, so
 * they are asserted on their content, not on their existence: each one is parsed for the path and
 * the byte count it claims to carry.
 */
import { describe, expect, it } from 'vitest';

import { DOM } from '../src/viewer/viewer.js';
import { installShell, installShellInto, SHEET_PATH, sheetHtml, sheetReads } from './page-shell.js';

function blankDocument(): Document {
  return document.implementation.createHTMLDocument('');
}

describe('page-shell — installing the real shell', () => {
  it('installs a shell that carries the viewer root, with no src script surviving', () => {
    const doc = blankDocument();
    installShell(doc);
    expect(doc.getElementById(DOM.id.root)).not.toBeNull();
    expect(doc.querySelectorAll('script[src]')).toHaveLength(0);
  });

  it('reads the file once, however many times it is asked', () => {
    // THE CONTROL FOR THE COUNTER: it has to have moved at all, or a later `toBe(before)` would
    // hold for a counter that never counts anything.
    expect(sheetHtml().length).toBeGreaterThan(0);
    const before = sheetReads();
    expect(before).toBe(1);

    sheetHtml();
    sheetHtml();
    installShell(blankDocument());
    expect(sheetReads()).toBe(before);
  });
});

describe('page-shell — a shell that does not parse', () => {
  it('refuses a shell with no <body>, naming the path and the byte count it read', () => {
    const html = '<!doctype html><html><head><title>t</title></head></html>';
    let message = '';
    try {
      installShellInto(blankDocument(), html);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toBe('');
    expect(message.startsWith(`${SHEET_PATH}: `)).toBe(true);
    expect(/no <(head|body)> section/u.exec(message)?.[1]).toBe('body');
    const bytes = /read (\d+) bytes/u.exec(message)?.[1];
    expect(bytes).toBe(String(html.length));
  });

  it('refuses a shell with no <head>, naming THAT section', () => {
    const html = '<!doctype html><html><body><div id="sheet"></div></body></html>';
    let message = '';
    try {
      installShellInto(blankDocument(), html);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(/no <(head|body)> section/u.exec(message)?.[1]).toBe('head');
  });

  it('leaves nothing half-installed when it refuses: <head> is checked before either is written', () => {
    const doc = blankDocument();
    doc.body.innerHTML = '<p id="untouched"></p>';
    expect(() => {
      installShellInto(doc, '<!doctype html><html><body><div id="sheet"></div></body></html>');
    }).toThrow(/no <head> section/u);
    expect(doc.getElementById('untouched')).not.toBeNull();
  });
});
