import { existsSync, readFileSync } from 'node:fs';
import { resolve as pathResolve } from 'node:path';
import { partnerModel } from '../scene_assets.ts';
import { BUILDER_FILES, areaFolderRel, projectFolderRel, settingsWithProjects, sourceFile } from '../project_files.ts';
import * as THREE from 'three';
import { ST } from '../../core/state.js';
import { setCursor } from '../../core/state-cursor.js';
import { setConfiguration } from '../../core/state-configuration.js';
import { setBuilderDocs } from '../../core/state-builder-docs.js';
import { setAuthored, type AUTHORED_STATE } from '../../core/state-authored.js';
import { MATRIX_STATE, setMatrix } from '../../core/state-matrix.js';
import { SEQUENCE_STATE, setSequence } from '../../core/state-sequence.js';
import { modelSlotTarget, setModel } from '../../core/state-model.js';
import { setProject } from '../../core/state-project.js';
import { canonicalSequence, hydrateTimelineRuntime, sequenceSmartObjects, type TimelineSequence } from '../../core/stage-timeline.js';
import { cartStationResolverFromManifest, setCartStationResolver } from '../../core/carts.js';
import { buildShared } from '../../core/loader.js';
import { reconcileMatrixWithManifest } from '../../core/matrix-seed.js';
import { syncNarrationDuplicateRegistry } from '../../core/narration-duplicates.js';
import { registerSmartObjectDriver, syncSmartObjectRegistry, type SmartObjectDriver } from '../../core/smart-objects.js';
import { codePositions, configCode, matrixBuildConfigs, singleBuildMatrix, type BuildConfig } from '../../core/build-lanes.js';
import { buildSpecFromMatrix, type MatrixDocument } from '../../core/build-resolve.js';
import { defCfg, normalizeCfg } from '../../core/config-resolve.js';
import { occurrenceRegistryKey } from '../../core/util.js';
import type { ManifestEntry, ManifestPart } from '../../core/bom.js';
import type { MeshLibrary } from '../../core/meshlib.js';
import type { MeshFrame } from '../../core/placement.js';
import { openSceneAsset, sceneAssetDescriptors, sceneOccurrences, type SceneCells } from '../../core/scene-assets.js';
import { contextGeneratorByKind, scenePlacementMatrix } from '../../core/project-plugins.js';

export { occurrenceRegistryKey };

type Descriptor = { extends?: string;[key: string]: unknown };
type DescriptorDoc = { format?: string; descriptors?: Record<string, Descriptor> };
type BuilderSettings = { withheldSurfacePaths?: unknown;[key: string]: unknown };
type SequenceDocument = { seq: TimelineSequence & { [field: string]: unknown }; _rev?: number; rev?: number };
type CensusPart = ManifestPart & { meshFrame?: MeshFrame; narrationOnly?: boolean; sceneAsset?: { descriptor: string; cells?: SceneCells } };
type CensusManifest = Record<string, ManifestEntry & { parts?: CensusPart[] }>;

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function stubDriver(descriptors: DescriptorDoc, geometry: THREE.BufferGeometry): SmartObjectDriver {
  const table = descriptors.descriptors ?? {};
  return {
    create({ record }) {
      const own = table[record.descriptor];
      const descriptor = own?.extends ? { ...table[own.extends], ...own } : own;
      const gen = contextGeneratorByKind(record.kind);
      if (gen) {
        if (gen.specProblems(record.context).length) return null;
      } else if (record.context !== undefined || !descriptor) {
        return null;
      }
      return { meshes: [new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())], apply() {} };
    },
  };
}

