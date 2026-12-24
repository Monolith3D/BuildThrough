import { bundleLacksData, fetchData } from './data-transport.js';
import { knowSizes, loadMeshes, loadShapes, meshOfPart, missingShapes, openModel, takeArrivals, type ShownDownload } from './build-geometry.js';
import type { ModelLoader } from './model-files.js';
import { fetchProjectPayload } from './project-payload.js';
import { MATRIX_STATE } from './state-matrix.js';
import { loadPartNames, readPartNames } from './part-names.js';
import { ST } from './state.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { currentProjectKey, PROJECT_STATE, projectLease } from './state-project.js';
import { readBuildCode } from './pairs.js';
import { pairs } from './project-selector.js';
import { readBuilderRoute, routeProjects } from './builder-route.js';
import { fetchBuilderProject } from './builder-project.js';
import { fetchGuide } from './guide-load.js';
import { applySizeKeys, configurableMatrix, effectiveDimensionValues } from './dimensions.js';
import { MATRIX_DOCUMENT_LABEL, validateMatrixDocument, type MatrixDocument } from './matrix-document.js';
import { reconcileMatrixWithManifest } from './matrix-seed.js';
import { readSizes, SIZE_UNAVAILABLE_NOTICE, sizeUndrawn } from './sizing.js';
import { allPartners, currentBuild, openProject, setPartners, type Build, type LoadedProject } from './build-projects.js';
import { partsInEveryVariant } from './matrix-selection-domain.js';
import { occurrenceRegistryKey } from './util.js';
import './edge-fade.js';
import { applyMaterials, loadLook, setupLight } from './appearance.js';
import { documentRefusal } from './doc-check.js';
import { loadBuilderCopy } from './builder-copy.js';
import { openGuideOfBuild } from './open-guide.js';
import { showNotice } from './status-chrome.js';
import { buildShared } from './loader.js';
import { MEMBERS_FILE, generatedMembersFor, loadMemberSections, overlayGeneratedMembers, parseMemberSpecs, setGeneratedMembers } from './generated-members.js';
import type { SectionProfile } from './profile-sweep.js';
import { DATASETS, sourceProjectOf, type DatasetRow } from './datasets.js';
import { PROJECTS } from './projects.js';
import { buildMeshLib, centerCells, type MeshLibrary } from './meshlib.js';
import * as THREE from 'three';
import type { BuildSpec } from './build-resolve.js';
import { syncFaceAppearances, type FaceGroupCatalog } from './face-highlights.js';
import { refreshTransparentEdges } from './transparent-material.js';
import { invalidate } from './instance.js';
import { BOM_DOCUMENT_LABEL, MANIFEST_DOCUMENT_LABEL, manifestParts, validateManifestDocument, type BomSource, type ManifestDocument } from './bom.js';
import { ensureBrowserPlugins, loadSitePlugins, sceneGenerators, type SceneGeneratorPlugin } from './project-plugins.js';
import { BUILDER_DOCS_STATE } from './state-builder-docs.js';
import { borrowedParts, loadSceneAssetLibrary, syncSceneAssetSeats } from './scene-asset-runtime.js';
import { stepAdapterFor } from './step-assembly/adapters/index.js';

