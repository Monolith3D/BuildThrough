import { bundleLacksData, fetchData, runtimeResourceURL } from './data-transport.js';
import { readResponseBytes } from './download-progress.js';
import { loadPartNames, readPartNames } from './part-names.js';
import { ST } from './state.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { currentProjectKey, PROJECT_STATE, projectLease } from './state-project.js';
import { readBuildCode } from './pairs.js';
import { pairs } from './project-selector.js';
import { readBuilderRoute, routeProjects } from './builder-route.js';
import { fetchBuilderProject } from './builder-project.js';
import { fetchGuide } from './guide-load.js';
import { applySizeKeys, effectiveDimensionValues } from './dimensions.js';
import { MATRIX_DOCUMENT_LABEL, validateMatrixDocument, type MatrixDocument } from './matrix-document.js';
import { reconcileMatrixWithManifest } from './matrix-seed.js';
import { readSizes, SIZE_UNAVAILABLE_NOTICE, sizeUndrawn } from './sizing.js';
import { allPartners, currentBuild, generatorContext, openProject, setPartners, type Build, type LoadedProject } from './build-projects.js';
import { partsInEveryVariant } from './matrix-selection-domain.js';
import { occurrenceRegistryKey } from './util.js';
import './edge-fade.js';
import { APPEARANCE_DOCUMENT_LABEL, appearanceMap, applyMaterials, loadLook, setupLight, validateAppearanceDocument, type AppearanceDocument } from './appearance.js';
import { documentRefusal } from './doc-check.js';
import { loadBuilderCopy } from './builder-copy.js';
import { openGuideOfBuild } from './open-guide.js';
import { showNotice } from './status-chrome.js';
import { buildShared } from './loader.js';
import { MEMBERS_FILE, generatedMembersFor, loadMemberSections, overlayGeneratedMembers, parseMemberSpecs, setGeneratedMembers } from './generated-members.js';
import type { SectionProfile } from './profile-sweep.js';
import { DATASETS, sourceProjectOf, type DatasetRow } from './datasets.js';
import { PROJECTS } from './projects.js';
import { collectMaterials, joinOrCollectMaterials, leaveMaterialBuckets } from './materials.js';
import { setSmartObjectMaterialHooks } from './smart-objects.js';
import { buildMeshLib, centerCells, type MeshLibrary } from './meshlib.js';
import * as THREE from 'three';
import type { BuildSpec } from './build-resolve.js';
import { syncFaceAppearances, type FaceGroupCatalog } from './face-highlights.js';
import { refreshTransparentEdges } from './transparent-material.js';
import { invalidate } from './instance.js';
import { BOM_DOCUMENT_LABEL, MANIFEST_DOCUMENT_LABEL, manifestParts, validateManifestDocument, type BomSource, type ManifestDocument } from './bom.js';
import { ensureBrowserPlugins, loadSitePlugins, sceneGenerators, type SceneGeneratorPlugin } from './project-plugins.js';
import { borrowedParts, loadSceneAssetLibrary, syncSceneAssetSeats } from './scene-asset-runtime.js';
import { stepAdapterFor } from './step-assembly/adapters/index.js';

setSmartObjectMaterialHooks({ join: joinOrCollectMaterials, leave: leaveMaterialBuckets });

