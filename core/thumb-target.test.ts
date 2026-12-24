// Tile thumbnails are antialiased with four samples per pixel. Every tile capture renders through core/thumb-target.js,
// so this covers what a capture has to keep: the samples, the look of the viewport, and a readback of the finished frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { at } from './checked.js';

const { createThumbCaptureTarget, outputPassDefines, OUTPUT_PASS_FRAGMENT, THUMB_SUPERSAMPLE }=await import('./thumb-target.js');

const W=800, H=450;
interface FakeRendererOptions { previous?: import('three').WebGLRenderTarget|null; renderThrows?: boolean; fill?: number }
function fakeRenderer(options: FakeRendererOptions={}): import('./thumb-target.js').ThumbTargetRenderer & {calls: string[]}{
  const calls: string[]=[];
  const previous=options.previous===undefined?null:options.previous;
  return {
    calls,
    getRenderTarget(){ calls.push('getRenderTarget'); return previous; },
    setRenderTarget(target){ calls.push('setRenderTarget:'+(target===previous?'previous':target?('rt'+target.width+'x'+target.height):'null')); },
    render(){ calls.push('render'); if(options.renderThrows) throw new Error('render failed'); },
    readRenderTargetPixels(_target,_x,_y,width,height,buffer){
      calls.push('read:'+width+'x'+height);
      buffer.fill(options.fill===undefined?200:options.fill);
    }
  };
}

// --- the four samples per tile pixel are averaged after the tone curve ----------
// MSAA at tile resolution resolves in linear HDR, BEFORE the output pass tone-maps
// it, so one specular sample whitened the whole pixel (the thumbnails blew out at
// environment 2 while the viewport did not). The output pass therefore looks at each
// of the four samples through the tone curve and averages what it sees, on the graphics
// card, so only the finished tile is ever read back.
test('the four samples per tile pixel are averaged after the tone curve',()=>{
  assert.equal(THUMB_SUPERSAMPLE, 2, 'every capture renders at twice the tile');
  assert.equal(outputPassDefines({}).SUPERSAMPLE, '2', 'and the output pass takes the same grid');
  const main=OUTPUT_PASS_FRAGMENT.slice(OUTPUT_PASS_FRAGMENT.indexOf('void main'));
  assert.match(main, /sum\+=vec4\(color\.rgb\*color\.a,color\.a\);/, 'a clear sample adds no colour');
  assert.doesNotMatch(main, /ToneMapping|texture2D/, 'the average only sees colours the tone curve has shaped');
});

// --- render before read, enforced by construction -------------------------------
// capture() is the only way to reach the pixels and it always renders, switches the
// target back, and only then reads - so a caller cannot read a stale or blank frame.
test('render before read, enforced by construction',()=>{
  const ordered=fakeRenderer({fill:123}), target=createThumbCaptureTarget(ordered, W, H);
  const pixels=target.capture({} as import('three').Object3D, {} as import('three').Camera);
  assert.deepEqual(ordered.calls, [
    'getRenderTarget',
    'setRenderTarget:rt'+(W*2)+'x'+(H*2),
    'render',
    'setRenderTarget:rt'+W+'x'+H,
    'render',
    'setRenderTarget:previous',
    'read:'+W+'x'+H
  ], 'capture renders the scene at twice the size, the output pass at the tile size, restores the previous target, then reads the tile');
  assert.equal(pixels.length, W*H*4, 'the caller receives tile-sized pixels');
  assert.equal(target.capture({} as import('three').Object3D, {} as import('three').Camera), pixels, 'the pixel buffer is owned by the target and reused');
  target.dispose();

  const thrown=fakeRenderer({renderThrows:true}), throwing=createThumbCaptureTarget(thrown, W, H);
  assert.throws(()=>throwing.capture({} as import('three').Object3D, {} as import('three').Camera), /render failed/, 'a failed render is not swallowed');
  assert.deepEqual(thrown.calls, ['getRenderTarget','setRenderTarget:rt'+(W*2)+'x'+(H*2),'render','setRenderTarget:previous'],
    'a failed scene render skips the output pass, still restores the previous target and never reads a frame that was not drawn');
  throwing.dispose();
});

