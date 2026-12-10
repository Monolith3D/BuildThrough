import type * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BuildConfig } from './build-lanes.js';
import type { ThumbnailCache } from './consumer-thumbs.js';
import type { AppCommand, SaveStatus, UiMode } from './app-control.js';
import type { BuildSpec, MatrixDocument } from './build-resolve.js';
import type { BomDocument, BomItem, ManifestDocument } from './bom.js';
import type { FaceGroupCatalog } from './face-highlights.js';
import type {
  HydratedTimelineSequence,
  TimelineStep,
} from './stage-timeline.js';

export type TimerId = ReturnType<typeof setTimeout>;

export type BuilderSequenceStep = TimelineStep;
export type BuilderSequence = HydratedTimelineSequence;

export interface BuilderHighlightUnit {
  keys: string[];
  win: [number, number];
  name: string;
}

export interface BuilderManualJob extends BuilderHighlightUnit {
  step: number;
  highlightKeys: string[];
  dir: number;
  t0: number;
  dur: number;
  q?: number;
}

export interface BuilderRegistryEntry {
  generatedGroup?:string;
  meshFrame?: import('./placement.js').MeshFrame;
  meshes: THREE.Mesh[];
  narrationOnly?: boolean;
  buildCells?: import('./scene-assets.js').SceneCells;
  sceneAsset?: {descriptor:string;cells?:import('./scene-assets.js').SceneCells};
  narrationStageId?: string;
  narrationPatternId?: string;
  narrationSourceKeys?: string[];
  replacedBySmartObject?: boolean;
  smartObject?: {
    stageId: string;
    record: import('./stage-timeline.js').SmartObjectRecord;
    instances: Map<number, {meshes: THREE.Mesh[]; apply(startState: string, endState: string, progress: number): void; followsCarriers?(): boolean; hasFailed?(): boolean; dispose?(): void; previewObject?(): import('./smart-objects.js').SmartObjectPreview|null}>;
  };
  vi?: number;
  members?: Set<number> | undefined;
  name?: string;
  comp?: string | undefined;
  geomId?: string;
  cfg?: BuildConfig;
  cfgVars?: Set<number> | null;
  ungrouped?: boolean;
  m?: number[] | undefined;
  c?: number[] | undefined;
  occId?: string;
  componentId?: string;
  sec?: string;
  fgroup?: string;
  vkey?: string;
  label?: string;
  path?: string;
  sourcePath?: string;
}

export interface BuilderVariant {
  vi: number;
  vkey?: string;
  label: string;
  keys?: string[];
}

export type BuilderFaceGroupCatalog = FaceGroupCatalog;

interface BuilderHooks {
  requestFrame?: () => void;
  editBuilderCopy?: (detail?: unknown) => unknown;
}

export type BuilderManifest = ManifestDocument;

interface BuilderVariantFrame {
  registryRevision?: number;
  step: number;
  vi: number | null;
  seq: BuilderSequence | null;
  build: BuildSpec | null;
  seqRev: number;
  aspect: number;
  fov: number;
  pos: THREE.Vector3;
  target: THREE.Vector3;
}

