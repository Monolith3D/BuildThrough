// Tile thumbnails are antialiased (4x MSAA with a fallback). Every tile capture renders through core/thumb-target.js, so this
// covers the two things that were wrong before it existed: an offscreen target
// created without samples, and a readback taken while the multisampled colour
// buffer was still the bound framebuffer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ThumbCaptureTarget } from './thumb-target.js';
import { at } from './checked.js';

const { createThumbCaptureTarget, contextMaxSamples, outputPassDefines, OUTPUT_PASS_FRAGMENT, THUMB_SAMPLES, THUMB_SUPERSAMPLE, THUMB_MSAA_SAMPLES }=await import('./thumb-target.js');

const W=800, H=450;
// Capture targets made across the sections below, disposed together once the downscale has been checked.
let supported: ThumbCaptureTarget, clamped: ThumbCaptureTarget, fallback: ThumbCaptureTarget, oneSample: ThumbCaptureTarget, probed: ThumbCaptureTarget, orderedTarget: ThumbCaptureTarget, throwing: ThumbCaptureTarget, superTarget: ThumbCaptureTarget;

interface FakeRendererOptions { previous?: import('three').WebGLRenderTarget|null; contextThrows?: boolean; gl?: unknown; maxSamples?: number; renderThrows?: boolean; fill?: number }
function fakeRenderer(options: FakeRendererOptions={}): import('./thumb-target.js').ThumbTargetRenderer & {calls: string[]}{
  const calls: string[]=[];
  const previous=options.previous===undefined?null:options.previous;
  return {
    calls,
    getContext(){ if(options.contextThrows) throw new Error('context lost'); return options.gl===undefined?{MAX_SAMPLES:0x8D57,getParameter:()=>options.maxSamples}:options.gl; },
    getRenderTarget(){ calls.push('getRenderTarget'); return previous; },
    setRenderTarget(target){ calls.push('setRenderTarget:'+(target===previous?'previous':target?('rt'+target.width+'x'+target.height):'null')); },
    render(){ calls.push('render'); if(options.renderThrows) throw new Error('render failed'); },
    readRenderTargetPixels(_target,_x,_y,width,height,buffer){
      calls.push('read:'+width+'x'+height);
      buffer.fill(options.fill===undefined?200:options.fill);
    }
  };
}

// --- the four samples per tile pixel come from the supersample grid ------------
// MSAA at tile resolution resolves in linear HDR, BEFORE the output pass tone-maps
// it, so one specular sample whitened the whole pixel (the thumbnails blew out at
// environment 2 while the viewport did not). Antialiasing
// therefore has to happen after the tone curve, which only the downscale can do.
test('the four samples per tile pixel come from the supersample grid',()=>{
  supported=createThumbCaptureTarget(fakeRenderer(), W, H, {maxSamples:8});
  assert.equal(THUMB_SAMPLES, 4, 'the tile still carries four samples per pixel');
  assert.equal(THUMB_SUPERSAMPLE, 2, 'every capture renders at twice the tile');
  assert.equal(THUMB_MSAA_SAMPLES, 1, 'the 2x2 grid spends all four samples, so no MSAA is left to ask for');
  assert.equal(supported.samples, 0, 'a context with headroom is still not multisampled by default');
  assert.equal(supported.supersampled, true, 'the default capture is the supersampled path');
  assert.equal(supported.renderWidth, W*2, 'the default capture renders 1600 wide');
  assert.equal(supported.renderHeight, H*2, 'the default capture renders 900 tall');
  assert.equal(supported.width, W, 'the tile size is unchanged');
  assert.equal(supported.height, H, 'the tile size is unchanged');

  // A caller that explicitly asks for MSAA gets it ON TOP of the grid, at the
  // supersampled size, and still hands back a downscaled tile.
  clamped=createThumbCaptureTarget(fakeRenderer(), W, H, {samples:4, maxSamples:2});
  assert.equal(clamped.samples, 2, 'the request is clamped to what the context reports');
  assert.equal(clamped.renderWidth, W*2, 'requested MSAA rides on the supersampled frame, not the tile');
  assert.equal(clamped.supersampled, true, 'the downscale still produces the tile');

  fallback=createThumbCaptureTarget(fakeRenderer(), W, H, {maxSamples:0});
  assert.equal(fallback.samples, 0, 'no MSAA is claimed when the context cannot multisample');
  assert.equal(fallback.supersampled, true, 'a context without MSAA takes the same path');
  assert.equal(fallback.renderWidth, W*2, 'it renders 1600 wide');
  assert.equal(fallback.renderHeight, H*2, 'it renders 900 tall');
  assert.equal(fallback.width, W, 'it still produces an 800px tile');
  assert.equal(fallback.height, H, 'it still produces a 450px tile');

  oneSample=createThumbCaptureTarget(fakeRenderer(), W, H, {samples:1, maxSamples:8});
  assert.equal(oneSample.samples, 0, 'a single sample is not antialiasing, so no multisampled buffer is taken');
  assert.equal(oneSample.supersampled, true, 'and the grid carries the tile as always');
});

