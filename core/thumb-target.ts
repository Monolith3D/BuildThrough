import * as THREE from 'three';
import { must } from './checked.js';

export const THUMB_SAMPLES=4;
export const THUMB_SUPERSAMPLE=2;
const SUPERSAMPLE_SAMPLES=THUMB_SUPERSAMPLE*THUMB_SUPERSAMPLE;
export const THUMB_MSAA_SAMPLES=Math.floor(THUMB_SAMPLES/SUPERSAMPLE_SAMPLES);

interface ThumbTargetOptions {
  samples?:number;
  maxSamples?:number|null;
}

export interface ThumbTargetRenderer {
  getContext():unknown;
  getRenderTarget():THREE.WebGLRenderTarget|null;
  setRenderTarget(target:THREE.WebGLRenderTarget|null):void;
  render(scene:THREE.Object3D, camera:THREE.Camera):void;
  readRenderTargetPixels(target:THREE.WebGLRenderTarget, x:number, y:number, width:number, height:number, buffer:Uint8Array):void;
  toneMapping?:THREE.ToneMapping;
  toneMappingExposure?:number;
  outputColorSpace?:string;
}

export interface ThumbCaptureTarget {
  readonly width:number;
  readonly height:number;
  readonly samples:number;
  readonly renderWidth:number;
  readonly renderHeight:number;
  readonly supersampled:boolean;
  capture(scene:THREE.Object3D, camera:THREE.Camera):Uint8Array;
  dispose():void;
}

export function contextMaxSamples(renderer:ThumbTargetRenderer):number{
  try{
    const gl=renderer.getContext() as {MAX_SAMPLES?:number;getParameter?:(name:number)=>unknown}|null;
    if(!gl||typeof gl.getParameter!=='function'||typeof gl.MAX_SAMPLES!=='number') return 0;
    const max=Number(gl.getParameter(gl.MAX_SAMPLES));
    return Number.isFinite(max)&&max>0?Math.floor(max):0;
  }catch(_){
    return 0;
  }
}

const TONE_MAPPING_DEFINE:Record<number,string>={
  [THREE.LinearToneMapping]:'LINEAR_TONE_MAPPING',
  [THREE.ReinhardToneMapping]:'REINHARD_TONE_MAPPING',
  [THREE.CineonToneMapping]:'CINEON_TONE_MAPPING',
  [THREE.ACESFilmicToneMapping]:'ACES_FILMIC_TONE_MAPPING',
  [THREE.AgXToneMapping]:'AGX_TONE_MAPPING',
  [THREE.NeutralToneMapping]:'NEUTRAL_TONE_MAPPING',
};

export function outputPassDefines(renderer:Pick<ThumbTargetRenderer,'toneMapping'|'outputColorSpace'>):Record<string,string>{
  const defines:Record<string,string>={};
  const toneMapping=renderer.toneMapping==null?THREE.NoToneMapping:renderer.toneMapping;
  const define=TONE_MAPPING_DEFINE[toneMapping as number];
  if(define) defines[define]='';
  const colorSpace=renderer.outputColorSpace==null?THREE.SRGBColorSpace:renderer.outputColorSpace;
  if(colorSpace===THREE.SRGBColorSpace) defines.SRGB_TRANSFER='';
  return defines;
}

const OUTPUT_VERTEX=`varying vec2 vUv;
void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }`;
export const OUTPUT_PASS_FRAGMENT=`uniform sampler2D tDiffuse;
varying vec2 vUv;
#include <tonemapping_pars_fragment>
void main(){
  vec4 color=texture2D(tDiffuse,vUv);
  // The scene pass blended into a transparent buffer, so rgb arrives premultiplied
  // by coverage. Divide it out here - before the curve, exactly where the viewport
  // takes it out - and emit straight alpha for the downscale and the composite.
  if(color.a>0.0) color.rgb/=color.a;
  #ifdef LINEAR_TONE_MAPPING
    color.rgb=LinearToneMapping(color.rgb);
  #elif defined(REINHARD_TONE_MAPPING)
    color.rgb=ReinhardToneMapping(color.rgb);
  #elif defined(CINEON_TONE_MAPPING)
    color.rgb=OptimizedCineonToneMapping(color.rgb);
  #elif defined(ACES_FILMIC_TONE_MAPPING)
    color.rgb=ACESFilmicToneMapping(color.rgb);
  #elif defined(AGX_TONE_MAPPING)
    color.rgb=AgXToneMapping(color.rgb);
  #elif defined(NEUTRAL_TONE_MAPPING)
    color.rgb=NeutralToneMapping(color.rgb);
  #endif
  #ifdef SRGB_TRANSFER
    color=sRGBTransferOETF(color);
  #endif
  gl_FragColor=color;
}`;