interface BootAsset { scene: THREE.Object3D }
interface BootLoader {
  loadAsync: (path: string) => Promise<BootAsset>;
  parseAsync?: (data: ArrayBuffer, path: string) => Promise<BootAsset>
}
interface BootHooks {
  loadProjectData: () => Promise<void>;
  fitAll: () => void;
  loadGuide: () => Promise<void>;
}
type DocumentValidator = (document: unknown) => string[];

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
const rowOf = (project: string): DatasetRow | undefined => DATASETS[PROJECTS[project]?.sets[0] || ''];
async function partnerModel(loader: BootLoader, project: string) {
  const ds = rowOf(project);
  if (!ds?.lib) throw new Error('This guide needs parts of ' + project + ', which this site does not include.');
  const [manifest, { scene }] = await Promise.all([fetchRequiredJson<unknown>(ds.manifest, 'Partner manifest'), sharedMeshLibrary(loader, ds)]);
  return { manifest, scene };
}
export function loadProjectModel(loader: BootLoader, ds: { modelChunks?: Readonly<Record<string, readonly string[]>> }, path: string): Promise<BootAsset> {
  const chunks = ds.modelChunks?.[path.replace(/^\.\//, '')];
  return chunks ? loadModelFiles(loader, chunks, 'model') : loader.loadAsync(runtimeResourceURL(path));
}
export const projectModelLoader = (loader: BootLoader, ds: { modelChunks?: Readonly<Record<string, readonly string[]>> }): BootLoader => ({ loadAsync: path => loadProjectModel(loader, ds, path) });

function syncGenerators(phase: SceneGeneratorPlugin['phase'], build: Build): boolean {
  const { projects } = build;
  let changed = false;
  for (const generator of sceneGenerators(phase)) for (const project of projects) {
    const { ds, role, guide, cell, registry } = project;
    if (cell && generator.applies(ds) && generator.sync({ ...generatorContext(build, project), guide: role === 'guide' ? guide : null, cell, registry, projects }).registryChanged) changed = true;
  }
  return changed;
}

export function geometryArrived(): void {
  setModel('arrivals', (MODEL_STATE.arrivals ?? 0) + 1);
  syncFaceAppearances();
  for (const { registry } of [openProject(), ...allPartners()]) registry.forEach(({ meshes }) => { meshes.forEach(refreshTransparentEdges); });
  invalidate();
}

export function setBuildState(spec: BuildSpec | null | undefined): void {
  setModel('BUILD', spec || null);
  const build = currentBuild(spec?.config), drawn = syncGenerators('before-contributors', build);
  syncSceneAssetSeats(spec?.config || {});
  if ((syncGenerators('after-contributors', build) || drawn) && MODEL_STATE.BUILD) setModel('BUILD', { ...MODEL_STATE.BUILD });
  openGuideOfBuild();
  showNotice(sizeUndrawn(build) ? SIZE_UNAVAILABLE_NOTICE : null);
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
    doc = await response.json();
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

const projectManifest = (path: string) => fetchRequiredJson<ManifestDocument>(path, MANIFEST_DOCUMENT_LABEL, validateManifestDocument);
const projectBindings = (ds: DatasetRow) => ds.materialBindings ? fetchRequiredJson<{ bindings: Record<string, string> }>(ds.materialBindings, 'Project material bindings', doc => objectDoc(doc) && objectDoc(doc.bindings) ? [] : ['bindings: must be an object of source material -> library material']) : Promise.reject<{ bindings: Record<string, string> }>(new Error('Project material bindings path is missing'));
const projectSmartObjects = (ds: DatasetRow) => fetchOptionalJson<unknown>(ds.smartObjects, 'Project smart objects', null, doc => objectDoc(doc) && doc.format === 'monolith-smart-objects-v1' && objectDoc(doc.descriptors) ? [] : ['must be a monolith-smart-objects-v1 document with a descriptors object']);

export async function loadDataset(loader: BootLoader, hooks: BootHooks): Promise<void> {
  if (!PROJECT_STATE.DS || PROJECT_STATE.DS.empty) {
    setModel('APPR', {});
    setModel('MATERIAL_BINDINGS', {});
    setModel('FACE_GROUPS', { format: 'monolith-face-groups-v1', groups: {} });
    setModel('smartObjectDescriptors', null);
    setModel('MANIFEST', null);
    return;
  }
  const project = projectLease();
  const owned = () => { if (!project.current()) throw new Error('Project load superseded'); };
  const [manifest, appearance, materialBindingDoc, faceGroupDoc, smartObjectDoc, asset] = await Promise.all([
    projectManifest(PROJECT_STATE._manPath),
    PROJECT_STATE.DS.appearances ? fetchRequiredJson<AppearanceDocument>(PROJECT_STATE.DS.appearances, APPEARANCE_DOCUMENT_LABEL, validateAppearanceDocument) : Promise.reject<AppearanceDocument>(new Error(APPEARANCE_DOCUMENT_LABEL + ' path is missing')),
    projectBindings(PROJECT_STATE.DS),
    fetchOptionalJson<FaceGroupCatalog>(PROJECT_STATE.DS.faceGroups, 'Project face groups', { format: 'monolith-face-groups-v1', groups: {} }, doc => objectDoc(doc) && doc.format === 'monolith-face-groups-v1' && objectDoc(doc.groups) ? [] : ['must be a monolith-face-groups-v1 document with a groups object']),
    projectSmartObjects(PROJECT_STATE.DS),
    loadMeshLibrary(loader, PROJECT_STATE.DS)
  ]);
  owned();
  setModel('APPR', appearanceMap(appearance));
  setModel('MATERIAL_BINDINGS', bindingsOf(materialBindingDoc));
  setModel('FACE_GROUPS', faceGroupDoc);
  setModel('smartObjectDescriptors', smartObjectDoc);
  setModel('MANIFEST', manifest);
  const library = buildMeshLib(asset.scene);
  await overlayProjectMembers(library);
  owned();
  if (hasBeltDescriptor(smartObjectDoc)) {
    const [belts] = await Promise.all([
      import('./belt-driver/index.js'),
      ...[...beltModelsOf(smartObjectDoc)].filter(m => m !== 'path-belt').map(m => ensureBrowserPlugins('belt:' + m)),
    ]);
    owned();
    await belts.loadBeltDescriptorData(smartObjectDoc, String(PROJECT_STATE.DS.base || ''), url => fetchRequiredJson<unknown>(url, 'Belt paths'));
    owned();
  }
  await loadSitePlugins();
  owned();
  const narration = await loadSceneAssetLibrary(smartObjectDoc, url => fetchRequiredJson<unknown>(url, 'Scene asset'), url => loadProjectModel(loader, PROJECT_STATE.DS, url), library, project => partnerModel(loader, project));
  owned();
  (window as Window & { __meshLib?: MeshLibrary }).__meshLib = library;
  buildShared([...manifestParts(manifest), ...narration], library);
  const ds = PROJECT_STATE.DS, models = projectModelLoader(loader, ds);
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
  await loadPartNames(String(PROJECT_STATE.DS.base || ''), PROJECT_STATE.DS.partNames !== false);
  owned();
  await hooks.loadProjectData();
  owned();
  await loadBuilderCopy();
  owned();
  centerCells();
  geometryArrived();
  collectMaterials();
  await loadLook({ requireMaterialReferences: true });
  owned();
  applyMaterials();
  hooks.fitAll();
  setupLight();
  await hooks.loadGuide();
}

async function loadPartner(loader: BootLoader, id: string, code?: string): Promise<Omit<LoadedProject, 'role'>> {
  const ds = rowOf(id), registry: LoadedProject['registry'] = new Map();
  if (!ds?.matrix) throw new Error('Missing decision tree for ' + id);
  const [model, tree, bom, partNames, { guide }, { document: { geometryMeta, geometryAppearances } }] = await Promise.all([
    ds.empty ? null : Promise.all([projectManifest(ds.manifest), projectBindings(ds), projectSmartObjects(ds), sharedMeshLibrary(loader, ds)]),
    fetchRequiredJson<MatrixDocument>(ds.matrix, MATRIX_DOCUMENT_LABEL, validateMatrixDocument), ds.derivedPaths.bom ? fetchRequiredJson<BomSource>(ds.derivedPaths.bom, BOM_DOCUMENT_LABEL) : null,
    readPartNames(ds.base, ds.partNames !== false), fetchGuide(ds.seq || id), fetchBuilderProject(ds.seq || id),
  ]);
  const [manifest = null, bindings, smartObjects = null, asset] = model ?? [], library = buildMeshLib(asset?.scene ?? new THREE.Group());
  if (asset) await overlayProjectMembers(library, ds.project, ds.base);
  const matrix = reconcileMatrixWithManifest(tree, manifest).document, sizes = await readSizes(id, matrix, ds.base), alone = code ? readBuildCode(matrix, code) : undefined;
  if (code && !alone) throw new Error(id + ' has no build ' + code);
  if (sizes?.failure) throw sizes.failure;
  if (alone) applySizeKeys(matrix, alone.config, alone.size, matrix.dimensions);
  const cell = asset || ds.generated ? buildShared(manifestParts(manifest), library, { id, registry }) : undefined;
  if (cell) cell.visible = false;
  return {
    id, ds, registry, cell, manifest, materialBindings: bindingsOf(bindings), smartObjects, matrix, guide, bom, partNames, sizes, geometryMeta, geometryAppearances,
    drawnByGuide: partsInEveryVariant(borrowedParts(id), matrix, part => registry.get(occurrenceRegistryKey(part))),
    ...(alone ? { fixed: { config: alone.config, size: effectiveDimensionValues(matrix, alone.size, alone.config, matrix.dimensions) } } : {}),
  };
}

export async function loadPartners(loader: BootLoader): Promise<void> {
  setPartners([]);
  const chosen = routeProjects(readBuilderRoute()), guide = currentProjectKey(), lease = projectLease();
  const beside = chosen.length > 1 ? undefined : pairs.flatMap(pair => pair.assemble ?? []).find(({ project, partner, alone }) => project === guide && alone && rowOf(partner) && !rowOf(partner)?.generated);
  try {
    const partners = await Promise.all((beside ? [beside.partner] : chosen.filter(id => id !== guide)).map(id => loadPartner(loader, id, beside?.alone)));
    for (const { ds } of partners) for (const generator of sceneGenerators()) if (generator.applies(ds)) await generator.load({ ds, models: projectModelLoader(loader, ds) });
    if (!lease.current()) throw new Error('Project changed while loading.');
    for (const { cell } of partners) if (cell) ST.spreadRoot.add(cell);
    setPartners(partners);
  } catch (error) {
    if (!beside || !lease.current()) throw error;
    console.error('The guide plays without ' + beside.partner, error);
  }
}
