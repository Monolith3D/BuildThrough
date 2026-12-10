import { existsSync, readFileSync } from 'node:fs';
import { resolve as pathResolve } from 'node:path';
import { BUILDER_FILES, areaFolderRel, projectFolderRel, settingsWithProjects, sourceFile } from '../project_files.ts';
import * as THREE from 'three';
import { setCursor } from '../../core/state-cursor.js';
import { setConfiguration } from '../../core/state-configuration.js';
import { setBuilderDocs } from '../../core/state-builder-docs.js';
import { setAuthored } from '../../core/state-authored.js';
import type { AUTHORED_STATE } from '../../core/state-authored.js';
import { MATRIX_STATE, setMatrix } from '../../core/state-matrix.js';
import { SEQUENCE_STATE, setSequence } from '../../core/state-sequence.js';
import { MODEL_STATE, modelSlotTarget, setModel } from '../../core/state-model.js';
import { setProject } from '../../core/state-project.js';
import { canonicalSequence, hydrateTimelineRuntime, sequenceSmartObjects } from '../../core/stage-timeline.js';
import { cartStationResolverFromManifest, setCartStationResolver } from '../../core/carts.js';
import { indexOccurrenceSlots, occPosKey } from '../../core/instance.js';
import { reconcileMatrixWithManifest } from '../../core/matrix-seed.js';
import { syncNarrationDuplicateRegistry } from '../../core/narration-duplicates.js';
import { registerSmartObjectDriver, syncSmartObjectRegistry } from '../../core/smart-objects.js';
import { codePositions, configCode, matrixBuildConfigs, singleBuildMatrix } from '../../core/build-lanes.js';
import { buildSpecFromMatrix } from '../../core/build-resolve.js';
import { defCfg, normalizeCfg } from '../../core/config-resolve.js';
import { fGroupOf } from '../../core/util.js';
import { at } from '../../core/checked.js';
import type { BuildConfig } from '../../core/build-lanes.js';
import type { SmartObjectDriver } from '../../core/smart-objects.js';
import type { ManifestEntry, ManifestPart } from '../../core/bom.js';
import type { MatrixDocument } from '../../core/build-resolve.js';
import { effectiveMatrixMm, type MeshFrame } from '../../core/placement.js';
import { readSceneAsset, sceneAssetDescriptors, sceneOccurrences, type SceneCells } from '../../core/scene-assets.js';
import { scenePlacementMatrix } from '../../core/z-corner.js';
import { FRAME_CONTEXT_KIND, frameContextSpecProblems } from '../../core/frame-context.js';
import type { TimelineSequence } from '../../core/stage-timeline.js';

const reader=(root: string, onRead?: (file: string)=>void)=>(rel: string)=>{ const file=pathResolve(sourceFile(root, rel)); onRead?.(file); return readFileSync(file,'utf8'); };
const sani3=(s: unknown)=>String(s||'').replace(/\s/g,'_').replace(/[\[\]\.:\/]/g,'');
export const occurrenceRegistryKey=(id: unknown)=>'occ|'+sani3(id);
const secOf=(p: unknown)=>{ const parts=String(p||'').split('+'); return parts.length>1?at(parts,0):''; };

type Descriptor={extends?: string; [key: string]: unknown};
type DescriptorDoc={format?: string; descriptors?: Record<string, Descriptor>};
type BuilderSettings={withheldSurfacePaths?: unknown; [key: string]: unknown};
type SequenceDocument={seq: TimelineSequence&{[field: string]: unknown}; _rev?: number; rev?: number};
type CensusPart=ManifestPart&{meshFrame?: MeshFrame; narrationOnly?:boolean; sceneAsset?:{descriptor:string;cells?:SceneCells}};
type CensusManifest=Record<string, ManifestEntry&{parts?: CensusPart[]}>;
type PoolRecord={part: CensusPart; members: Set<number>; registryKey: string};

function descriptorOf(descriptors: DescriptorDoc|null|undefined, id: string){
  const table=descriptors?.descriptors??{};
  const own=table[id];
  if(!own) return null;
  return own.extends ? {...table[own.extends], ...own} : own;
}