export function bootHeadlessBuilder(project: string, options: { sequenceDoc?: unknown; root?: string; smartObjects?: unknown; projectDir?: string; sequenceFile?: string; onRead?: (file: string) => void } = {}) {
  const root = options.root ?? '.';
  const text = (rel: string): string => {
    const file = pathResolve(sourceFile(root, rel));
    options.onRead?.(file);
    return readFileSync(file, 'utf8');
  };
  const projectDir = options.projectDir ?? projectFolderRel(project).replace(/\/$/, '');
  const manifest = JSON.parse(text(`${projectDir}/manifest.json`)) as CensusManifest;
  const matrix = JSON.parse(text(`${projectDir}/decision_matrix.json`)) as MatrixDocument;
  const sequenceDoc = (options.sequenceDoc || JSON.parse(text(options.sequenceFile ?? `${areaFolderRel('sequence')}${project}.json`))) as SequenceDocument;
  const settingsPath = pathResolve(sourceFile(root, BUILDER_FILES.settings));
  const settings = settingsWithProjects(existsSync(settingsPath) ? JSON.parse(text(BUILDER_FILES.settings)) as Record<string, unknown> : {}) as BuilderSettings;
  const descriptorPath = `${projectDir}/smart_objects.json`;
  if (options.smartObjects == null) options.onRead?.(pathResolve(sourceFile(root, descriptorPath)));
  const descriptors: DescriptorDoc = options.smartObjects != null ? structuredClone(options.smartObjects)
    : existsSync(pathResolve(sourceFile(root, descriptorPath))) ? JSON.parse(text(descriptorPath)) as DescriptorDoc : { format: 'monolith-smart-objects-v1', descriptors: {} };

  setModel('MANIFEST', manifest);
  setProject('dsKey', project);
  setProject('projKey', project);
  setCartStationResolver(cartStationResolverFromManifest(manifest));
  setAuthored('AUTHORED', {} as typeof AUTHORED_STATE.AUTHORED);
  setModel('BUILD', null);
  setModel('VIEW_BUILD', null);
  setCursor('previewVariant', null);
  setModel('smartObjectDescriptors', descriptors);

  const sourceParts = Object.entries(sceneAssetDescriptors(descriptors)).flatMap(([id, descriptor]) =>
    sceneOccurrences(id, descriptor, openSceneAsset(JSON.parse(text(descriptor.asset)), id => partnerModel(root, id)), scenePlacementMatrix(descriptor.placement)).map(part => ({
      ...part, narrationOnly: true, sceneAsset: { descriptor: id, ...(descriptor.buildCells ? { cells: descriptor.buildCells } : {}) },
    })));
  const entries = Object.entries(manifest).map(([vkey, info]): [string, { parts: CensusPart[] }] => [
    vkey,
    { parts: [...(Array.isArray(info?.parts) ? info.parts : []), ...sourceParts].map(p => (Array.isArray(p.m) && p.m.length === 16 ? p : { ...p, m: IDENTITY })) },
  ]);
  const geometry = new THREE.BufferGeometry();
  const stub = [{ geom: geometry, mat: new THREE.MeshBasicMaterial(), meshIndex: 0 }];
  const library = { get: () => stub } as unknown as MeshLibrary;
  const slots = modelSlotTarget();
  slots.registry = new Map();
  slots.cells = [];
  slots.variants = [];
  const target = { ...slots, anchor: false };
  const prevSpread = ST.spreadRoot, prevM4 = ST._m4;
  ST.spreadRoot = new THREE.Group();
  ST._m4 = prevM4 ?? new THREE.Matrix4();
  try {
    buildShared(entries, library, target);
    ST.spreadRoot.clear();
  } finally {
    ST.spreadRoot = prevSpread;
    ST._m4 = prevM4;
  }
  for (const entry of slots.registry.values()) if (entry.m === IDENTITY) entry.m = undefined;
  Object.assign(slots, { VARIANT_INDEX: target.VARIANT_INDEX, nVar: target.nVar, OCCURRENCE_SLOTS: target.OCCURRENCE_SLOTS, OCCURRENCE_SLOT_REP: target.OCCURRENCE_SLOT_REP });

  const reconciled = reconcileMatrixWithManifest(matrix, manifest);
  setMatrix('MAT', reconciled.document);
  setSequence('SEQ', hydrateTimelineRuntime(canonicalSequence(sequenceDoc.seq)));
  setSequence('seqRev', 1);
  const duplicates = syncNarrationDuplicateRegistry(SEQUENCE_STATE.SEQ);
  for (const { record } of sequenceSmartObjects(SEQUENCE_STATE.SEQ)) registerSmartObjectDriver(record.kind, stubDriver(descriptors, geometry));
  const smart = syncSmartObjectRegistry(SEQUENCE_STATE.SEQ);
  setBuilderDocs('_deliv', {});
  setConfiguration('treeCfg', defCfg());
  normalizeCfg();

  const axisIds = codePositions(MATRIX_STATE.MAT);
  const codeOf = (config: BuildConfig) => configCode(reconciled.document, config);
  let configs: BuildConfig[] | undefined, byCode: Map<string, BuildConfig> | undefined;
  const buildConfigs = () => configs ??= singleBuildMatrix(reconciled.document) ? [{}] : matrixBuildConfigs(reconciled.document);
  const codeIndex = () => byCode ??= new Map(buildConfigs().map(config => [codeOf(config), config]));
  const specs = new Map<string, NonNullable<ReturnType<typeof buildSpecFromMatrix>>>();

  return {
    manifest, matrix: MATRIX_STATE.MAT, sequenceDoc, settings, descriptors, duplicates, smart,
    matrixChanged: reconciled.changed, axisIds, codeOf,
    get configs() { return buildConfigs(); },
    get byCode() { return codeIndex(); },
    rev: sequenceDoc._rev ?? sequenceDoc.rev ?? null,
    applyCode(code: string) {
      const config = codeIndex().get(code);
      if (!config) throw new Error('configuration ' + code + ' is not an allowed build');
      const spec = specs.get(code) ?? buildSpecFromMatrix(config);
      if (!spec) throw new Error('no build spec for ' + code);
      specs.set(code, spec);
      setModel('BUILD', spec);
      setModel('VIEW_BUILD', null);
      return spec;
    },
    clearBuild() {
      setModel('BUILD', null);
      setModel('VIEW_BUILD', null);
    },
  };
}