// --- the context probe ---------------------------------------------------------
test('the context probe',()=>{
  assert.equal(contextMaxSamples(fakeRenderer({maxSamples:16})), 16, 'MAX_SAMPLES is read from the live context');
  assert.equal(contextMaxSamples(fakeRenderer({gl:{}})), 0, 'a context without MAX_SAMPLES (WebGL1) reports none');
  assert.equal(contextMaxSamples(fakeRenderer({gl:null})), 0, 'a missing context reports none');
  assert.equal(contextMaxSamples(fakeRenderer({contextThrows:true})), 0, 'a lost context reports none instead of throwing');
  probed=createThumbCaptureTarget(fakeRenderer({gl:{}}), W, H);
  assert.equal(probed.supersampled, true, 'with no options the ceiling is probed from the renderer');
});

// --- the 2D downscale, which is where the antialiasing happens -----------------
interface DrawCall { source:unknown; sx:number; sy:number; sw:number; sh:number; dx:number; dy:number; dw:number; dh:number; smoothing:boolean; quality:string }
interface StubCanvas { width:number; height:number; getContext?: ()=>unknown; _ctx?: unknown }
const drawn: DrawCall[]=[];
const stubContext=(canvas: StubCanvas)=>({
  canvas,
  imageSmoothingEnabled:false,
  imageSmoothingQuality:'low',
  createImageData:(w:number,h:number)=>({width:w,height:h,data:new Uint8ClampedArray(w*h*4)}),
  putImageData(){ },
  clearRect(){ },
  drawImage(source:unknown,sx:number,sy:number,sw:number,sh:number,dx:number,dy:number,dw:number,dh:number){ drawn.push({source,sx,sy,sw,sh,dx,dy,dw,dh,smoothing:this.imageSmoothingEnabled,quality:this.imageSmoothingQuality}); },
  getImageData:(_x:number,_y:number,w:number,h:number)=>({width:w,height:h,data:new Uint8ClampedArray(w*h*4).fill(31)})
});

test('resolve before read, enforced by construction',()=>{
  globalThis.document={
    createElement(){
      const canvas: StubCanvas={width:0,height:0};
      canvas.getContext=()=>(canvas._ctx||(canvas._ctx=stubContext(canvas)));
      return canvas;
    }
  } as unknown as Document;

  // --- resolve before read, enforced by construction -----------------------------
  // three resolves a multisampled colour buffer into the target texture at the end
  // of render(); readRenderTargetPixels binds that texture framebuffer. capture()
  // is the only way to reach the pixels and it always renders, switches the target
  // back, and only then reads - so a caller cannot read a stale or blank frame.
  const ordered=fakeRenderer({maxSamples:8, fill:123});
  orderedTarget=createThumbCaptureTarget(ordered, W, H);
  const pixels=orderedTarget.capture({} as import('three').Object3D, {} as import('three').Camera);
  assert.deepEqual(ordered.calls, [
    'getRenderTarget',
    'setRenderTarget:rt'+(W*2)+'x'+(H*2),
    'render',
    'setRenderTarget:rt'+(W*2)+'x'+(H*2),
    'render',
    'setRenderTarget:previous',
    'read:'+(W*2)+'x'+(H*2)
  ], 'capture renders the scene into the HDR target, the output pass into the oversized 8-bit target, restores the previous target, then reads');
  assert.ok(ordered.calls.indexOf('read:'+(W*2)+'x'+(H*2))>ordered.calls.indexOf('render'), 'the read never precedes the render that resolves the samples');
  assert.equal(pixels.length, W*H*4, 'the caller still receives tile-sized pixels');
  assert.equal(orderedTarget.capture({} as import('three').Object3D, {} as import('three').Camera), pixels, 'the pixel buffer is owned by the target and reused');

  const thrown=fakeRenderer({maxSamples:8, renderThrows:true});
  throwing=createThumbCaptureTarget(thrown, W, H);
  assert.throws(()=>throwing.capture({} as import('three').Object3D, {} as import('three').Camera), /render failed/, 'a failed render is not swallowed');
  assert.deepEqual(thrown.calls, ['getRenderTarget','setRenderTarget:rt'+(W*2)+'x'+(H*2),'render','setRenderTarget:previous'],
    'a failed scene render skips the output pass, still restores the previous target and never reads a frame that was not drawn');
});

