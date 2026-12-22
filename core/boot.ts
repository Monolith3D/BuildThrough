import { bundleLacksData, fetchData, readJsonSnapshot, runtimeResourceURL } from './data-transport.js';
import { readResponseBytes } from './download-progress.js';
import { loadPartNames } from './part-names.js';
import { PANELS_STATE, setPanels } from './state.js';
import { CURSOR_STATE, setCursor } from './state-cursor.js';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { PROJECT_STATE, projectLease } from './state-project.js';
import { memberConfig } from './pairs.js';
import './edge-fade.js';
import { APPEARANCE_DOCUMENT_LABEL, appearanceMap, applyMaterials, loadLook, setupLight, validateAppearanceDocument, type AppearanceDocument } from './appearance.js';
import { documentRefusal } from './doc-check.js';
import { loadBuilderCopy } from './builder-copy.js';
import { addCell } from './instance.js';
import { syncParametricScene } from './parametric-scene.js';
import { buildShared } from './loader.js';
import { MEMBERS_FILE, generatedMembersFor, loadMemberSections, overlayGeneratedMembers, parseMemberSpecs, setGeneratedMembers } from './generated-members.js';
import type { SectionProfile } from './profile-sweep.js';
import { playbackSlot, memberSlot, setSlots, slots, type MemberSlot } from './member-slots.js';
import { DATASETS, sourceProjectOf, type DatasetRow } from './datasets.js';
import { PROJECTS } from './projects.js';
import { collectMaterials, joinOrCollectMaterials, leaveMaterialBuckets } from './materials.js';
import { setSmartObjectMaterialHooks } from './smart-objects.js';
import { buildMeshLib, centerCells, type MeshLibrary } from './meshlib.js';
import { sani, sani3 } from './util.js';
import * as THREE from 'three';
import { refreshBuildKeep, type BuildSpec } from './build-resolve.js';
import { syncFaceAppearances, type FaceGroupCatalog } from './face-highlights.js';
import { MANIFEST_DOCUMENT_LABEL, validateManifestDocument, type ManifestDocument, type ManifestPart } from './bom.js';
import { ensureBrowserPlugins, loadSitePlugins, sceneGenerators, type SceneGeneratorPlugin } from './project-plugins.js';
import { loadSceneAssetLibrary, syncSceneAssetSeats } from './scene-asset-runtime.js';
import { stepAdapterFor } from './step-assembly/adapters/index.js';

setSmartObjectMaterialHooks({ join: joinOrCollectMaterials, leave: leaveMaterialBuckets });

interface BootAsset { scene: THREE.Object3D }
interface BootLoader {
  loadAsync: (path: string) => Promise<BootAsset>;
  parseAsync?: (data: ArrayBuffer, path: string) => Promise<BootAsset>
}
interface BootHooks {
  loadUI?: () => void;
  layout?: () => void;
  loadProjectData: () => void | Promise<void>;
  fitAll?: () => void;
  loadEmptySequence: () => void;
  loadSequence?: () => void | Promise<void>;
  requireMaterialReferences?: boolean
}
type DocumentValidator = (document: unknown) => string[];

let syncMembersHook: (() => void) | null = null;
export const registerMembers = (sync: (() => void) | null) => { syncMembersHook = sync; };

const objectDoc = (doc: unknown): doc is Record<string, unknown> => !!(doc && typeof doc === 'object' && !Array.isArray(doc));
const hasBeltDescriptor = (doc: unknown) => objectDoc(doc) && objectDoc(doc.descriptors) && Object.values(doc.descriptors).some(entry => objectDoc(entry) && entry.kind === 'belt');
const beltModelsOf = (doc: unknown): Set<string> => {
  const models = new Set<string>();
  if (objectDoc(doc) && objectDoc(doc.descriptors)) {
    for (const entry of Object.values(doc.descriptors)) if (objectDoc(entry) && entry.kind === 'belt' && typeof entry.model === 'string') models.add(entry.model);
  }
  return models;
};
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error || '');
const bindingsOf = (doc: { bindings?: Record<string, string> } | null | undefined) => doc?.bindings && typeof doc.bindings === 'object' ? doc.bindings : {};

