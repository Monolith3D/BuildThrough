import * as THREE from 'three';
import { must } from './checked.js';

export const THUMB_SUPERSAMPLE = 2;

export interface ThumbTargetRenderer {
  getRenderTarget(): THREE.WebGLRenderTarget | null;
  setRenderTarget(target: THREE.WebGLRenderTarget | null): void;
  render(scene: THREE.Object3D, camera: THREE.Camera): void;
  readRenderTargetPixels(target: THREE.WebGLRenderTarget, x: number, y: number, width: number, height: number, buffer: Uint8Array): void;
  toneMapping?: THREE.ToneMapping;
  toneMappingExposure?: number;
  outputColorSpace?: string;
}
export interface ThumbCaptureTarget {
  readonly width: number;
  readonly height: number;
  capture(scene: THREE.Object3D, camera: THREE.Camera): Uint8Array;
  dispose(): void;
}

const TONE_MAPPING_DEFINE: Record<number, string> = {
  [THREE.LinearToneMapping]: 'LINEAR_TONE_MAPPING', [THREE.ReinhardToneMapping]: 'REINHARD_TONE_MAPPING',
  [THREE.CineonToneMapping]: 'CINEON_TONE_MAPPING', [THREE.ACESFilmicToneMapping]: 'ACES_FILMIC_TONE_MAPPING',
  [THREE.AgXToneMapping]: 'AGX_TONE_MAPPING', [THREE.NeutralToneMapping]: 'NEUTRAL_TONE_MAPPING',
};

export function outputPassDefines(renderer: Pick<ThumbTargetRenderer, 'toneMapping' | 'outputColorSpace'>): Record<string, string> {
  const defines: Record<string, string> = { SUPERSAMPLE: String(THUMB_SUPERSAMPLE) };
  const define = TONE_MAPPING_DEFINE[(renderer.toneMapping ?? THREE.NoToneMapping) as number];
  if (define) defines[define] = '';
  if ((renderer.outputColorSpace ?? THREE.SRGBColorSpace) === THREE.SRGBColorSpace) defines.SRGB_TRANSFER = '';
  return defines;
}

const OUTPUT_VERTEX = 'varying vec2 vUv;\nvoid main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }';
export const OUTPUT_PASS_FRAGMENT = `uniform sampler2D tDiffuse;
uniform vec2 sampleStep;
varying vec2 vUv;
#include <tonemapping_pars_fragment>
vec4 shownColor(vec2 at){
  vec4 color=texture2D(tDiffuse,at);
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
  return clamp(color,0.0,1.0);
}
void main(){
  vec4 sum=vec4(0.0);
  for(int y=0;y<SUPERSAMPLE;y++) for(int x=0;x<SUPERSAMPLE;x++){
    vec4 color=shownColor(vUv+(vec2(float(x),float(y))-0.5*float(SUPERSAMPLE-1))*sampleStep);
    sum+=vec4(color.rgb*color.a,color.a);
  }
  gl_FragColor=vec4(sum.a>0.0?sum.rgb/sum.a:sum.rgb,sum.a/float(SUPERSAMPLE*SUPERSAMPLE));
}`;

export function createThumbCaptureTarget(renderer: ThumbTargetRenderer, width: number, height: number): ThumbCaptureTarget {
  const wide = width * THUMB_SUPERSAMPLE, tall = height * THUMB_SUPERSAMPLE;
  const sceneTarget = new THREE.WebGLRenderTarget(wide, tall, { type: THREE.HalfFloatType }), outputTarget = new THREE.WebGLRenderTarget(width, height, { depthBuffer: false });
  const outputMaterial = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: sceneTarget.texture }, sampleStep: { value: new THREE.Vector2(1 / wide, 1 / tall) }, toneMappingExposure: { value: 1 } },
    vertexShader: OUTPUT_VERTEX, fragmentShader: OUTPUT_PASS_FRAGMENT, defines: outputPassDefines(renderer),
    depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
  });
  const outputQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), outputMaterial), outputCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  outputQuad.frustumCulled = false;
  let lastDefines = JSON.stringify(outputMaterial.defines);
  const pixels = new Uint8Array(width * height * 4);
  return {
    width, height,
    capture(scene, camera) {
      const previous = renderer.getRenderTarget(), defines = outputPassDefines(renderer), signature = JSON.stringify(defines);
      if (signature !== lastDefines) {
        outputMaterial.defines = defines;
        outputMaterial.needsUpdate = true;
        lastDefines = signature;
      }
      must(outputMaterial.uniforms.toneMappingExposure, 'toneMappingExposure uniform').value = Number.isFinite(renderer.toneMappingExposure) ? Number(renderer.toneMappingExposure) : 1;
      renderer.setRenderTarget(sceneTarget);
      try {
        renderer.render(scene, camera);
        renderer.setRenderTarget(outputTarget);
        renderer.render(outputQuad, outputCamera);
      }
      finally { renderer.setRenderTarget(previous); }
      renderer.readRenderTargetPixels(outputTarget, 0, 0, width, height, pixels);
      return pixels;
    },
    dispose() {
      sceneTarget.dispose();
      outputTarget.dispose();
      outputMaterial.dispose();
      outputQuad.geometry.dispose();
    },
  };
}