function stubDriver(descriptors: DescriptorDoc, geometry: THREE.BufferGeometry): SmartObjectDriver {
  return {
    create({record}){
      const descriptor=descriptorOf(descriptors, record.descriptor);
      if(record.kind===FRAME_CONTEXT_KIND){
        if(frameContextSpecProblems(record.context).length) return null;
      }else if(!descriptor) return null;
      const mesh=new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
      return {meshes:[mesh], apply(){}};
    }
  };
}

export function bootHeadlessBuilder(project: string, options: {sequenceDoc?: unknown; root?: string; smartObjects?: unknown; projectDir?: string; sequenceFile?: string; onRead?: (file: string)=>void}={}){
  const root=options.root??'.';
  const text=reader(root, options.onRead);
  const projectDir=options.projectDir??projectFolderRel(project).replace(/\/$/, '');
  const manifest=JSON.parse(text(`${projectDir}/manifest.json`)) as CensusManifest;
  const matrix=JSON.parse(text(`${projectDir}/decision_matrix.json`)) as MatrixDocument;
  const sequenceDoc=(options.sequenceDoc||JSON.parse(text(options.sequenceFile??`${areaFolderRel('sequence')}${project}.json`))) as SequenceDocument;
  const settings=settingsWithProjects(JSON.parse(text(BUILDER_FILES.settings)) as Record<string, unknown>) as BuilderSettings;
  const descriptorPath=`${projectDir}/smart_objects.json`;
  if(options.smartObjects==null) options.onRead?.(pathResolve(sourceFile(root, descriptorPath)));
  const descriptors: DescriptorDoc=options.smartObjects!=null?structuredClone(options.smartObjects)
    :existsSync(pathResolve(sourceFile(root, descriptorPath)))?JSON.parse(text(descriptorPath)) as DescriptorDoc:{format:'monolith-smart-objects-v1',descriptors:{}};

  setModel('MANIFEST', manifest); setProject('dsKey', project); setProject('projKey', project);
  setCartStationResolver(cartStationResolverFromManifest(manifest));
  setAuthored('AUTHORED', {} as typeof AUTHORED_STATE.AUTHORED); setModel('BUILD', null); setModel('VIEW_BUILD', null); setCursor('previewVariant', null);
  setModel('smartObjectDescriptors', descriptors);

  const sourceParts=Object.entries(sceneAssetDescriptors(descriptors)).flatMap(([id,descriptor])=>{
    const asset=readSceneAsset(JSON.parse(text(descriptor.asset)));
    return sceneOccurrences(id,descriptor,asset,scenePlacementMatrix(descriptor.placement)).map(part=>({
      ...part,narrationOnly:true,sceneAsset:{descriptor:id,...(descriptor.buildCells?{cells:descriptor.buildCells}:{})}
    }));
  });
  const entries=Object.entries(manifest);
  const pool=new Map<string, PoolRecord>();
  entries.forEach(([,info],variantIndex)=>{
    [...(Array.isArray(info?.parts)?info.parts:[]),...sourceParts].forEach(part=>{
      const occurrenceId=String(part.occId||occPosKey(part));
      const registryKey=occurrenceRegistryKey(occurrenceId);
      let record=pool.get(occurrenceId);
      if(!record){ record={part, members:new Set<number>(), registryKey}; pool.set(occurrenceId, record); }
      record.members.add(variantIndex);
    });
  });
  setModel('registry', new Map());
  pool.forEach(record=>{
    const part=record.part;
    const representative=record.members.values().next().value;
    if(representative===undefined) return;
    const name=part.name||(part.rel&&part.rel[part.rel.length-1])||part.comp||part.componentId||part.geomId||record.registryKey;
    const section=part.sec||secOf(part.path||part.sourcePath||'');
    MODEL_STATE.registry.set(record.registryKey,{
      meshes:[], name, comp:part.comp||part.componentId||part.geomId||name,
      occId:part.occId||'', geomId:part.geomId||'', componentId:part.componentId||'',
      vi:representative, members:record.members, cfgVars:null, vkey:at(entries,representative)[0],
      label:'', cfg:part.cfg||{}, sec:section, fgroup:part.fgroup||fGroupOf(section),
      ungrouped:!!part.ungrouped, c:part.c, m:part.m,
      ...(part.narrationOnly?{narrationOnly:true}:{}),...(part.sceneAsset?{sceneAsset:part.sceneAsset}:{}),
      ...(part.meshFrame?{meshFrame:part.meshFrame}:{}),
      path:part.path||'', sourcePath:part.sourcePath||part.path||''
    });
  });
  indexOccurrenceSlots(MODEL_STATE.registry);

  const geometry=new THREE.BufferGeometry();
  setModel('cells', []); modelSlotTarget().variants = [];
  entries.forEach(([vkey],variantIndex)=>{
    const cell=new THREE.Group();
    MODEL_STATE.cells[variantIndex]={group:cell, root:cell};
    const keys: string[]=[];
    pool.forEach(record=>{
      if(!record.members.has(variantIndex)) return;
      keys.push(record.registryKey);
      const mesh=new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
      if(record.part.narrationOnly){
        const matrix=effectiveMatrixMm(record.part);
        new THREE.Matrix4().set(...matrix as Parameters<THREE.Matrix4['set']>).decompose(mesh.position,mesh.quaternion,mesh.scale);
        mesh.visible=false;
      }
      mesh.userData.partKey=record.registryKey;
      mesh.userData.cellVi=variantIndex;
      mesh.userData.geometryMeshIndex=0;
      mesh.userData.seat=mesh.position.clone();
      cell.add(mesh);
      MODEL_STATE.registry.get(record.registryKey)?.meshes.push(mesh);
    });
    MODEL_STATE.variants[variantIndex]={vi:variantIndex, vkey, label:String(vkey).replace(/:\d+$/,'').replace(/[_-]+/g,' '), keys};
  });
  setModel('VARIANT_INDEX', entries.map(([vkey],vi)=>({vi, vkey, cfg:{}})));
  setModel('nVar', entries.length);

  const reconciled=reconcileMatrixWithManifest(matrix, manifest);
  setMatrix('MAT', reconciled.document);

  setSequence('SEQ', hydrateTimelineRuntime(canonicalSequence(sequenceDoc.seq)));
  setSequence('seqRev', 1);
  const duplicates=syncNarrationDuplicateRegistry(SEQUENCE_STATE.SEQ);
  for(const {record} of sequenceSmartObjects(SEQUENCE_STATE.SEQ)) registerSmartObjectDriver(record.kind, stubDriver(descriptors, geometry));
  const smart=syncSmartObjectRegistry(SEQUENCE_STATE.SEQ);

  setBuilderDocs('_deliv', {});
  setConfiguration('treeCfg', defCfg()); normalizeCfg();

  const axisIds=codePositions(MATRIX_STATE.MAT);
  const codeOf=(config: BuildConfig)=>configCode(reconciled.document, config);
  let configs: BuildConfig[]|undefined;
  let byCode: Map<string,BuildConfig>|undefined;
  const buildConfigs=()=>configs??=singleBuildMatrix(reconciled.document)?[{}]:matrixBuildConfigs(reconciled.document);
  const codeIndex=()=>byCode??=new Map(buildConfigs().map(config=>[codeOf(config), config]));
  const specs=new Map<string, NonNullable<ReturnType<typeof buildSpecFromMatrix>>>();

  return {
    manifest, matrix:MATRIX_STATE.MAT, sequenceDoc, settings, descriptors, duplicates, smart,
    matrixChanged:reconciled.changed, axisIds, codeOf,
    get configs(){ return buildConfigs(); },
    get byCode(){ return codeIndex(); },
    rev:sequenceDoc._rev??sequenceDoc.rev??null,
    applyCode(code: string){
      const config=codeIndex().get(code);
      if(!config) throw new Error('configuration '+code+' is not an allowed build');
      const spec=specs.get(code)??buildSpecFromMatrix(config);
      if(!spec) throw new Error('no build spec for '+code);
      specs.set(code, spec);
      setModel('BUILD', spec); setModel('VIEW_BUILD', null);
      return spec;
    },
    clearBuild(){ setModel('BUILD', null); setModel('VIEW_BUILD', null); }
  };
}
