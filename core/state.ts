import type * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BuildConfig } from './build-lanes.js';
import type { ThumbnailCache } from './consumer-thumbs.js';
import type { AppCommand, SaveStatus, UiMode } from './app-control.js';
import type { BuildSpec, MatrixDocument } from './build-resolve.js';
import type { MaterialBucket, MaterialValues } from './materials.js';
import type { BomDocument, BomItem, ManifestDocument } from './bom.js';
import type { PublishedFilesDocument } from './published-files.js';
import type { FaceGroupCatalog } from './face-highlights.js';
import type { ScopedOperation } from './scoped-operations.js';
import type { ThumbCaptureTarget } from './thumb-target.js';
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
  persistAuthored?: (detail?: unknown) => unknown;
  editBuilderCopy?: (detail?: unknown) => unknown;
  afterProgressChanged?: () => void;
  afterTransitionProgressChanged?: () => void;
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
export interface BuilderDeliverables { bom?:BomItem[]|BomDocument;preflight?:Record<string,BuilderPreflightDocument>;published?:PublishedFilesDocument|null;sourceFailed?:boolean;failures?:Record<string,BuilderFailure> }
export interface BuilderSequenceLoadStatus { reason:string;detail:string;recoveryAvailable:boolean;blocksSave?:boolean }
interface BuilderLogicalBuildPath { config:BuildConfig;spec:BuildSpec }
interface BuilderLogicalBuildPaths { matrix:MatrixDocument;registry:Map<string,BuilderRegistryEntry>;paths:BuilderLogicalBuildPath[] }
interface BuilderBuildLane { config:BuildConfig;key:string;token:string|null;label:string;configs:BuildConfig[] }
interface BuilderOccurrenceBuildLaneCache extends BuilderLogicalBuildPaths { index:Map<string,BuilderBuildLane[]> }
export interface BuilderOperationMode {
  key:string;vi:number|null;stepIndex:number;initialConfig:BuildConfig|null;buildLabel:string;active:string;
  scopedOperations:ScopedOperation[]|null;faceGroups:unknown;previewVariant:number|null;
}
export interface BuilderOperationSelection { key:string;config:BuildConfig|null;context:Record<string,unknown> }
interface BuilderPartLibraryUi { query:string;filters:{material?:boolean;inBuild?:boolean;screws?:boolean};scope:'all'|'inBuild';activeGeometry:string;listScrollTop:number;selected:Set<string> }
export interface BuilderMaterialLibraryRow { id:string;name?:string;values:{color:number[];metal:number;rough:number;opacity?:number};projectCount?:number;projects?:Array<{label:string}> }
interface BuilderMaterialLibraryUi { selected:string;creating:boolean;loading:boolean;error:string;colorMode:string;drafts:Map<string,MaterialValues>;names:Map<string,string>;guardPromise?:Promise<boolean>|null }
interface BuilderMaterialLibraryBucket extends MaterialBucket { library:BuilderMaterialLibraryRow }
interface BuilderMaterialPreview {
  ui:HTMLElement;canvas:HTMLCanvasElement;ctx:CanvasRenderingContext2D;scene:THREE.Scene;camera:THREE.PerspectiveCamera;
  geometry:THREE.SphereGeometry;material:THREE.MeshPhysicalMaterial;floorGeometry:THREE.PlaneGeometry;floorMaterial:THREE.MeshStandardMaterial;
  mesh:THREE.Mesh;lights:THREE.DirectionalLight[];target:ThumbCaptureTarget;image:ImageData;
  bucket:BuilderMaterialLibraryBucket|null;referenceState:string;flashTimer:ReturnType<typeof setTimeout>|null;
}
interface BuilderProjectImportJob { job_id:string;state:string;stage?:string;gates_green?:boolean;error?:string;materials?:BuilderProjectImportMaterial[];existing_material_bindings?:Record<string,string> }
interface BuilderProjectImportMaterial { sourceId:string;name:string;uses?:number;values:BuilderMaterialLibraryRow['values'] }
interface BuilderProjectImport {
  mode:'update'|'new';project:string;dataset?:string;name:string;step:File|null;obj:File|null;busy:boolean;progress:number;stage:string;error:string;complete:boolean;reviewing:boolean;
  job:BuilderProjectImportJob|null;materials:BuilderProjectImportMaterial[];library:BuilderMaterialLibraryRow[];libraryRev:number;mappings:Record<string,string>;selected:Set<string>;bulkMaterial:string;
  startedAt?:number;uploadKind:'step'|'obj';uploadedKinds:Array<'step'|'obj'>;
}
interface BuilderToolStores { host:HTMLDivElement;light:HTMLDivElement;mats:HTMLDivElement;status:HTMLDivElement;project:HTMLDivElement;phases:HTMLDivElement;supp:HTMLDivElement;partlib:HTMLDivElement;importer:HTMLDivElement;narration:HTMLDivElement }
export interface BuilderStepClipboard { type:'step'|'group';label:string;group?:string;steps:TimelineStep[] }
export interface BuilderSavedTree { expandedG?:string[];expandedOcc?:string[];subClosed?:string[];groupsCollapsed?:boolean;occCollapsed?:boolean }
interface BuilderLineState { bg:THREE.Color|THREE.Texture|THREE.CubeTexture|null;env:THREE.Texture|null;tm:THREE.ToneMapping;sh:boolean;ks:boolean;fm?:THREE.ShaderMaterial }
interface BuilderLightSettings { az:number;el:number;shadow:number;blur:number;ambientR:number;ambientG:number;ambientB:number;ambientTint:number;cameraStrength:number;cameraTemperature:number;bounce?:number }
export interface BuilderGuideRecommendation { status:'needs_review'|'matched'|'fallback';route:{tree:Record<string,string>};routeLabel:string;cardIds:string[];variables:Record<string,string> }
interface BuilderCapturedVariantPart { vis:boolean;pos:THREE.Vector3[] }
interface BuilderReviewVariant { vi:number;cell:THREE.Object3D;qFrom:THREE.Quaternion;qTo:THREE.Quaternion;fromState:Map<string,BuilderCapturedVariantPart>;toStartState:Map<string,BuilderCapturedVariantPart>;basePosition:THREE.Vector3;cellBasePosition:THREE.Vector3;sharedCenterFrom:THREE.Vector3|null;sharedCenterTo:THREE.Vector3|null;crossSlide:boolean }
export interface BuilderReviewTransition { fromStep:number;toStep:number;variants:BuilderReviewVariant[];camFrom:{pos:THREE.Vector3;target:THREE.Vector3};camTo:{pos:THREE.Vector3;target:THREE.Vector3};dur:number;slideD:number;t0:number;mode:'builder-fwd';commit:()=>void }
export interface BuilderTreeRename { kind:'field'|'option';axisId?:string;code?:string }
interface BuilderThumbFrame { orientation:'vertical'|'horizontal';visible?:boolean;top:number;height:number;left:number;width:number }
interface BuilderDownPointer { x:number;y:number;key:string|null;hit:{key:string;mesh:THREE.Mesh;faceIndex:number;point:THREE.Vector3}|null }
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
  _ndWarmToken: number;
  fitPass: boolean;
  _aoCache: Map<string, string[]>;
  _ndCache: { key: string | null; d: number; steps?: Map<number, number>; complete?: boolean };
  _thumbCache: ThumbnailCache;
  _previewDefaultFrame: BuilderVariantFrame | null;
  _canvasResizeObserver: ResizeObserver;
  _chip: HTMLDivElement | null;
  _environmentLoad: Promise<boolean> | null;
  _mBox: THREE.Box3;
  _marqEl: (HTMLDivElement & { _a: { x: number; y: number } }) | null;
  _paletteClose: (() => void) | null;
  _builderToolClose: (() => boolean) | null;
  _toolDialogClose: (() => boolean) | null;
  _ray: THREE.Raycaster;
  _ucM4: THREE.Matrix4;
  canvas: HTMLCanvasElement | null;
  environmentSource: { data: Uint16Array; width: number; height: number; neutralization: number[] };
  environmentTarget: THREE.WebGLRenderTarget | null;
  fillLight: THREE.DirectionalLight;
  bounceLight: THREE.DirectionalLight;
  groundMat: THREE.ShadowMaterial | null;
  keyLight: THREE.DirectionalLight;
  lightCenter: THREE.Vector3;
  pd: { sx: number; sy: number; x: number; y: number; moved: boolean; target: EventTarget | null } | null;
  pivot: THREE.Group;
  pmrem: THREE.PMREMGenerator;
  rimLight: THREE.DirectionalLight;
  spreadRoot: THREE.Group;
  _builderCommandsReady: boolean;
  _camSig: string;
  _delivTileLoadFailed: boolean;
  _delivTileLoadPending: boolean;
  _dlBusy: boolean;
  _dragSel: boolean;
  _environmentPendingTintKey: null | string;
  _environmentTintTimer: null | TimerId;
  _frameRequest: number;
  _frameWatchdog: number;
  _guideLoadPending: boolean;
  _idleFrameTimer: number;
  _marqOn: boolean;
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
  _down: BuilderDownPointer | null;
  _environmentTintKey: string;
  _envQ: THREE.Quaternion;
  _lineState: BuilderLineState | null;
  _logicalBuildLaneIndex: Map<string,BuilderBuildLane[]>;
  _logicalBuildPaths: BuilderLogicalBuildPaths | BuilderLogicalBuildPath[] | null;
  _m4: THREE.Matrix4;
  _materialLibraryUi: BuilderMaterialLibraryUi | null;
  _materialPreview: BuilderMaterialPreview | null;
  _materialPreviewSig: string;
  _occurrenceBuildLaneCache: BuilderOccurrenceBuildLaneCache | null;
  _partLibraryUi: BuilderPartLibraryUi | null;
  _projectImport: BuilderProjectImport | null;
  _selEm: THREE.Color;
  _selEmSrc: string;
  _builderToolStores: BuilderToolStores | null;
  _suppUi: {query:string;onlyExcluded:boolean;renaming:string|null};
  _symAxis: Map<string,number>;
  _thumbPrev: Record<string,BuilderThumbFrame>;
  envIntensity: number;
  envSign: number;
  L: BuilderLightSettings;
}

type BuilderState = KnownBuilderState;

export const ST = {} as BuilderState;
