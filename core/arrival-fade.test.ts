// New parts come in as one picture over the other: the screen without them, blended into the screen with them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { drawArriving, type FadeRenderer } from './arrival-fade.js';

test('the picture with the new parts is drawn under the one without them, which gives way as they arrive', () => {
  const kept = new THREE.Mesh(), fresh = new THREE.Mesh(), scene = new THREE.Scene().add(kept, fresh), camera = new THREE.PerspectiveCamera(), calls: unknown[] = [], textures = new Set<THREE.Texture>();
  const renderer = {
    autoClear: true, domElement: { width: 800, height: 600 },
    render(what: THREE.Object3D) { calls.push(what === scene ? [kept.visible, fresh.visible, renderer.autoClear] : [((what as THREE.Mesh).material as THREE.ShaderMaterial).blendAlpha, renderer.autoClear]); },
    copyFramebufferToTexture(texture: THREE.FramebufferTexture) { textures.add(texture); const { width, height } = texture.image as { width: number; height: number }; calls.push([width, height]); },
  };
  const draw = (share: number) => { calls.length = 0; drawArriving(renderer as unknown as FadeRenderer, scene, camera, { parts: [fresh], share }); return [...calls]; };
  assert.deepEqual(draw(0.25), [[true, false, true], [800, 600], [true, true, true], [0.75, false]], 'the screen is cleared for the scenes and not for the picture on top');
  assert.deepEqual([renderer.autoClear, draw(1).at(-1), textures.size], [true, [0, false], 1]);
  renderer.domElement.width = 400;
  assert.deepEqual([draw(0.5)[1], textures.size], [[400, 600], 2], 'a screen of another size takes a picture of its own');
});
