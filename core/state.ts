import type * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { ThumbnailCache } from './consumer-thumbs.js';
import type { AppCommand, SaveStatus, UiMode } from './app-control.js';
import type { BomDocument, BomItem, ManifestDocument } from './bom.js';
import type { FaceGroupCatalog } from './face-highlights.js';
import type { LookDocument, LookLoadStatus } from './appearance.js';
import { generation, type Lease } from './state-lease.js';

export type TimerId = ReturnType<typeof setTimeout>;
export type BuilderFaceGroupCatalog = FaceGroupCatalog;
export type BuilderManifest = ManifestDocument;

export interface BuilderHighlightUnit { keys: string[]; win: [number, number]; name: string }
export interface BuilderManualJob extends BuilderHighlightUnit {
  step: number;
  highlightKeys: string[];
  dir: number;
  t0: number;
  dur: number;
  q?: number
}
export interface BuilderFailure {
  kind: string;
  url: string;
  status: string | number;
  message: string;
  name?: string;
  category?: string
}
export interface BuilderDeliverables {
  bom?: BomItem[] | BomDocument;
  preflight?: Record<string, { preflight: { id?: string; title?: string; items?: unknown[] }[]; bom_mode?: string }>;
  sourceFailed?: boolean;
  failures?: Record<string, BuilderFailure>
}
export interface BuilderMaterialLibraryRow {
  id: string;
  name?: string;
  values: { color: number[]; metal: number; rough: number; opacity?: number };
  projectCount?: number;
  projects?: Array<{ label: string }>
}
export interface BuilderGuideRecommendation {
  status: 'needs_review' | 'matched' | 'fallback';
  route: { tree: Record<string, string> };
  routeLabel: string;
  cardIds: string[];
  variables: Record<string, string>
}
export interface BuilderFreshnessGuard { check: () => Promise<boolean>; dispose: () => void }
export interface BuilderRegistryEntry {
  meshes: THREE.Mesh[];
  shapes?: THREE.BufferGeometry[];
  meshFrame?: import('./placement.js').MeshFrame;
  narrationOnly?: boolean;
  narrationSourceKeys?: string[];
  sceneAsset?: { descriptor: string };
  replacedBySmartObject?: boolean;
  generatedGroup?: string;
  smartObject?: { record: import('./guide.js').DrawnThing; instance: import('./smart-objects.js').SmartObjectInstance };
  name?: string;
  comp?: string | undefined;
  geomId?: string;
  componentId?: string;
  occId?: string;
  path?: string;
  sourcePath?: string;
  c?: number[] | undefined;
  m?: number[] | undefined;
}

interface BuilderState {
  commands: Map<string, AppCommand>;
  uiModes: UiMode[];
  saveStatus: SaveStatus;
  hooks: { requestFrame?: () => void; editBuilderCopy?: (detail?: unknown) => unknown };
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  cameraP: THREE.PerspectiveCamera;
  cameraO: THREE.OrthographicCamera;
  controls: OrbitControls;
  fitAspect?: number | undefined;
  fitPass: boolean;
  _ndCache: { key: string | null; d: number; steps?: Map<number, number>; complete?: boolean };
  _thumbCache: ThumbnailCache;
  _canvasResizeObserver: ResizeObserver;
  _environmentLoad: Promise<boolean> | null;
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
  _bomNativeIssue: { code: string | undefined; message: string } | null;
  _btnPrev: Record<string, boolean>;
  _detailPrev: Record<string, boolean>;
  _dlgOpen: boolean;
  _environmentTintKey: string;
  _envQ: THREE.Quaternion;
  _m4: THREE.Matrix4;
  _selEm: THREE.Color;
  _selEmSrc: string;
  _thumbPrev: Record<string, { orientation: 'vertical' | 'horizontal'; visible?: boolean; top: number; height: number; left: number; width: number }>;
  envIntensity: number;
  envSign: number;
  L: { az: number; el: number; shadow: number; blur: number; ambientR: number; ambientG: number; ambientB: number; ambientTint: number; cameraStrength: number; cameraTemperature: number; bounce?: number };
}

export const ST = {} as BuilderState;

type OptionalKeys<F> = { [K in keyof F]-?: object extends Pick<F, K> ? K : never }[keyof F];
interface StateOwner<F extends object> {
  readonly state: Readonly<F>;
  readonly set: <K extends keyof F>(key: K, value: Required<F>[K]) => Required<F>[K];
  readonly unset: (key: OptionalKeys<F>) => boolean;
}
export function stateOwner<F extends object>(): StateOwner<F> {
  const state = {} as F, fields = state as Record<PropertyKey, unknown>;
  return {
    state, set: (key, value) => {
      fields[key] = value;
      return value;
    }, unset: key => delete fields[key]
  };
}

interface LookFields {
  LOOKDOC: LookDocument;
  _lookRecoveryDraft: LookDocument | null;
  _lookLoadStatus: LookLoadStatus;
  _lookGlobalReadDetail: string;
  _lookGlobalReadError: boolean;
  _lookGlobalStorageFallback: boolean;
  _lookRecoveryReadDetail: string;
  _lookRecoveryReadError: boolean;
  _lookStaticFallback: boolean;
  lookLocked: boolean;
  lookLoadError: unknown;
}
const lookOwner = stateOwner<LookFields>(), lookLoads = generation();
export const LOOK_STATE: Readonly<LookFields> = lookOwner.state, setLook = lookOwner.set;
export const beginLookLoad = (): Lease => lookLoads.begin();

interface OrientFields { orientR: THREE.Quaternion; flipped: boolean }
const orientOwner = stateOwner<OrientFields>();
export const ORIENT_STATE: Readonly<OrientFields> = orientOwner.state, setOrient = orientOwner.set;