async function loadModelFiles(loader: BootLoader, files: readonly string[], kind: string): Promise<BootAsset> {
  if (files.length === 1) return loader.loadAsync(runtimeResourceURL(String(files[0])));
  if (!loader.parseAsync) throw new Error('this loader cannot read a chunked ' + kind);
  const urls = files.map(runtimeResourceURL);
  const chunks = await Promise.all(urls.map(async (url, index) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(kind + ' part ' + url + ': HTTP ' + response.status);
    return readResponseBytes(response, String(files[index]));
  }));
  const joined = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return loader.parseAsync(joined.buffer, String(urls[0]).replace(/[^/]*$/, ''));
}

export const loadMeshLibrary = (loader: BootLoader, ds: { lib: string; libParts?: readonly string[] }): Promise<BootAsset> =>
  loadModelFiles(loader, [ds.lib, ...(ds.libParts || [])], 'mesh library');
const sharedLibraries = new Map<string, Promise<BootAsset>>();
function sharedMeshLibrary(loader: BootLoader, ds: { lib: string; libParts?: readonly string[] }): Promise<BootAsset> {
  const known = sharedLibraries.get(ds.lib) ?? loadMeshLibrary(loader, ds);
  sharedLibraries.set(ds.lib, known);
  known.catch(() => { sharedLibraries.delete(ds.lib); });
  return known;
}
async function partnerModel(loader: BootLoader, project: string) {
  const ds = DATASETS[PROJECTS[project]?.sets[0] || ''];
  if (!ds?.lib) throw new Error('This guide needs parts of ' + project + ', which this site does not include.');
  const [manifest, { scene }] = await Promise.all([fetchRequiredJson<unknown>(ds.manifest, 'Partner manifest'), sharedMeshLibrary(loader, ds)]);
  return { manifest, scene };
}
export function loadProjectModel(loader: BootLoader, ds: { modelChunks?: Readonly<Record<string, readonly string[]>> }, path: string): Promise<BootAsset> {
  const chunks = ds.modelChunks?.[path.replace(/^\.\//, '')];
  return chunks ? loadModelFiles(loader, chunks, 'model') : loader.loadAsync(runtimeResourceURL(path));
}
export const projectModelLoader = (loader: BootLoader, ds: { modelChunks?: Readonly<Record<string, readonly string[]>> }): BootLoader => ({ loadAsync: path => loadProjectModel(loader, ds, path) });

function tagVariant(vi: number, vkey: string, info: { parts?: ManifestPart[] }, root: THREE.Object3D) {
  const label = String(vkey || '').replace(/^_/, '').replace(/_/g, ' ').trim();
  const keys: string[] = [];
  for (const part of info.parts || []) {
    const rel = Array.isArray(part.rel) ? part.rel : [];
    const leaf = rel[rel.length - 1] || part.name || part.occId || '';
    const key = vi + '|' + sani3(part.occId || leaf);
    if (!MODEL_STATE.registry.has(key)) MODEL_STATE.registry.set(key, { meshes: [], name: part.name || leaf, comp: part.comp, occId: part.occId || '', geomId: part.geomId || '', componentId: part.componentId || '', vi, vkey, label });
    keys.push(key);
  }
  root.traverse(object => {
    if (!('isMesh' in object) || !object.isMesh) return;
    const mesh = object as THREE.Mesh;
    let node: THREE.Object3D | null = mesh, key: string | null = null;
    while (node && key === null) {
      const leaf = ((node.name || '').split('/').pop() || '').replace(/--\d+$/, '');
      if (MODEL_STATE.registry.has(vi + '|' + leaf)) key = vi + '|' + leaf; else node = node.parent;
    }
    if (key) {
      mesh.userData.partKey = key;
      mesh.userData.seat = mesh.position.clone();
      MODEL_STATE.registry.get(key)?.meshes.push(mesh);
    }
  });
  MODEL_STATE.variants[vi] = { vi, vkey, label, keys: [...new Set(keys)] };
}

function syncGenerator(generator: SceneGeneratorPlugin): boolean {
  const owner = slots().find(s => s.ds !== PROJECT_STATE.DS && s.cells.length && generator.applies(s.ds));
  if (!owner) return generator.sync().registryChanged;
  const savedCells = MODEL_STATE.cells, savedCfg = CONFIGURATION_STATE.treeCfg;
  const c = MATRIX_STATE.MAT?.combination, member = c?.members.find(m => m.id === owner.id);
  setModel('cells', owner.cells);
  if (c && member && savedCfg) setConfiguration('treeCfg', { ...savedCfg, ...memberConfig(c, member, savedCfg) });
  try { return generator.sync().registryChanged; }
  finally { setModel('cells', savedCells); if (savedCfg !== CONFIGURATION_STATE.treeCfg) setConfiguration('treeCfg', savedCfg); }
}

export function setBuildState(spec: BuildSpec | null | undefined) {
  setModel('BUILD', spec || null);
  let changed = false;
  for (const generator of sceneGenerators('before-contributors')) if (syncGenerator(generator)) changed = true;
  syncParametricScene();
  syncSceneAssetSeats(spec?.config || {});
  syncMembersHook?.();
  for (const generator of sceneGenerators('after-contributors')) if (syncGenerator(generator)) changed = true;
  if (changed) refreshBuildKeep(MODEL_STATE.BUILD);
  if (SEQUENCE_STATE.SEQ && Array.isArray(SEQUENCE_STATE.SEQ.steps)) setCursor('cur', Math.max(0, Math.min(CURSOR_STATE.cur, Math.max(0, SEQUENCE_STATE.SEQ.steps.length - 1))));
  return SEQUENCE_STATE.SEQ;
}

export function hideLoadOverlayNow() {
  if (typeof document !== 'undefined') document.getElementById('loadOverlay')?.remove();
}

export async function hideLoadOverlayAfterSettled(opts: { frames?: number; delay?: number; timeout?: number; fadeMs?: number } = {}) {
  const frames = Math.max(0, Number.isFinite(Number(opts.frames)) ? (Number(opts.frames) | 0) : 4);
  const delay = Math.max(0, Number.isFinite(Number(opts.delay)) ? Number(opts.delay) : 220);
  const timeout = Math.max(delay + 80, Number.isFinite(Number(opts.timeout)) ? Number(opts.timeout) : 1200);
  await new Promise<void>(resolve => {
    let done = false, left = frames;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(fail);
      resolve();
    };
    const afterFrames = () => { if (delay) setTimeout(finish, delay); else finish(); };
    const fail = setTimeout(finish, timeout);
    if (typeof requestAnimationFrame !== 'function') {
      afterFrames();
      return;
    }
    const tick = () => { if (left-- <= 0) afterFrames(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const element = typeof document !== 'undefined' ? document.getElementById('loadOverlay') : null;
  if (!element) return;
  element.classList.add('done');
  const fadeMs = Number(opts.fadeMs);
  setTimeout(() => { if (element.parentNode) element.remove(); }, Number.isFinite(fadeMs) ? fadeMs : 200);
}

export const fetchRequiredJson = <T>(path: string, label: string, validate?: DocumentValidator): Promise<T> => fetchProjectJson<T>(path, label, validate, null);
export const fetchOptionalJson = <T>(path: string | undefined, label: string, fallback: T, validate?: DocumentValidator): Promise<T> => !path || bundleLacksData(path) ? Promise.resolve(fallback) : fetchProjectJson<T>(path, label, validate, { fallback });

async function fetchProjectJson<T>(path: string, label: string, validate: DocumentValidator | undefined, absent: { fallback: T } | null): Promise<T> {
  if (!path) throw new Error(label + ' path is missing');
  let response;
  try {
    response = await fetchData(path);
  } catch (error) {
    throw new Error(label + ' could not be fetched: ' + errorMessage(error));
  }
  if (absent && response.status === 404) return absent.fallback;
  if (!response.ok) throw new Error(label + ' HTTP ' + response.status);
  let doc: unknown;
  try {
    doc = label === MANIFEST_DOCUMENT_LABEL ? await readJsonSnapshot(response) : await response.json();
  } catch (error) {
    throw new Error(label + ' is not valid JSON: ' + errorMessage(error));
  }
  if (validate) {
    const problems = validate(doc);
    if (problems.length) throw documentRefusal(label, path, problems);
  }
  return doc as T;
}

async function overlayProjectMembers(library: MeshLibrary, project?: string, base?: string): Promise<void> {
  const key = project !== undefined ? project : sourceProjectOf(PROJECT_STATE.DS);
  const root = String(base ?? PROJECT_STATE.DS?.base ?? '');
  let specs = generatedMembersFor(key);
  if (!specs.length && root) {
    const loaded = parseMemberSpecs(await fetchOptionalJson<unknown>(root + MEMBERS_FILE, 'Project members', null));
    if (loaded.length) {
      setGeneratedMembers(key, loaded);
      specs = loaded;
    }
  }
  if (!specs.length) return;
  try {
    const sections = await loadMemberSections(specs, path => fetchRequiredJson<SectionProfile>(path, 'Traced section'));
    const report = overlayGeneratedMembers(library, specs, sections);
    if (report.missing.length) console.error('[members] not drawn, their section did not load:', report.missing.join(', '));
    if (report.replaced.length) console.warn('[members] the library still stores exported meshes for:', report.replaced.join(', '));
    if (report.fastenersMissing.length) console.warn('[members] drawn without their fasteners:', report.fastenersMissing.join(', '));
  } catch (error) { console.error('[members] generated members could not be drawn', error); }
}

function projectDocumentRequests(ds: DatasetRow, manifestPath: string) {
  return [
    fetchRequiredJson<ManifestDocument>(manifestPath, MANIFEST_DOCUMENT_LABEL, validateManifestDocument),
    ds.appearances ? fetchRequiredJson<AppearanceDocument>(ds.appearances, APPEARANCE_DOCUMENT_LABEL, validateAppearanceDocument) : Promise.reject<AppearanceDocument>(new Error(APPEARANCE_DOCUMENT_LABEL + ' path is missing')),
    ds.materialBindings ? fetchRequiredJson<{ bindings: Record<string, string> }>(ds.materialBindings, 'Project material bindings', doc => objectDoc(doc) && objectDoc(doc.bindings) ? [] : ['bindings: must be an object of source material -> library material']) : Promise.reject<{ bindings: Record<string, string> }>(new Error('Project material bindings path is missing')),
    fetchOptionalJson<FaceGroupCatalog>(ds.faceGroups, 'Project face groups', { format: 'monolith-face-groups-v1', groups: {} }, doc => objectDoc(doc) && doc.format === 'monolith-face-groups-v1' && objectDoc(doc.groups) ? [] : ['must be a monolith-face-groups-v1 document with a groups object']),
    fetchOptionalJson<unknown>(ds.smartObjects, 'Project smart objects', null, doc => objectDoc(doc) && doc.format === 'monolith-smart-objects-v1' && objectDoc(doc.descriptors) ? [] : ['must be a monolith-smart-objects-v1 document with a descriptors object'])
  ] as const;
}

export async function loadDataset(loader: BootLoader, hooks: BootHooks): Promise<void> {
  setSlots([playbackSlot()]);
  if (!PROJECT_STATE.DS || PROJECT_STATE.DS.empty) {
    hooks.loadUI?.();
    setModel('APPR', {});
    setModel('MATERIAL_BINDINGS', {});
    setModel('FACE_GROUPS', { format: 'monolith-face-groups-v1', groups: {} });
    setModel('smartObjectDescriptors', null);
    setModel('MANIFEST', null);
    setModel('BUILD_VARIANT_MAP', null);
    setModel('VARIANT_INDEX', []);
    hooks.loadEmptySequence();
    hooks.layout?.();
    return;
  }
  const project = projectLease();
  const owned = () => { if (!project.current()) throw new Error('Project load superseded'); };
  const [[manifest, appearance, materialBindingDoc, faceGroupDoc, smartObjectDoc], asset] = await Promise.all([
    Promise.all(projectDocumentRequests(PROJECT_STATE.DS, PROJECT_STATE._manPath)),
    PROJECT_STATE.DS.instanced ? loadMeshLibrary(loader, PROJECT_STATE.DS) : null
  ]);
  owned();
  setModel('APPR', appearanceMap(appearance));
  setModel('MATERIAL_BINDINGS', bindingsOf(materialBindingDoc));
  setModel('FACE_GROUPS', faceGroupDoc);
  setModel('smartObjectDescriptors', smartObjectDoc);
  setModel('MANIFEST', manifest);
  setModel('BUILD_VARIANT_MAP', null);
  const entries = Object.entries(manifest);
  setModel('nVar', entries.length);
  if (asset) {
    const library = buildMeshLib(asset.scene);
    await overlayProjectMembers(library);
    owned();
    if (hasBeltDescriptor(smartObjectDoc)) {
      const beltModels = beltModelsOf(smartObjectDoc);
      const [belts] = await Promise.all([
        import('./belt-driver/index.js'),
        ...[...beltModels].filter(m => m !== 'path-belt').map(m => ensureBrowserPlugins('belt:' + m)),
      ]);
      owned();
      await belts.loadBeltDescriptorData(smartObjectDoc, String(PROJECT_STATE.DS.base || ''), url => fetchRequiredJson<unknown>(url, 'Belt paths'));
      owned();
    }
    await loadSitePlugins();
    owned();
    const narration = await loadSceneAssetLibrary(smartObjectDoc, url => fetchRequiredJson<unknown>(url, 'Scene asset'), url => loadProjectModel(loader, PROJECT_STATE.DS, url), library, project => partnerModel(loader, project));
    owned();
    const sceneEntries = entries.map(([key, variant]) => [key, { ...variant, parts: [...(variant.parts || []), ...narration] }] as [string, typeof variant]);
    (window as Window & { __meshLib?: MeshLibrary }).__meshLib = library;
    buildShared(sceneEntries, library);
  } else {
    await Promise.all(entries.map(([vkey, info], vi) => loadProjectModel(loader, PROJECT_STATE.DS, PROJECT_STATE.DS.base + sani(vkey) + '.glb')
      .then(vAsset => {
        if (!project.current()) return;
        addCell(vi, vAsset.scene);
        tagVariant(vi, vkey, info, vAsset.scene);
      })
      .catch((error: unknown) => console.error('variant', vkey, error))));
  }
  owned();
  const models = projectModelLoader(loader, PROJECT_STATE.DS);
  const ds = PROJECT_STATE.DS;
  await loadSitePlugins();
  owned();
  const pluginNeeds: string[] = [];
  if (ds.generated) pluginNeeds.push('generator:' + String(ds.generated));
  if (ds.stepAdapter && !stepAdapterFor(String(ds.project || ds.id || 'project'), ds)) pluginNeeds.push('step:' + String(ds.stepAdapter));
  if (pluginNeeds.length) {
    await Promise.all(pluginNeeds.map(need => ensureBrowserPlugins(need)));
    owned();
  }
  for (const generator of sceneGenerators()) if (!generator.applies(ds)) generator.dispose();
  await Promise.all(sceneGenerators().filter(generator => generator.applies(ds)).map(generator => generator.load({ ds, models })));
  owned();
  hooks.loadUI?.();
  await loadPartNames(String(PROJECT_STATE.DS.base || ''), PROJECT_STATE.DS.partNames !== false);
  owned();
  await hooks.loadProjectData();
  owned();
  await loadBuilderCopy();
  owned();
  if (PROJECT_STATE.DS.instanced && !PANELS_STATE.spreadSaved) setPanels('spread', 480);
  centerCells();
  syncFaceAppearances();
  collectMaterials();
  await loadLook({ requireMaterialReferences: hooks.requireMaterialReferences !== false });
  owned();
  applyMaterials();
  hooks.layout?.();
  hooks.fitAll?.();
  setupLight();
  if (hooks.loadSequence) await hooks.loadSequence();
}

export async function loadMemberDataset(loader: BootLoader, id: string, ds: DatasetRow): Promise<MemberSlot> {
  const slot = memberSlot(id, ds);
  if (!ds || ds.empty) {
    if (ds?.generated) addCell(0, new THREE.Group(), slot);
    for (const cell of slot.cells) cell.group.visible = false;
    return slot;
  }
  const [[manifest, appearance, materialBindingDoc, , smartObjectDoc], asset] = await Promise.all([Promise.all(projectDocumentRequests(ds, ds.manifest)), sharedMeshLibrary(loader, ds)]);
  slot.APPR = appearanceMap(appearance);
  slot.MATERIAL_BINDINGS = bindingsOf(materialBindingDoc);
  slot.MANIFEST = manifest;
  slot.smartObjects = smartObjectDoc;
  const library = buildMeshLib(asset.scene);
  await overlayProjectMembers(library, ds.project, ds.base);
  buildShared(Object.entries(manifest), library, slot);
  for (const cell of slot.cells) cell.group.visible = false;
  return slot;
}
