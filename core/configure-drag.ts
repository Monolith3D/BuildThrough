import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { PlanarMotion } from './configure-travel.js';

interface Viewport {
  canvas: HTMLCanvasElement | null;
  camera: THREE.Camera;
  controls: OrbitControls;
  spreadRoot: THREE.Object3D;
}

interface Drag {
  id: number;
  motion: PlanarMotion;
  anchor: THREE.Vector3;
}

function settleOrbit({ controls, camera }: Viewport) {
  if (!controls.enableDamping) return;
  const position = camera.position.clone(), target = controls.target.clone();
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = true;
  camera.position.copy(position);
  controls.target.copy(target);
  controls.update();
}

export function bindConfigureDrag(view: Viewport, motions: PlanarMotion[], onGrab: () => void, redraw: () => void) {
  if (!motions.length || !view.canvas) return;
  const { canvas, spreadRoot } = view, before = canvas.style.cursor;
  const handles = new Map(motions.flatMap(motion => motion.handles.map(handle => [handle, motion] as const)));
  const targets = [...handles.keys()], blockers: THREE.Object3D[] = [];
  spreadRoot.traverseVisible(node => {
    if (node instanceof THREE.Mesh && !handles.has(node)) blockers.push(node);
  });
  const caster = new THREE.Raycaster(), point = new THREE.Vector2(), local = new THREE.Matrix4();
  const ray = new THREE.Ray(), hit = new THREE.Vector3(), plane = new THREE.Plane(new THREE.Vector3(0, 0, 1));
  let drag: Drag | undefined, frame = 0;
  function aim(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    point.set((event.clientX - rect.left) * 2 / rect.width - 1, 1 - (event.clientY - rect.top) * 2 / rect.height);
    view.camera.updateWorldMatrix(true, false);
    caster.layers.mask = view.camera.layers.mask;
    caster.setFromCamera(point, view.camera);
  }
  function pick(event: PointerEvent): Drag | undefined {
    aim(event);
    caster.far = Infinity;
    const touch = caster.intersectObjects(targets, false)[0];
    if (!touch) return;
    caster.far = touch.distance;
    if (caster.intersectObjects(blockers, false).length) return;
    const motion = handles.get(touch.object);
    if (!motion) return;
    const anchor = motion.cell.worldToLocal(touch.point);
    anchor.x -= motion.offset.x;
    anchor.y -= motion.offset.y;
    return { id: event.pointerId, motion, anchor };
  }
  function move(event: PointerEvent, { motion, anchor }: Drag) {
    aim(event);
    ray.copy(caster.ray).applyMatrix4(local.copy(motion.cell.matrixWorld).invert());
    plane.constant = -anchor.z;
    if (Math.abs(ray.direction.z) > 1e-6 && ray.intersectPlane(plane, hit) && motion.move(hit.x - anchor.x, hit.y - anchor.y)) redraw();
  }
  function cancelFrame() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }
  function end() {
    cancelFrame();
    const id = drag?.id;
    drag = undefined;
    if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    canvas.style.cursor = before;
  }
  function take(event: PointerEvent) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function down(event: PointerEvent) {
    if (drag) { take(event); return; }
    cancelFrame();
    canvas.style.cursor = before;
    if (!event.isPrimary || event.button !== 0 || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
    drag = pick(event);
    if (!drag) return;
    take(event);
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = 'grabbing';
    settleOrbit(view);
    onGrab();
  }
  function pointerMove(event: PointerEvent) {
    if (drag) {
      take(event);
      if (event.pointerId !== drag.id) return;
    } else if (event.buttons || event.pointerType === 'touch') return;
    cancelFrame();
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (drag) move(event, drag);
      else canvas.style.cursor = pick(event) ? 'grab' : before;
    });
  }
  function up(event: PointerEvent) {
    if (!drag || drag.id !== event.pointerId) return;
    take(event);
    move(event, drag);
    end();
    if (event.pointerType !== 'touch' && pick(event)) canvas.style.cursor = 'grab';
  }
  function cancel(event: PointerEvent) {
    if (event.pointerId === drag?.id) end();
  }
  const listeners = new AbortController(), options = { capture: true, signal: listeners.signal };
  canvas.addEventListener('pointerdown', down, options);
  canvas.addEventListener('pointermove', pointerMove, options);
  canvas.addEventListener('pointerup', up, options);
  canvas.addEventListener('pointercancel', cancel, options);
  canvas.addEventListener('lostpointercapture', cancel, options);
  canvas.addEventListener('pointerleave', () => { if (!drag) end(); }, options);
  window.addEventListener('blur', end, options);
  return () => {
    listeners.abort();
    end();
    for (const motion of motions) motion.move(0, 0);
  };
}
