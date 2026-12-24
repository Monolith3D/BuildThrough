// The stage tile's COVER: the two contracts a Builder stage tile depends on, both broken on a
// portrait phone and both reported from one screenshot (the LAN Builder in Chrome for Android).
//
//   1. THE PICTURE. The cover is a 4:3 box filled with `background-size:cover`; the capture is a
//      fixed 800x450 tile rendered at the REFERENCE field of view, so its centre 4:3 - exactly the
//      crop `cover` takes - IS the authored reference rectangle. That only holds while the capture
//      camera keeps the capture's own frame. `fitStagePreview` used to impose the LIVE viewport's
//      composition on it, so a stage captured from inside a preview inherited the phone's band: 35
//      degrees widened to ~85 plus a view offset, and the subject came back across the full width of
//      the tile at about a third of its height, over the baked backdrop, so the thumbnail sat at the
//      top of a very tall cover with a big empty gradient below it.
//
//   2. THE LAYERING. .cover is position:relative with z-index auto, so it is NOT a stacking context
//      and the rail (z 3), scrim (2), DONE chip (4) and ready ring (6) competed with the page. The
//      sticky page header is z-index 2, so a tile scrolling under it painted its rail straight
//      across the header title. .btile carries isolation:isolate so the tile's z-indexes are the
//      tile's.
//
// Run: node core/stage-tile-cover.test.ts from the Builder root.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { must } from './checked.js';
import { REFERENCE_FRAME_ASPECT, REFERENCE_FOV_DEGREES, referenceFovDegrees } from './reference-frame.js';

const consumerThumbs=fs.readFileSync(new URL('./consumer-thumbs.ts',import.meta.url),'utf8');
const css=fs.readFileSync(new URL('./studio.css',import.meta.url),'utf8');

const CAPTURE_ASPECT=800/450;

// ── 1. the picture ────────────────────────────────────────────────────────────────────────────────

test('the stage capture is a 16:9 tile whose centre 4:3 is the reference frame', ()=>{
  assert.match(consumerThumbs,/function beginCapture\(\)[^\n]*\{\s*const W\s*=\s*800,\s*H\s*=\s*450/);
  const borrow=/function borrowView\(aspect: number\)[\s\S]*?\n\}/.exec(consumerThumbs)?.[0]||'';
  assert.match(borrow,/ST\.fitAspect\s*=\s*aspect/);
  assert.match(borrow,/applyReferenceFov\(cam,\s*aspect\)/);
  assert.match(consumerThumbs,/borrowView\(session\.W\s*\/\s*session\.H\)[\s\S]*?finally\s*\{[^}]*giveBack\(\);/,'every picture gives the view back, so a stage opened between two of them is framed for the screen');
  // 16:9 is wider than 4:3, so the capture keeps the reference field of view outright...
  assert.equal(referenceFovDegrees(CAPTURE_ASPECT), REFERENCE_FOV_DEGREES);
  // ...and the reference rectangle is then the full height and 4/3 / (16/9) of the width - which is
  // precisely the centre crop `background-size:cover` takes for a 4:3 cover. Nothing is stretched:
  // the cover CROPS the capture, and what survives the crop is the authored frame.
  assert.ok(Math.abs(REFERENCE_FRAME_ASPECT/CAPTURE_ASPECT-0.75)<1e-12, 'the 4:3 cover crop keeps 3/4 of the 16:9 capture');
});

test('a portrait phone band is exactly what must not reach a capture camera', ()=>{
  // #buildTop is 54px of a 390x844 canvas and the island takes the lower half: the band the live
  // viewport composes into is far narrower than 4:3, so the reference fov is widened by a lot. Baked
  // into an 800x450 tile that is the reported defect, so the number is pinned here.
  const phoneBand=390/360, phoneShare=360/844;
  const widened=referenceFovDegrees(phoneBand, phoneShare);
  assert.ok(widened>80&&widened<90, 'phone band fov '+widened);
  assert.ok(widened>REFERENCE_FOV_DEGREES*2, 'the phone band more than doubles the reference fov');
});

// ── 2. the layering ───────────────────────────────────────────────────────────────────────────────

test('the stage cover keeps its 4:3 shape everywhere, with no exceptions left', ()=>{
  // The cover takes its height from its width and nothing else - no explicit height, no min-height, no
  // per-surface rule that gives it one. A cover that is not 4:3 crops the capture differently and the
  // authored frame stops being what the reader sees.
  assert.match(css,/\.stagetile \.cover\{ aspect-ratio:4\/3; \}/);
  // THE CARVE-OUT THIS TEST USED TO NAME IS GONE. The halved next-stage row was drawn as a 178x101
  // cover - about 1.76:1 - filled from a 4:3 capture, and it was recorded here as a deliberate
  // exception. It was not survivable: `cover` scaled the capture up to fill the width and threw the top
  // and bottom away, the model sits centred in its authored frame with margin around it, and the
  // surviving band landed on empty plate. On a phone the thumbnail was a grey rectangle with nothing in
  // it while the same capture on the desktop tile showed the part - a tile whose whole job is to say
  // what you are about to build, with no picture in it.
  // The row is now two 4:3 halves side by side, so the cover crops nothing: the same capture, smaller.
  // There is no exception to record, and a new one would fail this list rather than join it.
  const offenders=[];
  for(const match of css.matchAll(/(^|\n)\s*([^\n{}]+?)\{([^{}]*)\}/g)){
    const selector=must(match[2],'the selector group').trim(), body=must(match[3],'the body group');
    if(selector.startsWith('@')||selector.startsWith('/*')) continue;
    const subjects=selector.split(',').map(part=>part.trim().split(/\s+|>/).pop()||'');
    const aimsAtCover=subjects.some(subject=>/(^|\.)(cover|stagecover)$/.test(subject)&&!subject.includes('::'));
    if(!aimsAtCover) continue;
    if(/(^|[;{ ])(min-|max-)?height\s*:/.test(body)) offenders.push(selector+' {'+body.trim()+'}');
  }
  assert.deepEqual(offenders,[],'no cover rule states a height - every cover is its own width times 3/4');
});

test('a stage without a cover that ends on a follow-up page is framed as playback holds it', ()=>{
  const capture=/function captureJob\([\s\S]*?\n\}/.exec(consumerThumbs)?.[0]||'';
  // The fit is taken at the page that last had a camera, then the end of the follow-up itself is rendered.
  assert.match(capture,/while \(!cover && pages\(\)\[framed\]\?\.follows && !pages\(\)\[framed\]\?\.page\.keyed\) framed--;/);
  assert.match(capture,/fitStagePreview\(\);\s*setCursor\('cur', page\.index\);\s*showPage\(page\.index, 1\);/);
});