export interface BuilderFailure { kind:string;url:string;status:string|number;message:string;name?:string;category?:string }
interface BuilderPreflightSection { id?:string;title?:string;items?:unknown[] }
interface BuilderPreflightDocument { preflight:BuilderPreflightSection[];bom_mode?:string }
export interface BuilderDeliverables { bom?:BomItem[]|BomDocument;preflight?:Record<string,BuilderPreflightDocument>;sourceFailed?:boolean;failures?:Record<string,BuilderFailure> }
export interface BuilderSequenceLoadStatus { reason:string;detail:string;recoveryAvailable:boolean;blocksSave?:boolean }
interface BuilderLogicalBuildPath { config:BuildConfig;spec:BuildSpec }
interface BuilderLogicalBuildPaths { matrix:MatrixDocument;registry:Map<string,BuilderRegistryEntry>;paths:BuilderLogicalBuildPath[] }
export interface BuilderMaterialLibraryRow { id:string;name?:string;values:{color:number[];metal:number;rough:number;opacity?:number};projectCount?:number;projects?:Array<{label:string}> }
interface BuilderLightSettings { az:number;el:number;shadow:number;blur:number;ambientR:number;ambientG:number;ambientB:number;ambientTint:number;cameraStrength:number;cameraTemperature:number;bounce?:number }
export interface BuilderGuideRecommendation { status:'needs_review'|'matched'|'fallback';route:{tree:Record<string,string>};routeLabel:string;cardIds:string[];variables:Record<string,string> }
interface BuilderCapturedVariantPart { vis:boolean;pos:THREE.Vector3[] }
interface BuilderReviewVariant { vi:number;cell:THREE.Object3D;qFrom:THREE.Quaternion;qTo:THREE.Quaternion;fromState:Map<string,BuilderCapturedVariantPart>;toStartState:Map<string,BuilderCapturedVariantPart>;basePosition:THREE.Vector3;cellBasePosition:THREE.Vector3;sharedCenterFrom:THREE.Vector3|null;sharedCenterTo:THREE.Vector3|null;crossSlide:boolean }
export interface BuilderReviewTransition { fromStep:number;toStep:number;variants:BuilderReviewVariant[];camFrom:{pos:THREE.Vector3;target:THREE.Vector3};camTo:{pos:THREE.Vector3;target:THREE.Vector3};dur:number;slideD:number;t0:number;mode:'builder-fwd';commit:()=>void }
interface BuilderThumbFrame { orientation:'vertical'|'horizontal';visible?:boolean;top:number;height:number;left:number;width:number }
export interface BuilderFreshnessGuard { check:()=>Promise<boolean>;dispose:()=>void }

interface KnownBuilderState {
  commands: Map<string, AppCommand>;
  uiModes: UiMode[];
  saveStatus: SaveStatus;
  hooks: BuilderHooks;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  cameraP: THREE.PerspectiveCamera;
  cameraO: THREE.OrthographicCamera;
  controls: OrbitControls;
  fitAspect?: number | undefined;
  fitPass: boolean;
  _aoCache: Map<string, string[]>;
  _ndCache: { key: string | null; d: number; steps?: Map<number, number>; complete?: boolean };
  _thumbCache: ThumbnailCache;
  _previewDefaultFrame: BuilderVariantFrame | null;
  _canvasResizeObserver: ResizeObserver;
  _environmentLoad: Promise<boolean> | null;
  _ucM4: THREE.Matrix4;
  canvas: HTMLCanvasElement | null;
  environmentSource: { data: Uint16Array; width: number; height: number; neutralization: number[] };
  environmentTarget: THREE.WebGLRenderTarget | null;
  fillLight: THREE.DirectionalLight;
  bounceLight: THREE.DirectionalLight;
  groundMat: THREE.ShadowMaterial | null;
  keyLight: THREE.DirectionalLight;
  lightCenter: THREE.Vector3;
  pivot: THREE.Group;
  pmrem: THREE.PMREMGenerator;
  rimLight: THREE.DirectionalLight;
  spreadRoot: THREE.Group;
  _builderCommandsReady: boolean;
  _camSig: string;
  _delivTileLoadFailed: boolean;
  _delivTileLoadPending: boolean;
  _dlBusy: boolean;
  _environmentPendingTintKey: null | string;
  _environmentTintTimer: null | TimerId;
  _frameRequest: number;
  _frameWatchdog: number;
  _guideLoadPending: boolean;
  _idleFrameTimer: number;
  _resizeDirty: boolean;
  coverRender: boolean;
  environmentLoadError: string;
  environmentSourceKind: string;
  lightRadius: number;
  needsRender: number;
  renderCount: number;
  _bomNativeIssue: { code:string|undefined;message:string } | null;
  _btnPrev: Record<string,boolean>;
  _detailPrev: Record<string,boolean>;
  _dlgOpen: boolean;
  _environmentTintKey: string;
  _envQ: THREE.Quaternion;
  _logicalBuildPaths: BuilderLogicalBuildPaths | BuilderLogicalBuildPath[] | null;
  _m4: THREE.Matrix4;
  _selEm: THREE.Color;
  _selEmSrc: string;
  _symAxis: Map<string,number>;
  _thumbPrev: Record<string,BuilderThumbFrame>;
  envIntensity: number;
  envSign: number;
  L: BuilderLightSettings;
}

type BuilderState = KnownBuilderState;

export const ST = {} as BuilderState;