export function createThumbCaptureTarget(renderer:ThumbTargetRenderer, width:number, height:number, options:ThumbTargetOptions={}):ThumbCaptureTarget{
  const requested=options.samples==null?THUMB_MSAA_SAMPLES:Math.floor(options.samples);
  const ceiling=options.maxSamples==null?contextMaxSamples(renderer):Math.floor(Number(options.maxSamples)||0);
  let samples=requested>=2&&ceiling>=2?Math.min(requested,ceiling):0;

  const renderWidth=width*THUMB_SUPERSAMPLE;
  const renderHeight=height*THUMB_SUPERSAMPLE;

  let multisampled=samples>0
    ?new THREE.WebGLRenderTarget(renderWidth, renderHeight, {samples, depthBuffer:true, type:THREE.HalfFloatType})
    :null;
  if(multisampled&&multisampled.samples!==samples){ multisampled.dispose(); multisampled=null; samples=0; }

  const sceneTarget=multisampled||new THREE.WebGLRenderTarget(renderWidth, renderHeight, {depthBuffer:true, type:THREE.HalfFloatType});
  const outputTarget=new THREE.WebGLRenderTarget(renderWidth, renderHeight, {depthBuffer:false});

  const outputMaterial=new THREE.ShaderMaterial({
    uniforms:{tDiffuse:{value:sceneTarget.texture}, toneMappingExposure:{value:1}},
    vertexShader:OUTPUT_VERTEX,
    fragmentShader:OUTPUT_PASS_FRAGMENT,
    defines:outputPassDefines(renderer),
    depthTest:false, depthWrite:false, blending:THREE.NoBlending, toneMapped:false,
  });
  const outputQuad=new THREE.Mesh(new THREE.PlaneGeometry(2,2), outputMaterial);
  outputQuad.frustumCulled=false;
  const outputCamera=new THREE.OrthographicCamera(-1,1,1,-1,0,1);

  let lastDefines=JSON.stringify(outputMaterial.defines);
  const raw=new Uint8Array(renderWidth*renderHeight*4);
  const supersampled=renderWidth>width||renderHeight>height;
  const tile=supersampled?new Uint8Array(width*height*4):raw;
  let sourceCtx:CanvasRenderingContext2D|null=null;
  let tileCtx:CanvasRenderingContext2D|null=null;

  function downscaleContexts(){
    if(sourceCtx&&tileCtx) return {sourceCtx,tileCtx};
    const source=document.createElement('canvas'); source.width=renderWidth; source.height=renderHeight;
    const small=document.createElement('canvas'); small.width=width; small.height=height;
    sourceCtx=source.getContext('2d');
    tileCtx=small.getContext('2d');
    if(!sourceCtx||!tileCtx) throw new Error('thumbnail downscale canvas is unavailable');
    return {sourceCtx,tileCtx};
  }

  function downscale():Uint8Array{
    const ctx=downscaleContexts();
    const frame=ctx.sourceCtx.createImageData(renderWidth, renderHeight);
    frame.data.set(raw);
    ctx.sourceCtx.putImageData(frame, 0, 0);
    ctx.tileCtx.clearRect(0, 0, width, height);
    ctx.tileCtx.imageSmoothingEnabled=true;
    ctx.tileCtx.imageSmoothingQuality='high';
    ctx.tileCtx.drawImage(ctx.sourceCtx.canvas, 0, 0, renderWidth, renderHeight, 0, 0, width, height);
    tile.set(ctx.tileCtx.getImageData(0, 0, width, height).data);
    return tile;
  }

  return {
    width, height, samples, renderWidth, renderHeight, supersampled,
    capture(scene:THREE.Object3D, camera:THREE.Camera):Uint8Array{
      const previous=renderer.getRenderTarget();
      const defines=outputPassDefines(renderer), signature=JSON.stringify(defines);
      if(signature!==lastDefines){
        for(const key of Object.keys(outputMaterial.defines)) delete outputMaterial.defines[key];
        Object.assign(outputMaterial.defines, defines);
        outputMaterial.needsUpdate=true;
        lastDefines=signature;
      }
      must(outputMaterial.uniforms.toneMappingExposure,'toneMappingExposure uniform').value=Number.isFinite(renderer.toneMappingExposure)?Number(renderer.toneMappingExposure):1;
      renderer.setRenderTarget(sceneTarget);
      try{
        renderer.render(scene, camera);
        renderer.setRenderTarget(outputTarget);
        renderer.render(outputQuad, outputCamera);
      } finally {
        renderer.setRenderTarget(previous);
      }
      renderer.readRenderTargetPixels(outputTarget, 0, 0, renderWidth, renderHeight, raw);
      return supersampled?downscale():raw;
    },
    dispose(){ sceneTarget.dispose(); outputTarget.dispose(); outputMaterial.dispose(); outputQuad.geometry.dispose(); }
  };
}
