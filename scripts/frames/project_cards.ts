import fs from 'node:fs';
import path from 'node:path';
import type * as ThreeTypes from 'three';
import { identity as runtimeIdentity, prefix } from '../../pipeline/builder_runtime_assets.ts';
import { sha256Bytes } from '../../pipeline/builder_bundle_files.ts';
import type { ProjectCardRecord } from '../../core/project-card-record.ts';
import { launchFrameBrowser } from '../../server/frames/browser.ts';
import { BUNDLE_BROWSER_ARGS, inPage, probe, serveFolder } from './bundle_page.ts';

export interface WantedCard {
  dataset: string;
  project: string;
  inputs: string;
  code: string
}
export interface WantedModelCard {
  project: string;
  model: string;
  inputs: string;
  thumbnailDir?: readonly [number, number, number] | null;
  materials?: Readonly<Record<string, string>> | null;
}
const VIEWPORT = { width: 1600, height: 900 }, JPEG = 'data:image/jpeg;base64,';

export async function captureCard(base: string, code: string): Promise<{ image: string; config: string; honoured: boolean }> {
  const { captureConfiguredBuildThumb } = await import(base + 'core/consumer-thumbs.js') as typeof import('../../core/consumer-thumbs.ts');
  const { cfgCode } = await import(base + 'core/util.js') as typeof import('../../core/util.ts');
  const { cfgCodeHonoured } = await import(base + 'core/config-resolve.js') as typeof import('../../core/config-resolve.ts');
  const settled = (): Promise<void> => new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => r())), 1000));
  let image = '';
  for (let tries = 0; ; tries++) {
    await settled();
    const next = captureConfiguredBuildThumb();
    if (next && next === image) break;
    if (tries > 90) throw new Error(image ? 'the project\'s picture did not settle in 90 seconds' : 'the project\'s picture rendered no geometry in 90 seconds');
    image = next;
  }
  return { image, config: cfgCode(), honoured: !code || cfgCodeHonoured(code) };
}

export async function captureModelCard(base: string, modelUrl: string, dirVec: readonly number[] | null, materialMap: Readonly<Record<string, string>> | null): Promise<{ image: string }> {
  const W = 800, H = 450, TILE_CROP_ASPECT = 4 / 3;
  const THREE = await import('three');
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const { ST } = await import(base + 'core/state.js') as typeof import('../../core/state.ts');
  const { setModel } = await import(base + 'core/state-model.js') as typeof import('../../core/state-model.ts');
  const { SETTINGS_STATE } = await import(base + 'core/state-settings.js') as typeof import('../../core/state-settings.ts');
  const { initScene } = await import(base + 'core/scene.js') as typeof import('../../core/scene.ts');
  const { applyEnvironmentTint, applyLight, loadBuilderEnvironment, loadLook, setupLight } = await import(base + 'core/appearance.js') as typeof import('../../core/appearance.ts');
  const { materialSigFromName } = await import(base + 'core/material-identity.js') as typeof import('../../core/material-identity.ts');
  const { configureIso, useCam } = await import(base + 'core/camera-fit.js') as typeof import('../../core/camera-fit.ts');
  const { fitTo } = await import(base + 'core/consumer-fit.js') as typeof import('../../core/consumer-fit.ts');
  const { frameProjectedSamples, thumbBufferIsBlank } = await import(base + 'core/consumer-thumbs.js') as typeof import('../../core/consumer-thumbs.ts');
  const { PROJECT_TILE_COVER } = await import(base + 'core/constants.js') as typeof import('../../core/constants.ts');
  const { applyReferenceFov } = await import(base + 'core/reference-frame.js') as typeof import('../../core/reference-frame.ts');
  const { paintRenderOverThumbnailBackdrop } = await import(base + 'core/thumb-backdrop.js') as typeof import('../../core/thumb-backdrop.ts');
  const { createThumbCaptureTarget } = await import(base + 'core/thumb-target.js') as typeof import('../../core/thumb-target.ts');

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  setModel('matBuckets', []);
  initScene(canvas);
  ST.pivot.rotation.x = 0;
  await loadLook();
  await loadBuilderEnvironment();
  applyEnvironmentTint(true);

  const gltf = await new GLTFLoader().loadAsync(modelUrl);
  const refs = SETTINGS_STATE.MATERIAL_REFERENCES || {};
  gltf.scene.traverse(obj => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = (Array.isArray(obj.material) ? obj.material : [obj.material]) as ThreeTypes.Material[];
    for (const mat of mats) {
      if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
      const mapped = materialMap?.[mat.name];
      const sig = mapped || materialSigFromName(mat.name);
      const ref = sig ? refs[sig] : undefined;
      if (!ref) continue;
      if (Array.isArray(ref.color) && ref.color.length === 3) mat.color.setRGB(ref.color[0] ?? 0, ref.color[1] ?? 0, ref.color[2] ?? 0);
      if (typeof ref.metal === 'number') mat.metalness = ref.metal;
      if (typeof ref.rough === 'number') mat.roughness = ref.rough;
      if (typeof ref.opacity === 'number') {
        mat.opacity = ref.opacity;
        mat.transparent = ref.opacity < 0.999;
        mat.depthWrite = ref.opacity >= 0.999;
      }
      mat.needsUpdate = true;
    }
  });
  const rawBox = new THREE.Box3().setFromObject(gltf.scene);
  if (rawBox.isEmpty()) throw new Error('card model contains no visible geometry');
  const size = rawBox.getSize(new THREE.Vector3());
  const diag = Math.max(size.length(), 1e-6);
  const scale = 200 / diag;
  const center = rawBox.getCenter(new THREE.Vector3());
  const group = new THREE.Group();
  gltf.scene.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
  gltf.scene.scale.setScalar(scale);
  group.add(gltf.scene);
  ST.spreadRoot.add(group);
  ST.spreadRoot.updateMatrixWorld(true);
  ST.scene.environmentIntensity = ST.envIntensity;
  setupLight();

  const pts: number[] = [];
  const v = new THREE.Vector3();
  group.traverse(obj => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geom = obj.geometry as ThreeTypes.BufferGeometry | undefined;
    const pos = geom?.getAttribute('position');
    if (!pos || !pos.count) return;
    const step = Math.max(1, Math.floor(pos.count / 4096));
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
      pts.push(v.x, v.y, v.z);
    }
  });
  if (!pts.length) throw new Error('card model has no vertices to frame');

  useCam(ST.cameraP);
  const persp = ST.cameraP;
  persp.clearViewOffset?.();
  persp.aspect = W / H;
  applyReferenceFov(persp, W / H);
  persp.updateProjectionMatrix();
  ST.renderer.setClearColor(0x000000, 0);

  ST.fitAspect = TILE_CROP_ASPECT;
  persp.aspect = TILE_CROP_ASPECT;
  persp.updateProjectionMatrix();
  const dir = dirVec && dirVec.length === 3 && dirVec.some(n => n !== 0)
    ? new THREE.Vector3(dirVec[0], dirVec[1], dirVec[2]).normalize()
    : configureIso();
  fitTo({ pts }, dir, 1, { cover: PROJECT_TILE_COVER, normalized: false });
  frameProjectedSamples(pts, persp, ST.controls, PROJECT_TILE_COVER);

  ST.fitAspect = W / H;
  persp.aspect = W / H;
  persp.updateProjectionMatrix();
  applyLight();

  const target = createThumbCaptureTarget(ST.renderer, W, H);
  try {
    const buffer = target.capture(ST.scene, ST.camera);
    if (thumbBufferIsBlank(buffer)) throw new Error('card model capture produced an empty frame');
    const makeCanvas = () => {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('2D canvas context unavailable');
      return { cv: c, ctx };
    };
    const { cv, ctx } = makeCanvas(), { ctx: fgCtx } = makeCanvas();
    paintRenderOverThumbnailBackdrop(ctx, fgCtx, buffer, W, H);
    return { image: cv.toDataURL('image/jpeg', 0.88) };
  } finally {
    target.dispose();
    ST.renderer.dispose();
  }
}

