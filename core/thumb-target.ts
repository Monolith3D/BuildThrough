import * as THREE from 'three';
import { must } from './checked.js';

export const THUMB_SAMPLES = 4;
export const THUMB_SUPERSAMPLE = 2;
export const THUMB_MSAA_SAMPLES = Math.floor(THUMB_SAMPLES / (THUMB_SUPERSAMPLE * THUMB_SUPERSAMPLE));

export interface ThumbTargetRenderer {
  getContext(): unknown;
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
  readonly samples: number;
  readonly renderWidth: number;
  readonly renderHeight: number;
  readonly supersampled: boolean;
  capture(scene: THREE.Object3D, camera: THREE.Camera): Uint8Array;
  dispose(): void;
}

export function contextMaxSamples(renderer: ThumbTargetRenderer): number {
  try {
    const gl = renderer.getContext() as { MAX_SAMPLES?: number; getParameter?: (name: number) => unknown } | null;
    const max = gl && typeof gl.getParameter === 'function' && typeof gl.MAX_SAMPLES === 'number' ? Number(gl.getParameter(gl.MAX_SAMPLES)) : 0;
    return Number.isFinite(max) && max > 0 ? Math.floor(max) : 0;
  } catch (_) { return 0; }
}

const TONE_MAPPING_DEFINE: Record<number, string> = {
  [THREE.LinearToneMapping]: 'LINEAR_TONE_MAPPING', [THREE.ReinhardToneMapping]: 'REINHARD_TONE_MAPPING',
  [THREE.CineonToneMapping]: 'CINEON_TONE_MAPPING', [THREE.ACESFilmicToneMapping]: 'ACES_FILMIC_TONE_MAPPING',
  [THREE.AgXToneMapping]: 'AGX_TONE_MAPPING', [THREE.NeutralToneMapping]: 'NEUTRAL_TONE_MAPPING',
};

export function outputPassDefines(renderer: Pick<ThumbTargetRenderer, 'toneMapping' | 'outputColorSpace'>): Record<string, string> {
  const defines: Record<string, string> = {};
  const define = TONE_MAPPING_DEFINE[(renderer.toneMapping ?? THREE.NoToneMapping) as number];
  if (define) defines[define] = '';
  if ((renderer.outputColorSpace ?? THREE.SRGBColorSpace) === THREE.SRGBColorSpace) defines.SRGB_TRANSFER = '';
  return defines;
}

const OUTPUT_VERTEX = 'varying vec2 vUv;\nvoid main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }';
export const OUTPUT_PASS_FRAGMENT = `uniform sampler2D tDiffuse;
varying vec2 vUv;
#include <tonemapping_pars_fragment>
void main(){
  vec4 color=texture2D(tDiffuse,vUv);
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

export function createThumbCaptureTarget(renderer: ThumbTargetRenderer, width: number, height: number, options: { samples?: number; maxSamples?: number | null } = {}): ThumbCaptureTarget {
  const requested = options.samples == null ? THUMB_MSAA_SAMPLES : Math.floor(options.samples);
  const ceiling = options.maxSamples == null ? contextMaxSamples(renderer) : Math.floor(Number(options.maxSamples) || 0);
  let samples = requested >= 2 && ceiling >= 2 ? Math.min(requested, ceiling) : 0;
  const renderWidth = width * THUMB_SUPERSAMPLE, renderHeight = height * THUMB_SUPERSAMPLE;
  let multisampled = samples > 0 ? new THREE.WebGLRenderTarget(renderWidth, renderHeight, { samples, depthBuffer: true, type: THREE.HalfFloatType }) : null;
  if (multisampled && multisampled.samples !== samples) {
    multisampled.dispose();
    multisampled = null;
    samples = 0;
  }
  const sceneTarget = multisampled || new THREE.WebGLRenderTarget(renderWidth, renderHeight, { depthBuffer: true, type: THREE.HalfFloatType });
  const outputTarget = new THREE.WebGLRenderTarget(renderWidth, renderHeight, { depthBuffer: false });
  const outputMaterial = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: sceneTarget.texture }, toneMappingExposure: { value: 1 } },
    vertexShader: OUTPUT_VERTEX, fragmentShader: OUTPUT_PASS_FRAGMENT, defines: outputPassDefines(renderer),
    depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
  });
  const outputQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), outputMaterial);
  const outputCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  outputQuad.frustumCulled = false;
  let lastDefines = JSON.stringify(outputMaterial.defines);
  let sourceCtx: CanvasRenderingContext2D | null = null;
  let tileCtx: CanvasRenderingContext2D | null = null;
  const raw = new Uint8Array(renderWidth * renderHeight * 4);
  const supersampled = renderWidth > width || renderHeight > height;
  const tile = supersampled ? new Uint8Array(width * height * 4) : raw;

  function downscale(): Uint8Array {
    if (!sourceCtx || !tileCtx) {
      const mk = (w: number, h: number) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c.getContext('2d');
      };
      sourceCtx = mk(renderWidth, renderHeight);
      tileCtx = mk(width, height);
      if (!sourceCtx || !tileCtx) throw new Error('thumbnail downscale canvas is unavailable');
    }
    const frame = sourceCtx.createImageData(renderWidth, renderHeight);
    frame.data.set(raw);
    sourceCtx.putImageData(frame, 0, 0);
    tileCtx.clearRect(0, 0, width, height);
    tileCtx.imageSmoothingEnabled = true;
    tileCtx.imageSmoothingQuality = 'high';
    tileCtx.drawImage(sourceCtx.canvas, 0, 0, renderWidth, renderHeight, 0, 0, width, height);
    tile.set(tileCtx.getImageData(0, 0, width, height).data);
    return tile;
  }

  return {
    width, height, samples, renderWidth, renderHeight, supersampled,
    capture(scene, camera) {
      const previous = renderer.getRenderTarget();
      const defines = outputPassDefines(renderer);
      const signature = JSON.stringify(defines);
      if (signature !== lastDefines) {
        for (const key of Object.keys(outputMaterial.defines)) delete outputMaterial.defines[key];
        Object.assign(outputMaterial.defines, defines);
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
      renderer.readRenderTargetPixels(outputTarget, 0, 0, renderWidth, renderHeight, raw);
      return supersampled ? downscale() : raw;
    },
    dispose() {
      sceneTarget.dispose();
      outputTarget.dispose();
      outputMaterial.dispose();
      outputQuad.geometry.dispose();
    },
  };
}
