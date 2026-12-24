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
import { GUIDE_STATE, setGuide } from '../../core/state-guide.js';
import type { BuildGuide, Guide } from '../../core/guide.ts';
import { MATRIX_STATE, setMatrix } from '../../core/state-matrix.js';
import { setModel } from '../../core/state-model.js';
import { setProject } from '../../core/state-project.js';
import { buildShared } from '../../core/loader.js';
import { reconcileMatrixWithManifest } from '../../core/matrix-seed.js';
import { openGuideOfBuild } from '../../core/open-guide.js';
import { registerSmartObjectDriver, syncSmartObjectRegistry, type SmartObjectDriver } from '../../core/smart-objects.js';
import { codePositions, configCode, matrixBuildConfigs, singleBuildMatrix, type BuildConfig } from '../../core/build-lanes.js';
import { buildSpecFromMatrix, type MatrixDocument } from '../../core/build-resolve.js';
import { defCfg, normalizeCfg } from '../../core/config-resolve.js';
import type { ManifestEntry, ManifestPart } from '../../core/bom.js';
import type { MeshLibrary } from '../../core/meshlib.js';
import type { MeshFrame } from '../../core/placement.js';
import { sceneOccurrences } from '../../core/placement.js';
import { openSceneAsset, sceneAssetDescriptors } from '../../core/scene-assets.js';
import { contextGeneratorByKind, scenePlacementMatrix } from '../../core/project-plugins.js';
import { syncSceneAssetSeats } from '../../core/scene-asset-runtime.js';
import { NO_GUIDE, readGuide } from '../guide_file.ts';
import type { PlayerModel } from './player_model.ts';

type Descriptor = { extends?: string;[key: string]: unknown };
type DescriptorDoc = { format?: string; descriptors?: Record<string, Descriptor> };
type BuilderSettings = { withheldSurfacePaths?: unknown;[key: string]: unknown };
type CensusPart = ManifestPart & { meshFrame?: MeshFrame; narrationOnly?: boolean; sceneAsset?: { descriptor: string } };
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

