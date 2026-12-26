import * as THREE from 'three';

export interface Arriving { parts: readonly THREE.Object3D[]; share: number }
export type FadeRenderer = Pick<THREE.WebGLRenderer, 'autoClear' | 'copyFramebufferToTexture' | 'domElement' | 'render'>;

const before = { value: null as THREE.FramebufferTexture | null }, eye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const picture = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
  uniforms: { before }, depthTest: false, depthWrite: false, toneMapped: false,
  transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.ConstantAlphaFactor, blendDst: THREE.OneMinusConstantAlphaFactor,
  vertexShader: 'varying vec2 at; void main(){ at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: 'uniform sampler2D before; varying vec2 at; void main(){ gl_FragColor = texture2D(before, at); }',
}));
picture.frustumCulled = false;
let size = [0, 0];

export function drawArriving(renderer: FadeRenderer, scene: THREE.Scene, camera: THREE.Camera, { parts, share }: Arriving): void {
  const { width, height } = renderer.domElement, { autoClear } = renderer, show = (visible: boolean): void => { for (const part of parts) part.visible = visible; };
  if (!before.value || size.join() !== [width, height].join()) {
    before.value?.dispose();
    before.value = new THREE.FramebufferTexture(width, height);
    size = [width, height];
  }
  show(false);
  renderer.render(scene, camera);
  renderer.copyFramebufferToTexture(before.value);
  show(true);
  renderer.render(scene, camera);
  picture.material.blendAlpha = 1 - share;
  renderer.autoClear = false;
  renderer.render(picture, eye);
  renderer.autoClear = autoClear;
}