export async function captureCards(bundle: string, wanted: readonly WantedCard[], store: string): Promise<ProjectCardRecord[]> {
  if (!wanted.length) return [];
  const root = fs.realpathSync(bundle);
  const runtime = runtimeIdentity(root);
  const modules = runtime ? prefix(runtime) : '';
  const server = await serveFolder(root);
  const browser = await launchFrameBrowser(BUNDLE_BROWSER_ARGS);
  const records: ProjectCardRecord[] = [];
  try {
    for (const card of wanted) {
      const address = [card.project, card.code.toUpperCase(), 'configure'].filter(Boolean).join('/');
      const shot = await inPage(browser, `${server.base}builder.html#${address}`, VIEWPORT, c => probe(c, captureCard, server.base + modules, card.code));
      if (!shot.image.startsWith(JPEG)) throw new Error(`${card.dataset}: the Builder's capture returned no picture`);
      if (!shot.honoured) process.stderr.write(`card ${card.dataset}: its tree does not read the presentation build ${card.code}, so the card shows ${shot.config}, the build the Builder opened\n`);
      const image = Buffer.from(shot.image.slice(JPEG.length), 'base64');
      const folder = path.join(store, card.dataset);
      const record: ProjectCardRecord = { dataset: card.dataset, config: shot.config, inputs: card.inputs, image: sha256Bytes(image), capturedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') };
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, `${card.inputs}.jpg`), image);
      fs.writeFileSync(path.join(folder, `${card.inputs}.json`), JSON.stringify(record, null, 2) + '\n');
      records.push(record);
    }
  } finally {
    await browser.close();
    server.close();
  }
  return records;
}

export async function captureModelCards(bundle: string, wanted: readonly WantedModelCard[], store: string): Promise<ProjectCardRecord[]> {
  if (!wanted.length) return [];
  const root = fs.realpathSync(bundle);
  const runtime = runtimeIdentity(root);
  const modules = runtime ? prefix(runtime) : '';
  const extras = new Map<string, string>(wanted.map(card => [`/_card-model/${card.project}.glb`, card.model]));
  const server = await serveFolder(root, extras);
  const browser = await launchFrameBrowser(BUNDLE_BROWSER_ARGS);
  const records: ProjectCardRecord[] = [];
  try {
    for (const card of wanted) {
      const modelUrl = `${server.base}_card-model/${encodeURIComponent(card.project)}.glb`;
      const shot = await inPage(browser, `${server.base}builder.html#${card.project}`, VIEWPORT, c => probe(c, captureModelCard, server.base + modules, modelUrl, card.thumbnailDir ?? null, card.materials ?? null));
      if (!shot.image.startsWith(JPEG)) throw new Error(`${card.project}: the Builder's capture returned no picture`);
      const image = Buffer.from(shot.image.slice(JPEG.length), 'base64');
      const folder = path.join(store, card.project);
      const record: ProjectCardRecord = { dataset: card.project, config: '', inputs: card.inputs, image: sha256Bytes(image), capturedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') };
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, `${card.inputs}.jpg`), image);
      fs.writeFileSync(path.join(folder, `${card.inputs}.json`), JSON.stringify(record, null, 2) + '\n');
      records.push(record);
    }
  } finally {
    await browser.close();
    server.close();
  }
  return records;
}