export function bootHeadlessBuilder(project: string, options: { guide?: Guide; root?: string; smartObjects?: unknown; projectDir?: string; guideFile?: string; model?: PlayerModel; onRead?: (file: string) => void } = {}) {
  const root = options.root ?? '.';
  const text = (rel: string): string => {
    const file = pathResolve(sourceFile(root, rel));
    options.onRead?.(file);
    return readFileSync(file, 'utf8');
  };
  const projectDir = options.projectDir ?? projectFolderRel(project).replace(/\/$/, '');
  const manifest = JSON.parse(text(`${projectDir}/manifest.json`)) as CensusManifest;
  const matrix = JSON.parse(text(`${projectDir}/decision_matrix.json`)) as MatrixDocument;
  const guideFile = options.guideFile ?? `${areaFolderRel('sequence')}${project}.json`, guide = options.guide ?? (existsSync(pathResolve(sourceFile(root, guideFile))) ? readGuide(text(guideFile), guideFile) : NO_GUIDE);
  const settingsPath = pathResolve(sourceFile(root, BUILDER_FILES.settings));
  const settings = settingsWithProjects(existsSync(settingsPath) ? JSON.parse(text(BUILDER_FILES.settings)) as Record<string, unknown> : {}) as BuilderSettings;
  const descriptorPath = `${projectDir}/smart_objects.json`, { model } = options;
  if (!model && options.smartObjects == null) options.onRead?.(pathResolve(sourceFile(root, descriptorPath)));
  const descriptors: DescriptorDoc = model ? model.descriptors as DescriptorDoc ?? {} : options.smartObjects != null ? structuredClone(options.smartObjects)
    : existsSync(pathResolve(sourceFile(root, descriptorPath))) ? JSON.parse(text(descriptorPath)) as DescriptorDoc : { format: 'monolith-smart-objects-v1', descriptors: {} };

  setModel('MANIFEST', manifest);
  setProject('dsKey', project);
  setProject('projKey', project);
  setAuthored('AUTHORED', {} as typeof AUTHORED_STATE.AUTHORED);
  setModel('BUILD', null);
  setCursor('cur', 0);
  setCursor('t', 0);
  setModel('smartObjectDescriptors', descriptors);

  const sourceParts = model?.borrowed ?? Object.entries(sceneAssetDescriptors(descriptors)).flatMap(([id, descriptor]) =>
    sceneOccurrences(id, descriptor, openSceneAsset(JSON.parse(text(descriptor.asset)), id => partnerModel(root, id)), scenePlacementMatrix(descriptor.placement)).map(part => ({
      ...part, narrationOnly: true, sceneAsset: { descriptor: id },
    })));
  const parts = [...Object.values(manifest).flatMap(info => info.parts ?? []) as CensusPart[], ...sourceParts].map(p => (Array.isArray(p.m) && p.m.length === 16 ? p : { ...p, m: IDENTITY }));
  const geometry = new THREE.BufferGeometry();
  const stub = [{ geom: geometry, mat: new THREE.MeshBasicMaterial(), meshIndex: 0 }];
  const library = model?.library ?? { get: () => stub } as unknown as MeshLibrary;
  const registry = setModel('registry', new Map()), prevSpread = ST.spreadRoot, prevM4 = ST._m4;
  ST.spreadRoot = new THREE.Group();
  ST._m4 = prevM4 ?? new THREE.Matrix4();
  try {
    buildShared(parts, library);
    ST.spreadRoot.clear();
  } finally {
    ST.spreadRoot = prevSpread;
    ST._m4 = prevM4;
  }
  for (const entry of registry.values()) if (entry.m === IDENTITY) entry.m = undefined;

  const reconciled = reconcileMatrixWithManifest(matrix, manifest);
  setMatrix('MAT', reconciled.document);
  setGuide('GUIDE', guide);
  if (!model) for (const kind of new Set(guide.drawn.map(object => object.kind))) registerSmartObjectDriver(kind, stubDriver(descriptors, geometry));
  const smart = syncSmartObjectRegistry();
  setBuilderDocs('_deliv', {});
  setConfiguration('treeCfg', defCfg());
  normalizeCfg();
  openGuideOfBuild();

  const axisIds = codePositions(MATRIX_STATE.MAT);
  const codeOf = (config: BuildConfig) => configCode(reconciled.document, config);
  let configs: BuildConfig[] | undefined, byCode: Map<string, BuildConfig> | undefined;
  const buildConfigs = () => configs ??= singleBuildMatrix(reconciled.document) ? [{}] : matrixBuildConfigs(reconciled.document);
  const codeIndex = () => byCode ??= new Map(buildConfigs().map(config => [codeOf(config), config]));
  const opened = new Map<string, { spec: NonNullable<ReturnType<typeof buildSpecFromMatrix>>; open: BuildGuide | null; rev: number }>();
  let revision = GUIDE_STATE.guideRev;
  const reopen = (): void => {
    setGuide('guideRev', revision);
    openGuideOfBuild();
    revision = GUIDE_STATE.guideRev;
  };

  return {
    manifest, matrix: MATRIX_STATE.MAT, guide, settings, descriptors, smart,
    matrixChanged: reconciled.changed, axisIds, codeOf,
    get configs() { return buildConfigs(); },
    get byCode() { return codeIndex(); },
    applyCode(code: string) {
      const config = codeIndex().get(code);
      if (!config) throw new Error('configuration ' + code + ' is not an allowed build');
      let own = opened.get(code);
      if (own) {
        setGuide('OPEN', own.open);
        setGuide('guideRev', own.rev);
        setModel('BUILD', own.spec);
        return own.spec;
      }
      const spec = buildSpecFromMatrix(config);
      if (!spec) throw new Error('no build spec for ' + code);
      setModel('BUILD', spec);
      reopen();
      opened.set(code, own = { spec, open: GUIDE_STATE.OPEN, rev: revision });
      return spec;
    },
    seatBuild(code: string) {
      const config = codeIndex().get(code) ?? {};
      setConfiguration('treeCfg', config);
      syncSceneAssetSeats(config);
      if (!guide.drawn.length) return;
      syncSmartObjectRegistry();
      setGuide('guideRev', ++revision);
      const own = opened.get(code);
      if (own) own.rev = revision;
    },
    clearBuild() {
      opened.clear();
      setModel('BUILD', null);
      reopen();
    },
  };
}