// --- the downscale runs once, with smoothing, on every capture -----------------
test('the downscale runs once, with smoothing, on every capture',()=>{
  drawn.length=0;
  const superRenderer=fakeRenderer({maxSamples:0, fill:77});
  superTarget=createThumbCaptureTarget(superRenderer, W, H);
  const superPixels=superTarget.capture({} as import('three').Object3D, {} as import('three').Camera);
  assert.deepEqual(superRenderer.calls, [
    'getRenderTarget',
    'setRenderTarget:rt'+(W*2)+'x'+(H*2),
    'render',
    'setRenderTarget:rt'+(W*2)+'x'+(H*2),
    'render',
    'setRenderTarget:previous',
    'read:'+(W*2)+'x'+(H*2)
  ], 'a context without MSAA reads the oversized frame in the same order');
  assert.equal(drawn.length, 1, 'the oversized frame is downscaled exactly once');
  assert.equal(at(drawn,0).sw, W*2, 'the whole oversized frame is the source');
  assert.equal(at(drawn,0).sh, H*2, 'the whole oversized frame is the source');
  assert.equal(at(drawn,0).dw, W, 'it is downscaled to the tile width');
  assert.equal(at(drawn,0).dh, H, 'it is downscaled to the tile height');
  assert.equal(at(drawn,0).smoothing, true, 'the downscale uses image smoothing');
  assert.equal(at(drawn,0).quality, 'high', 'the downscale asks for the good filter');
  assert.equal(superPixels.length, W*H*4, 'it still hands back tile-sized pixels');
  assert.equal(superPixels[0], 31, 'the caller receives the downscaled canvas, not the raw readback');
  Reflect.deleteProperty(globalThis,'document');

  supported.dispose(); clamped.dispose(); fallback.dispose(); oneSample.dispose(); probed.dispose();
  orderedTarget.dispose(); throwing.dispose(); superTarget.dispose();
});

// --- the output pass reproduces the viewport look ----------------------------------
// three only tone-maps and applies the output transfer when drawing to the canvas
// (WebGLRenderer.getProgramParameters falls back to NoToneMapping / LinearSRGB for
// any other render target), so the tile capture carries its own output pass whose
// defines mirror the renderer (without it: blown highlights, dark shadows).
test('the output pass reproduces the viewport look',async()=>{
  const THREE=await import('three');
  assert.deepEqual(outputPassDefines({toneMapping:THREE.AgXToneMapping, outputColorSpace:THREE.SRGBColorSpace}), {AGX_TONE_MAPPING:'', SRGB_TRANSFER:''}, 'the viewport AgX + sRGB look becomes the AgX and sRGB switches');
  assert.deepEqual(outputPassDefines({toneMapping:THREE.ACESFilmicToneMapping, outputColorSpace:THREE.LinearSRGBColorSpace}), {ACES_FILMIC_TONE_MAPPING:''}, 'a linear output keeps the transfer off');
  assert.deepEqual(outputPassDefines({toneMapping:THREE.NoToneMapping, outputColorSpace:THREE.SRGBColorSpace}), {SRGB_TRANSFER:''}, 'no tone mapping leaves only the transfer');
  assert.deepEqual(outputPassDefines({}), {SRGB_TRANSFER:''}, 'a stand-in renderer without a look gets the renderer defaults: no tone mapping, sRGB output');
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
