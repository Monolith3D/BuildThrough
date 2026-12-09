// THE BUILDER'S PRE-PAINT BLOCK, PINNED.
//
// builder.html carries an inline script in <head>: the device classifier that
// puts `dev-pointer` or `dev-touch` on <html>. Everything else the shell runs is
// a module, and a module is deferred: it runs after the document is parsed,
// which is after first paint. This block decides whether keycaps are shown, so
// running it a frame late means the keycaps flash on a phone and then vanish.
// It has to be an inline, parser-blocking script in <head>.
//
// The pinned region starts at the marker comment and ends at the closing
// script tag, so the marker itself is part of what is pinned.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const MARKER = '<!-- SHARED PRE-PAINT BLOCK';
const CLOSE = '</script>';
const SHELL = 'builder/builder.html';

/** The marked block of one shell, verbatim: the marker comment through its script's closing tag. */
function markedBlock(shell: string) {
  const text = readFileSync(new URL('../' + shell, import.meta.url), 'utf8');
  const start = text.indexOf(MARKER);
  assert.notEqual(start, -1,
    shell + ' no longer carries the shared pre-paint block marker (' + MARKER + ' ...). '
    + 'If the block genuinely moved or died, delete this pin with it.');
  assert.equal(text.indexOf(MARKER, start + 1), -1, shell + ' carries the marker more than once');
  const close = text.indexOf(CLOSE, start);
  assert.notEqual(close, -1, shell + ': the marked pre-paint block has no closing script tag');
  return { text, start, block: text.slice(start, close + CLOSE.length) };
}

const marked = markedBlock(SHELL);

test('the pre-paint block sets the device-mode classes', () => {
  assert.ok(marked.block.includes('dev-pointer') && marked.block.includes('dev-touch'),
    'the pinned block no longer sets the device-mode classes, so this pin is guarding the wrong text');
});

test('the block stays an inline, parser-blocking script in head', () => {
  const { text, start, block } = marked;
  const head = text.indexOf('</head>');
  assert.ok(start < head, SHELL + ': the pre-paint block moved out of <head>, so it no longer runs before paint');
  const tag = block.slice(block.indexOf('<script'), block.indexOf('>', block.indexOf('<script')) + 1);
  assert.equal(tag, '<script>',
    SHELL + ': the pre-paint block grew attributes (' + tag + '). `type="module"`, `defer` and `async` all defer it '
    + 'past first paint, and `src` makes it a network round trip - any of the four reintroduces the keycap flash '
    + 'this block exists to prevent.');
});