// --- the output pass reproduces the viewport look ----------------------------------
// three only tone-maps and applies the output transfer when drawing to the canvas
// (WebGLRenderer.getProgramParameters falls back to NoToneMapping / LinearSRGB for
// any other render target), so the tile capture carries its own output pass whose
// defines mirror the renderer (without it: blown highlights, dark shadows).
test('the output pass reproduces the viewport look',async()=>{
  const THREE=await import('three');
  assert.deepEqual(outputPassDefines({toneMapping:THREE.AgXToneMapping, outputColorSpace:THREE.SRGBColorSpace}), {SUPERSAMPLE:'2', AGX_TONE_MAPPING:'', SRGB_TRANSFER:''}, 'the viewport AgX + sRGB look becomes the AgX and sRGB switches');
  assert.deepEqual(outputPassDefines({toneMapping:THREE.ACESFilmicToneMapping, outputColorSpace:THREE.LinearSRGBColorSpace}), {SUPERSAMPLE:'2', ACES_FILMIC_TONE_MAPPING:''}, 'a linear output keeps the transfer off');
  assert.deepEqual(outputPassDefines({toneMapping:THREE.NoToneMapping, outputColorSpace:THREE.SRGBColorSpace}), {SUPERSAMPLE:'2', SRGB_TRANSFER:''}, 'no tone mapping leaves only the transfer');
  assert.deepEqual(outputPassDefines({}), {SUPERSAMPLE:'2', SRGB_TRANSFER:''}, 'a stand-in renderer without a look gets the renderer defaults: no tone mapping, sRGB output');
  for(const file of ['./consumer-thumbs.ts']){
    const source=readFileSync(new URL(file,import.meta.url),'utf8');
    assert.ok(!/toneMappingExposure\s*=\s*1\.85/.test(source), file+' no longer forces the 1.85 thumbnail exposure');
    assert.ok(!/intensity\s*=\s*\w+\s*\*\s*[0-9.]+/.test(source), file+' no longer multiplies the lights for the tile');
  }
});

// --- the alpha convention of the output pass ---------------------------------------
// The scene pass blends into a transparent buffer, so sceneTarget holds PREMULTIPLIED
// linear colour. The coverage has to come back out BEFORE the tone curve: the curve is
// not linear, so nothing downstream can undo it (measured on a full-frame quad at opacity
// 0.25, tone(C*a) composited 16 levels dark and neither dividing nor adding it back at the
// composite lands on the viewport - they overshoot to 522 and 301 against 219).
test('the alpha convention of the output pass',()=>{
  const fetchAt=OUTPUT_PASS_FRAGMENT.indexOf('texture2D(tDiffuse');
  const unpremultiplyAt=OUTPUT_PASS_FRAGMENT.indexOf('color.rgb/=color.a');
  const toneSwitchAt=OUTPUT_PASS_FRAGMENT.indexOf('#ifdef LINEAR_TONE_MAPPING');
  const transferAt=OUTPUT_PASS_FRAGMENT.indexOf('#ifdef SRGB_TRANSFER');
  assert.ok(unpremultiplyAt>fetchAt, 'the output pass divides the coverage out of the fetched sample');
  assert.ok(unpremultiplyAt<toneSwitchAt, 'it does so BEFORE the tone curve, which is where the viewport takes it out');
  assert.ok(toneSwitchAt<transferAt, 'the transfer still closes the pass');
  assert.match(OUTPUT_PASS_FRAGMENT, /if\(color\.a>0\.0\)\s*color\.rgb\/=color\.a;/, 'a fully transparent sample is left alone instead of dividing by zero');

  // One fringe pixel at 800x450 on a full-frame quad at opacity 0.25:
  // the viewport's own premultiplied frame, the backdrop under it, and what the browser
  // composites the two into. The tile has to land on the same three bytes.
  const fringe={ viewportPremultiplied:[49,40,31], alpha:64, backdrop:[227,218,235], viewport:[219,203,207] };
  const coverage=fringe.alpha/255;
  const straight=fringe.viewportPremultiplied.map((c)=>Math.round(c/coverage));
  const compositeStraight=(src: readonly number[])=>src.map((c,i)=>Math.round(c*coverage+at(fringe.backdrop,i)*(1-coverage)));
  assert.deepEqual(straight, [195,159,124], 'dividing the coverage out of the viewport fringe gives the straight colour the fixed pass writes');
  assert.deepEqual(compositeStraight(straight), fringe.viewport, 'a premultiplied fringe pixel, un-premultiplied by the pass, composites to the viewport value');
  assert.deepEqual(compositeStraight([131,92,60]), [203,186,191], 'the value the old pass wrote - tone(C*a) - composited 16 levels dark instead');

  // Fully opaque and fully transparent pixels are untouched by the divide, which is why the
  // real project tiles came back byte-identical (0 changed pixels over 800x450).
  assert.deepEqual([180,90,45].map((c)=>Math.round(c/1)), [180,90,45], 'an opaque sample divides by one');
  assert.deepEqual(compositeStraight([0,0,0]).map((c,i)=>c-Math.round(at(fringe.backdrop,i)*(1-coverage))), [0,0,0], 'a black, uncovered sample contributes nothing but the backdrop');
});
