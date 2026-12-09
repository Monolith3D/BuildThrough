import { test } from 'node:test';
import assert from 'node:assert/strict';
import { highlightBlend, highlightLightness } from './part-highlight.js';
import type { HighlightRGB } from './part-highlight.js';
import { at } from './checked.js';

// The playback highlight used to be purely additive emissive, which reads on black ABS and disappears
// on aluminium or stainless: the purple pulsing highlight did not come across on lighter parts. The
// blend below is the fix: the same dark
// purple also REPLACES the albedo in proportion to the pulse.
const PURPLE: HighlightRGB=[0.069,0.0138,0.163];   // the dark purple selEmissive() derives from --accent, in linear space

function close(actual:readonly number[], expected:readonly number[], what:string){
  assert.equal(actual.length, expected.length, what+' has three channels');
  actual.forEach((v,i)=>{ const want=at(expected,i); assert.ok(Math.abs(v-want)<1e-12, what+' channel '+i+': '+v+' != '+want); });
}

test('an unhighlighted part keeps its own colour', () => {
  // k = 0 is "not highlighted": the part keeps its own colour and glows not at all.
  const off=highlightBlend([0.58,0.58,0.58], PURPLE, 0);
  close(off.color,[0.58,0.58,0.58],'an unhighlighted part keeps its base albedo');
  close(off.emissive,[0,0,0],'an unhighlighted part has no glow');
});

test('a fully pulsed part is the purple', () => {
  // k = 1 is the top of the pulse: the part IS the purple, and glows the same purple.
  const full=highlightBlend([0.58,0.58,0.58], PURPLE, 1);
  close(full.color,PURPLE,'a fully pulsed part is painted the purple whatever it is made of');
  close(full.emissive,PURPLE,'a fully pulsed part glows the full purple, as it always did');
});

test('the mid-pulse is the midpoint', () => {
  // The blend is a plain lerp, so the mid-pulse is the midpoint.
  const half=highlightBlend([0.58,0.58,0.58], PURPLE, 0.5);
  close(half.color,[(0.58+PURPLE[0])/2,(0.58+PURPLE[1])/2,(0.58+PURPLE[2])/2],'mid-pulse colour is the midpoint');
  close(half.emissive,[PURPLE[0]/2,PURPLE[1]/2,PURPLE[2]/2],'mid-pulse glow is half the purple');
});

test('a light part visibly moves into the purple', () => {
  // The defect itself: satin aluminium (0.58 grey) must visibly MOVE, not just gain a glow it swamps.
  const light=highlightBlend([0.58,0.58,0.58], PURPLE, 0.5);
  light.color.forEach((v,i)=>assert.ok(v<0.58,'a light part darkens into the purple on channel '+i+' (got '+v+')'));
});

test('a dark part barely moves', () => {
  // A dark part barely moves - its albedo already sits below the purple - so today's look is preserved.
  const dark=highlightBlend([0.04,0.04,0.04], PURPLE, 1);
  close(dark.color,PURPLE,'a dark ABS part lands on the same purple at the top of the pulse');
  const darkHalf=highlightBlend([0.04,0.04,0.04], PURPLE, 0.5);
  assert.ok(Math.abs(darkHalf.color[0]-0.04)<0.02,'a dark part shifts far less than a light one');
});

test('out-of-range pulses clamp', () => {
  // Out-of-range pulses clamp instead of overshooting into a non-colour.
  close(highlightBlend([0.58,0.58,0.58], PURPLE, -1).color,[0.58,0.58,0.58],'a negative pulse restores the part');
  close(highlightBlend([0.58,0.58,0.58], PURPLE, 2).color,PURPLE,'a pulse above 1 clamps to the purple');
});

test('the blend never mutates its inputs', () => {
  // The blend never mutates its inputs: the caller keeps one scratch triple per frame.
  const base: HighlightRGB=[0.58,0.58,0.58];
  highlightBlend(base, PURPLE, 0.7);
  close(base,[0.58,0.58,0.58],'the base triple is left untouched');
});

test('an accent with no colour brightens a part of any finish instead of darkening it', () => {
  assert.equal(highlightLightness(0.56), 0.28, 'a coloured accent keeps its dark highlight');
  const l=highlightLightness(0), grey=((l+0.055)/1.055)**2.4;   // the grey selEmissive() derives, in linear space
  for(const base of [0.04,0.58]){
    const full=highlightBlend([base,base,base], [grey,grey,grey], 1);
    assert.ok(at(full.color,0)+at(full.emissive,0)>base+0.3, 'a '+base+' part brightens at the top of the pulse');
  }
});