interface BootHooks {
  loadProjectData: () => Promise<void>;
  fitAll: () => void;
  loadGuide: () => Promise<void>;
  downloading?: (progress: ShownDownload) => void;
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

const sized = async (ds: DatasetRow): Promise<null> => {
  knowSizes(await fetchProjectPayload(ds.base));
  return null;
};
const openProjects = new Map<string, Promise<{ manifest: ManifestDocument; scene: THREE.Object3D }>>();
function projectModel(loader: ModelLoader, ds: DatasetRow): Promise<{ manifest: ManifestDocument; scene: THREE.Object3D }> {
  const id = String(ds.project), known = openProjects.get(id);
  if (known) return known;
  const manifest = projectManifest(ds.manifest), parts = manifest.then(doc => manifestParts(doc).map(part => [part.occId ?? '', meshOfPart(part)] as const));
  const model = Promise.all([manifest, openModel(loader, id, [ds.lib, ...ds.libParts ?? []], parts), sized(ds)]).then(([doc, { scene }]) => ({ manifest: doc, scene }));
  openProjects.set(id, model);
  model.catch(() => { openProjects.delete(id); });
  return model;
}
const rowOf = (project: string): DatasetRow | undefined => DATASETS[PROJECTS[project]?.sets[0] || ''];
function partnerModel(loader: ModelLoader, project: string) {
  const ds = rowOf(project);
  if (!ds?.lib) throw new Error('This guide needs parts of ' + project + ', which this site does not include.');
  return projectModel(loader, ds);
}
const filesOf = (ds: Pick<DatasetRow, 'modelChunks'>, path: string): readonly [string, ...string[]] => {
  const key = path.replace(/^\.\//, ''), [first = key, ...rest] = ds.modelChunks?.[key] ?? [];
  return [first, ...rest];
};
export const projectModelLoader = (loader: ModelLoader, ds: Pick<DatasetRow, 'modelChunks'>): ModelLoader => ({ loadAsync: path => loader.loadAsync(filesOf(ds, path)[0]) });

function syncGenerators(phase: SceneGeneratorPlugin['phase'], build: Build): boolean {
  let changed = false;
  for (const generator of sceneGenerators(phase)) for (const project of build.projects) if (project.cell && generator.applies(project.ds) && generator.sync({ build, project }).registryChanged) changed = true;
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
    const afterFrames = () => {
      ST._resizeDirty = true;
      invalidate();
      if (delay) setTimeout(finish, delay); else finish();
    };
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

async function overlayProjectMembers(library: MeshLibrary, ds: DatasetRow): Promise<void> {
  const key = sourceProjectOf(ds), root = String(ds.base ?? '');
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
    const [sections] = await Promise.all([
      loadMemberSections(specs, path => fetchRequiredJson<SectionProfile>(path, 'Traced section')),
      loadMeshes(key, specs.flatMap(spec => (spec.fasteners ?? []).map(fastener => fastener.library))),
    ]);
    const report = overlayGeneratedMembers(library, specs, sections);
    if (report.missing.length) console.error('[members] not drawn, their section did not load:', report.missing.join(', '));
    if (report.replaced.length) console.warn('[members] the library still stores exported meshes for:', report.replaced.join(', '));
    if (report.fastenersMissing.length) console.warn('[members] drawn without their fasteners:', report.fastenersMissing.join(', '));
  } catch (error) { console.error('[members] generated members could not be drawn', error); }
}

const projectManifest = (path: string) => fetchRequiredJson<ManifestDocument>(path, MANIFEST_DOCUMENT_LABEL, validateManifestDocument);
const projectBindings = (ds: DatasetRow) => ds.materialBindings ? fetchRequiredJson<{ bindings: Record<string, string> }>(ds.materialBindings, 'Project material bindings', doc => objectDoc(doc) && objectDoc(doc.bindings) ? [] : ['bindings: must be an object of source material -> library material']) : Promise.reject<{ bindings: Record<string, string> }>(new Error('Project material bindings path is missing'));
const projectSmartObjects = (ds: DatasetRow) => fetchOptionalJson<unknown>(ds.smartObjects, 'Project smart objects', null, doc => objectDoc(doc) && doc.format === 'monolith-smart-objects-v1' && objectDoc(doc.descriptors) ? [] : ['must be a monolith-smart-objects-v1 document with a descriptors object']);

async function loadBelts(doc: unknown, { base }: DatasetRow): Promise<void> {
  if (!hasBeltDescriptor(doc)) return;
  const [belts] = await Promise.all([import('./belt-driver/index.js'), ...[...beltModelsOf(doc)].filter(m => m !== 'path-belt').map(m => ensureBrowserPlugins('belt:' + m))]);
  await belts.loadBeltDescriptorData(doc, base, url => fetchRequiredJson<unknown>(url, 'Belt paths'));
}

export async function loadDataset(loader: ModelLoader, hooks: BootHooks): Promise<void> {
  if (!PROJECT_STATE.DS || PROJECT_STATE.DS.empty) {
    setModel('MATERIAL_BINDINGS', {});
    setModel('FACE_GROUPS', { format: 'monolith-face-groups-v1', groups: {} });
    setModel('smartObjectDescriptors', null);
    setModel('MANIFEST', null);
    return;
  }
  const project = projectLease();
  const owned = () => { if (!project.current()) throw new Error('Project load superseded'); };
  const [{ manifest, scene }, materialBindingDoc, faceGroupDoc, smartObjectDoc] = await Promise.all([
    projectModel(loader, PROJECT_STATE.DS),
    projectBindings(PROJECT_STATE.DS),
    fetchOptionalJson<FaceGroupCatalog>(PROJECT_STATE.DS.faceGroups, 'Project face groups', { format: 'monolith-face-groups-v1', groups: {} }, doc => objectDoc(doc) && doc.format === 'monolith-face-groups-v1' && objectDoc(doc.groups) ? [] : ['must be a monolith-face-groups-v1 document with a groups object']),
    projectSmartObjects(PROJECT_STATE.DS),
  ]);
  owned();
  setModel('MATERIAL_BINDINGS', bindingsOf(materialBindingDoc));
  setModel('FACE_GROUPS', faceGroupDoc);
  setModel('smartObjectDescriptors', smartObjectDoc);
  setModel('MANIFEST', manifest);
  const library = buildMeshLib(scene);
  await overlayProjectMembers(library, PROJECT_STATE.DS);
  owned();
  await loadBelts(smartObjectDoc, PROJECT_STATE.DS);
  owned();
  await loadSitePlugins();
  owned();
  const narration = await loadSceneAssetLibrary(smartObjectDoc, url => fetchRequiredJson<unknown>(url, 'Scene asset'), (url, parts) => openModel(loader, url, filesOf(PROJECT_STATE.DS, url), Promise.resolve(parts.map(part => [part.id, meshOfPart(part)] as const))), library, project => partnerModel(loader, project));
  owned();
  (window as Window & { __meshLib?: MeshLibrary }).__meshLib = library;
  buildShared([...manifestParts(manifest), ...narration], library);
  const ds = PROJECT_STATE.DS;
  const pluginNeeds: string[] = [];
  if (ds.generated) pluginNeeds.push('generator:' + String(ds.generated));
  if (ds.stepAdapter && !stepAdapterFor(String(ds.project || ds.id || 'project'), ds)) pluginNeeds.push('step:' + String(ds.stepAdapter));
  if (pluginNeeds.length) {
    await Promise.all(pluginNeeds.map(need => ensureBrowserPlugins(need)));
    owned();
  }
  for (const generator of sceneGenerators()) if (!generator.applies(ds)) generator.dispose();
  await loadPartNames(String(PROJECT_STATE.DS.base || ''), PROJECT_STATE.DS.partNames !== false);
  owned();
  await hooks.loadProjectData();
  owned();
  await loadBuilderCopy();
  owned();
  centerCells();
  await loadLook({ requireMaterialReferences: true });
  owned();
  applyMaterials();
  hooks.fitAll();
  setupLight();
  await hooks.loadGuide();
  owned();
  const { view, code } = readBuilderRoute(), free = configurableMatrix(MATRIX_STATE.MAT), intro = view === 'intro';
  const use = intro && free && BUILDER_DOCS_STATE.INTRO ? 'everything' : free && (intro || view === 'config' || !code) ? 'configure' : 'guide';
  const generated = [ds, ...allPartners().map(partner => partner.ds)].filter(own => sceneGenerators().some(generator => generator.applies(own)));
  const others = generated.flatMap(({ base, modelChunks }) => Object.entries(modelChunks ?? {}).flatMap(([path, files]) => path.startsWith(base) ? files : []));
  await loadShapes(missingShapes(use), hooks.downloading ?? (() => {}), others, async () => {
    for (const own of generated) await Promise.all(sceneGenerators().filter(generator => generator.applies(own)).map(generator => generator.load({ ds: own, models: projectModelLoader(loader, own) })));
  });
  owned();
  takeArrivals();
  geometryArrived();
}

async function loadPartner(loader: ModelLoader, id: string, code?: string): Promise<Omit<LoadedProject, 'role'>> {
  const ds = rowOf(id), registry: LoadedProject['registry'] = new Map();
  if (!ds?.matrix) throw new Error('Missing decision tree for ' + id);
  const [model, tree, bom, partNames, { guide }, { document: { geometryMeta, geometryAppearances } }] = await Promise.all([
    ds.empty ? sized(ds) : Promise.all([projectModel(loader, ds), projectBindings(ds), projectSmartObjects(ds)]),
    fetchRequiredJson<MatrixDocument>(ds.matrix, MATRIX_DOCUMENT_LABEL, validateMatrixDocument), ds.derivedPaths.bom ? fetchRequiredJson<BomSource>(ds.derivedPaths.bom, BOM_DOCUMENT_LABEL) : null,
    readPartNames(ds.base, ds.partNames !== false), fetchGuide(ds.seq || id), fetchBuilderProject(ds.seq || id),
  ]);
  const [{ manifest, scene } = { manifest: null, scene: null }, bindings, smartObjects = null] = model ?? [], library = buildMeshLib(scene ?? new THREE.Group());
  if (scene) await overlayProjectMembers(library, ds);
  await loadBelts(smartObjects, ds);
  const matrix = reconcileMatrixWithManifest(tree, manifest).document, sizes = await readSizes(matrix, ds.base), alone = code ? readBuildCode(matrix, code) : undefined;
  if (code && !alone) throw new Error(id + ' has no build ' + code);
  if (sizes?.failure) throw sizes.failure;
  if (alone) applySizeKeys(matrix, alone.config, alone.size, matrix.dimensions);
  const cell = scene || ds.generated ? buildShared(manifestParts(manifest), library, registry) : undefined;
  if (cell) cell.visible = false;
  return {
    id, ds, registry, cell, manifest, materialBindings: bindingsOf(bindings), smartObjects, matrix, guide, bom, partNames, sizes, geometryMeta, geometryAppearances,
    drawnByGuide: partsInEveryVariant(borrowedParts(), matrix, part => registry.get(occurrenceRegistryKey(part))),
    ...(alone ? { fixed: { config: alone.config, size: effectiveDimensionValues(matrix, alone.size, alone.config, matrix.dimensions) } } : {}),
  };
}

export async function loadPartners(loader: ModelLoader): Promise<void> {
  setPartners([]);
  const chosen = routeProjects(readBuilderRoute()), guide = currentProjectKey(), lease = projectLease();
  const beside = chosen.length > 1 ? undefined : pairs.flatMap(pair => pair.assemble ?? []).find(({ project, partner, alone }) => project === guide && alone && rowOf(partner) && !rowOf(partner)?.generated);
  try {
    const partners = await Promise.all((beside ? [beside.partner] : chosen.filter(id => id !== guide)).map(id => loadPartner(loader, id, beside?.alone)));
    if (!lease.current()) throw new Error('Project changed while loading.');
    for (const { cell } of partners) if (cell) ST.spreadRoot.add(cell);
    setPartners(partners);
  } catch (error) {
    if (!beside || !lease.current()) throw error;
    console.error('The guide plays without ' + beside.partner, error);
  }
}
