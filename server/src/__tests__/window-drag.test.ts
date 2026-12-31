import { describe, expect, it } from 'vitest';
import { PRESENT_HTML } from '../present/index.js';

// The web view takes every click, so the page's bars are the window's only drag grip (app half:
// WindowDrag.swift).
// Dropping the attribute leaves only the one-point border, and nothing else would notice.
describe('/present window drag regions', () => {
  it('marks the header and Stage top bar as title bars', () => {
    expect(PRESENT_HTML).toMatch(/<div class="header"[^>]*\bdata-drag-region\b/);
    expect(PRESENT_HTML).toMatch(/<div class="stage-top"[^>]*\bdata-drag-region\b/);
  });

  it('hands presses in a region to the app, but never a control', () => {
    const script = PRESENT_HTML.slice(PRESENT_HTML.indexOf('// ─── Window drag'));
    expect(script).toContain("closest('[data-drag-region]')");
    expect(script).toContain('__copilotNativeBridge.startWindowDrag()');
    expect(script).toMatch(/var DRAG_EXEMPT = '[^']*\bbutton\b[^']*\binput\b[^']*\[data-no-drag\]/);
  });
});
