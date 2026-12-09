// Guards the reader layout against the regression that hid the page strip.
//
// The first version of the full-screen reader inherited `.reader-scroll
// {max-height:68vh}` from the old in-modal reader, so the lower part of the
// screen was always black — on every manga. These tests read the stylesheet and
// fail if a rule caps the reader strip again.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8');

/** The file without comments, so prose in a comment is never read as a selector. */
const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Every `selector{...}` block in the file, in order. */
function blocks() {
  return [...stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({
    selector: match[1].trim().replace(/\s+/g, ' '),
    body: match[2],
  }));
}

/** Bodies of the rules whose selector list contains `selector` exactly. */
function rulesFor(selector) {
  return blocks().filter(block => block.selector.split(',').map(part => part.trim()).includes(selector));
}

test('no rule caps the height of the reader strip', () => {
  const offenders = rulesFor('.reader-scroll')
    .map(rule => rule.body.match(/max-height\s*:\s*([^;]+)/)?.[1]?.trim())
    .filter(Boolean)
    // Only an explicit `none` is acceptable for the full-screen strip.
    .filter(value => value !== 'none');
  assert.deepEqual(offenders, [], `reader strip is capped by max-height: ${offenders.join(', ')}`);
});

test('the full-screen reader covers the whole viewport', () => {
  const screen = rulesFor('.reader-screen').map(rule => rule.body).join(';');
  assert.match(screen, /position:\s*fixed/);
  assert.match(screen, /inset:\s*0/);
  assert.match(screen, /(height:\s*100d?vh|height:\s*100%)/);
});

test('the strip flexes to fill the screen and can shrink', () => {
  const strip = rulesFor('.reader-screen .reader-scroll').map(rule => rule.body).join(';');
  assert.match(strip, /flex:\s*1/);
  assert.match(strip, /min-height:\s*0/);
  assert.match(strip, /max-height:\s*none/);
});
