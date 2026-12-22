// The renderer's object side channel, typed.
//
// three types `Object3D.userData` as `Record<string, any>`, so every Builder key
// stored on a mesh or a material was invisible to the compiler: a typo in
// `cellVi` (which decides the variant cell a mesh belongs to) or in
// `faceAppearanceOverlays` compiled clean and failed silently at runtime.
//
// The augmentation lands on `Mesh` and on the concrete material classes rather
// than on `Object3D` / `Material`: those two DECLARE `userData` themselves, so a
// re-declaration is a duplicate-property conflict that TypeScript resolves in
// favour of the upstream `Record<string, any>` (and `skipLibCheck` hides the
// diagnostic, which is how the augmentation would have been a silent no-op).
// `Mesh` and `MeshStandardMaterial` only INHERIT `userData`, so a declaration
// here is a new own member and narrows for real. Every Builder mesh in the
// registry, every overlay, and every look-bucket material is typed by that.
// Sites still annotated as the bare `THREE.Object3D` (the raycast parent walk,
// the gizmo handles, the material-preview lights) keep the upstream `any`.
import type * as THREE from 'three';

/** The untinted albedo `setPartHighlight` blends from and restores to. */
export type BuilderHighlightRGB = [number, number, number];

/**
 * The rest orientation a smart object's driven rotation composes with, so a
 * spin never compounds on itself across frames.
 */
export interface BuilderDrivenRotationMemo {
  base: THREE.Quaternion;
  written: THREE.Quaternion;
  live: boolean;
}

/** Everything the builder stores on a mesh's `userData`. */
export interface BuilderMeshUserData {
  narrationOwnedGeometry?: boolean;
  /** Registry key of the part this mesh belongs to (`<vi>|<leaf>`). */
  partKey?: string | undefined;
  /** The mounted project (dataset slot id) whose registry holds `partKey`; absent on the host's meshes. */
  slotId?: string | undefined;
  /** The mesh's REST position; every pose is expressed relative to it. */
  seat?: THREE.Vector3 | undefined;
  placedSeat?: import('three').Vector3 | undefined;
  compositionDelta?: { delta: readonly [number, number, number]; pos: readonly [number, number, number] } | undefined;
  /** Which variant cell owns this mesh; `null`/absent means every cell. */
  cellVi?: number | undefined;
  /** Index of this mesh inside its shared geometry, for face addressing. */
  geometryMeshIndex?: number | undefined;

  /** Rest orientation captured by `initSpin`, restored when a spin unwinds. */
  baseQuat?: THREE.Quaternion | undefined;
  /** Parent-frame offset to the geometry centre, so a spin pivots in place. */
  spinOffset?: THREE.Vector3 | undefined;
  /** A screw spin is staged on this mesh and has not been un-latched yet. */
  spun?: boolean | undefined;
  /** An authored rotation track currently holds this mesh off `baseQuat`. */
  timelineRotated?: boolean | undefined;
  /** Smart-object driven rotation memo (see `core/smart-objects.ts`). */
  drivenRotation?: BuilderDrivenRotationMemo | undefined;

  /** Scenery a driver keeps out of every camera walk (a belt ribbon). */
  noFrame?: boolean | undefined;
  /** Drawn only while Configure shows a size other than the baseline (core/gantry-sizing.ts). */
  configureSizing?: boolean | undefined;
  /** Which end of a procedural belt this marker stands for. */
  beltEnd?: string | undefined;
  /** A procedural belt's material length (core/belt-driver/index.ts). */
  beltLengthMm?: number | undefined;
  /** The printer-gantry station a generated part sits at (core/printer-gantry.ts). */
  station?: string | undefined;
  /** The source configuration row that part was chosen from (core/printer-gantry.ts). */
  sourceRow?: string | undefined;
  /** The installation placement key the configuration chose for that part (the selection's row). It differs from `sourceRow` only for a placement-only station (core/printer-config.ts). */
  placementRow?: string | undefined;
  /** The frame corner of a Z idler spacer (core/printer-gantry.ts). */
  corner?: string | undefined;
  /** The narration source this mesh was duplicated from. */
  narrationSourceKey?: string | undefined;
  /** The narration duplicate pattern that produced this mesh. */
  narrationPatternId?: string | undefined;

  // Face overlays come in near-miss pairs, and both halves are deliberate:
  // the PLURAL key is the collection the parent part owns, the SINGULAR key is
  // the flag on the overlay child itself (the raycast pick filter in
  // authoring/builder-app-runtime.ts and core/configure-state.test.ts read it).
  /** Highlight overlays attached to this part. */
  faceHighlightOverlays?: THREE.Mesh[] | undefined;
  /** This mesh IS a highlight overlay; picking skips it. */
  faceHighlightOverlay?: boolean | undefined;
  /** Permanent appearance overlays attached to this part. */
  faceAppearanceOverlays?: THREE.Mesh[] | undefined;
  /** This mesh IS an appearance overlay. */
  faceAppearanceOverlay?: boolean | undefined;
  /** The face group an appearance overlay was built from. */
  faceGroup?: string | undefined;

  /** Original material, parked while the wireframe overlay is on. */
  _om?: THREE.Material | THREE.Material[] | undefined;
  /** Fat-edge child mesh of the wireframe overlay. */
  _edg?: THREE.Mesh | null | undefined;
}

/** Everything the builder stores on a material's `userData`. */
export interface BuilderMaterialUserData {
  /** Bucket albedo before any highlight tint. */
  baseColor?: BuilderHighlightRGB | undefined;
  /** Bucket opacity before any fade; `meshOpacity` multiplies into it. */
  baseOpacity?: number | undefined;
  /** How far the playback highlight currently tints this material, 0..1. */
  hlTint?: number | undefined;
}

/**
 * A material carrying the builder's own `userData`.
 *
 * `Material` DECLARES `userData` itself, so it cannot be narrowed by
 * augmentation the way `Mesh` can; augmenting `MeshStandardMaterial` instead
 * makes `MeshPhysicalMaterial` extend two disagreeing bases (TS2320, today
 * only hidden by `skipLibCheck`). So the builder's material keys are applied at
 * the annotation instead, which costs nothing at runtime.
 */
export type BuilderMaterial<T extends THREE.Material = THREE.Material> =
  Omit<T, 'userData'> & { userData: BuilderMaterialUserData };

declare module 'three' {
  // Interface merging requires the exact type parameter names of three's own Mesh declaration.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- merged declarations must repeat three's parameter names
  interface Mesh<TGeometry extends THREE.BufferGeometry = THREE.BufferGeometry, TMaterial extends THREE.Material | THREE.Material[] = THREE.Material | THREE.Material[], TEventMap extends THREE.Object3DEventMap = THREE.Object3DEventMap> {
    userData: BuilderMeshUserData;
  }
}
