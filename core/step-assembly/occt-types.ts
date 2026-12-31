// Declarations derived from replicad-opencascadejs 1.1.0, LGPL-2.1-only (see NOTICE). Not under the MIT licence.
export interface EmbindObject { delete(): void }

export interface TopAbs_ShapeEnumValues {
  readonly TopAbs_COMPOUND: 'TopAbs_COMPOUND';
  readonly TopAbs_COMPSOLID: 'TopAbs_COMPSOLID';
  readonly TopAbs_SOLID: 'TopAbs_SOLID';
  readonly TopAbs_SHELL: 'TopAbs_SHELL';
  readonly TopAbs_FACE: 'TopAbs_FACE';
  readonly TopAbs_WIRE: 'TopAbs_WIRE';
  readonly TopAbs_EDGE: 'TopAbs_EDGE';
  readonly TopAbs_VERTEX: 'TopAbs_VERTEX';
  readonly TopAbs_SHAPE: 'TopAbs_SHAPE';
}
type TopAbs_ShapeEnum = TopAbs_ShapeEnumValues[keyof TopAbs_ShapeEnumValues];
interface TopAbs_OrientationValues {
  readonly TopAbs_FORWARD: 'TopAbs_FORWARD';
  readonly TopAbs_REVERSED: 'TopAbs_REVERSED';
  readonly TopAbs_INTERNAL: 'TopAbs_INTERNAL';
  readonly TopAbs_EXTERNAL: 'TopAbs_EXTERNAL'
}
type TopAbs_Orientation = TopAbs_OrientationValues[keyof TopAbs_OrientationValues];
interface IFSelect_ReturnStatusValues {
  readonly IFSelect_RetVoid: 'IFSelect_RetVoid';
  readonly IFSelect_RetDone: 'IFSelect_RetDone';
  readonly IFSelect_RetError: 'IFSelect_RetError';
  readonly IFSelect_RetFail: 'IFSelect_RetFail';
  readonly IFSelect_RetStop: 'IFSelect_RetStop'
}
type IFSelect_ReturnStatus = IFSelect_ReturnStatusValues[keyof IFSelect_ReturnStatusValues];
interface BRepBuilderAPI_TransitionModeValues {
  readonly BRepBuilderAPI_Transformed: 'BRepBuilderAPI_Transformed';
  readonly BRepBuilderAPI_RightCorner: 'BRepBuilderAPI_RightCorner';
  readonly BRepBuilderAPI_RoundCorner: 'BRepBuilderAPI_RoundCorner'
}
type BRepBuilderAPI_TransitionMode = BRepBuilderAPI_TransitionModeValues[keyof BRepBuilderAPI_TransitionModeValues];
interface XCAFDoc_ColorTypeValues {
  readonly XCAFDoc_ColorGen: 'XCAFDoc_ColorGen';
  readonly XCAFDoc_ColorSurf: 'XCAFDoc_ColorSurf';
  readonly XCAFDoc_ColorCurv: 'XCAFDoc_ColorCurv'
}
type XCAFDoc_ColorType = XCAFDoc_ColorTypeValues[keyof XCAFDoc_ColorTypeValues];
interface STEPControl_StepModelTypeValues {
  readonly STEPControl_AsIs: 'STEPControl_AsIs';
  readonly STEPControl_ManifoldSolidBrep: 'STEPControl_ManifoldSolidBrep';
  readonly STEPControl_BrepWithVoids: 'STEPControl_BrepWithVoids';
  readonly STEPControl_FacetedBrep: 'STEPControl_FacetedBrep';
  readonly STEPControl_FacetedBrepAndBrepWithVoids: 'STEPControl_FacetedBrepAndBrepWithVoids';
  readonly STEPControl_ShellBasedSurfaceModel: 'STEPControl_ShellBasedSurfaceModel';
  readonly STEPControl_GeometricCurveSet: 'STEPControl_GeometricCurveSet';
  readonly STEPControl_Hybrid: 'STEPControl_Hybrid'
}
type STEPControl_StepModelType = STEPControl_StepModelTypeValues[keyof STEPControl_StepModelTypeValues];

interface EmscriptenFS {
  writeFile(path: string, data: string | ArrayBufferView, opts?: { flags?: string }): void;
  readFile(path: string, opts?: { flags?: string }): Uint8Array;
  unlink(path: string): void;
}

export interface gp_Pnt extends EmbindObject {
  X(): number;
  Y(): number;
  Z(): number;
  Transformed(theT: gp_Trsf): gp_Pnt
}
export interface gp_Dir extends EmbindObject {
  X(): number;
  Y(): number;
  Z(): number;
  Transformed(theT: gp_Trsf): gp_Dir
}
interface gp_Vec extends EmbindObject { X(): number; Y(): number; Z(): number }
interface gp_Ax1 extends EmbindObject { Direction(): gp_Dir; Location(): gp_Pnt }
type gp_Ax2 = EmbindObject;
type gp_Circ = EmbindObject;
interface gp_Cylinder extends EmbindObject { Axis(): gp_Ax1; Radius(): number }
interface gp_Trsf extends EmbindObject {
  SetValues(a11: number, a12: number, a13: number, a14: number, a21: number, a22: number, a23: number, a24: number, a31: number, a32: number, a33: number, a34: number): void;
  SetTranslation(theV: gp_Vec): void;
  Value(theRow: number, theCol: number): number;
}
export interface TopLoc_Location extends EmbindObject { IsIdentity(): boolean; Transformation(): gp_Trsf }

export interface TopoDS_Shape extends EmbindObject {
  IsNull(): boolean;
  IsSame(theOther: TopoDS_Shape): boolean;
  IsPartner(theOther: TopoDS_Shape): boolean;
  Location(): TopLoc_Location;
  Located(theLoc: TopLoc_Location, theRaiseExc?: boolean): TopoDS_Shape;
  Moved(thePosition: TopLoc_Location, theRaiseExc?: boolean): TopoDS_Shape;
  Orientation(): TopAbs_Orientation;
  Reversed(): TopoDS_Shape;
  ShapeType(): TopAbs_ShapeEnum;
}
type TopoDS_Vertex = TopoDS_Shape;
export type TopoDS_Edge = TopoDS_Shape;
type TopoDS_Wire = TopoDS_Shape;
export type TopoDS_Face = TopoDS_Shape;
type TopoDS_Solid = TopoDS_Shape;
type TopoDS_Compound = TopoDS_Shape;
interface TopoDS_Builder extends EmbindObject {
  MakeCompound(C: TopoDS_Compound): void;
  Add(S: TopoDS_Shape, C: TopoDS_Shape): void
}
interface TopExp_Explorer extends EmbindObject { More(): boolean; Next(): void; Current(): TopoDS_Shape }

type Geom_Curve = EmbindObject;
type Geom_Surface = EmbindObject;
interface Geom_BSplineSurface extends EmbindObject {
  IsUPeriodic(): boolean;
  IsURational(): boolean;
  IsVPeriodic(): boolean;
  IsVRational(): boolean;
  NbUKnots(): number;
  NbUPoles(): number;
  NbVKnots(): number;
  NbVPoles(): number;
  Pole(UIndex: number, VIndex: number): gp_Pnt;
  UDegree(): number;
  UKnot(UIndex: number): number;
  VDegree(): number;
  VKnot(VIndex: number): number;
}
interface BRepAdaptor_Surface extends EmbindObject {
  Value(U: number, V: number): gp_Pnt;
  FirstUParameter(): number;
  LastUParameter(): number;
  FirstVParameter(): number;
  LastVParameter(): number;
  D1(theU: number, theV: number, theP: gp_Pnt, theD1U: gp_Vec, theD1V: gp_Vec): void;
  GetType(): string;
  Cylinder(): gp_Cylinder;
  BSpline(): Geom_BSplineSurface;
}

export type Message_ProgressRange = EmbindObject;
interface BRepBuilderAPI_MakeShape extends EmbindObject { IsDone(): boolean; Shape(): TopoDS_Shape }
interface BRepBuilderAPI_Sewing extends EmbindObject { Add(shape: TopoDS_Shape): void; Perform(theProgress: Message_ProgressRange): void; SewedShape(): TopoDS_Shape; NbFreeEdges(): number }
interface BRepBuilderAPI_MakeEdge extends BRepBuilderAPI_MakeShape { Edge(): TopoDS_Edge }
interface BRepBuilderAPI_MakeWire extends BRepBuilderAPI_MakeShape { Add(E: TopoDS_Edge): void; Wire(): TopoDS_Wire }
interface BRepBuilderAPI_MakeFace extends BRepBuilderAPI_MakeShape { Add(W: TopoDS_Wire): void; Face(): TopoDS_Face }
interface GC_MakeArcOfCircle extends EmbindObject { Value(): Geom_Curve }
interface ShapeFix_Face extends EmbindObject {
  FixOrientation(): boolean;
  Perform(theProgress?: Message_ProgressRange): boolean;
  Face(): TopoDS_Face
}
interface BRepOffsetAPI_MakePipeShell extends BRepBuilderAPI_MakeShape {
  SetMode(BiNormal: gp_Dir): void;
  SetTransitionMode(Mode?: BRepBuilderAPI_TransitionMode): void;
  Add(Profile: TopoDS_Shape, WithContact: boolean, WithCorrection: boolean): void;
  Build(theRange?: Message_ProgressRange): void;
  MakeSolid(): boolean;
}
interface BRepMesh_IncrementalMesh extends EmbindObject { Perform(theRange: Message_ProgressRange): void }
interface Poly_Triangle extends EmbindObject { Value(theIndex: number): number }
interface Poly_Triangulation extends EmbindObject {
  NbNodes(): number;
  NbTriangles(): number;
  Node(theIndex: number): gp_Pnt;
  Triangle(theIndex: number): Poly_Triangle;
  Normal(theIndex: number): gp_Dir;
  HasUVNodes(): boolean;
  UVNode(theIndex: number): EmbindObject & { X(): number; Y(): number };
  IsNull?(): boolean;
}
interface GProp_GProps extends EmbindObject { Mass(): number; CentreOfMass(): gp_Pnt }
interface Bnd_Box extends EmbindObject {
  IsVoid(): boolean;
  GetXMin(): number;
  GetXMax(): number;
  GetYMin(): number;
  GetYMax(): number;
  GetZMin(): number;
  GetZMax(): number
}
interface BRepCheck_Analyzer extends EmbindObject {
  Init(S: TopoDS_Shape, GeomControls?: boolean): void;
  IsValid(): boolean
}
interface BRepExtrema_DistShapeShape extends EmbindObject {
  IsDone(): boolean;
  Value(): number;
  InnerSolution(): boolean;
  PointOnShape1(N: number): gp_Pnt;
  PointOnShape2(N: number): gp_Pnt;
}

type TCollection_ExtendedString = EmbindObject;
export interface TDF_Label extends EmbindObject {
  IsNull(): boolean;
  Father(): TDF_Label;
  Tag(): number;
  Root(): TDF_Label;
  NbChildren(): number;
  FindChild(aTag: number, create?: boolean): TDF_Label;
  ForgetAllAttributes(clearChildren?: boolean): void;
}
interface TDocStd_Document extends EmbindObject { Main(): TDF_Label }
export interface XCAFDoc_ShapeTool extends EmbindObject {
  NewShape(): TDF_Label;
  AddShape(S: TopoDS_Shape, makeAssembly?: boolean, makePrepare?: boolean): TDF_Label;
  AddComponent(assembly: TDF_Label, comp: TDF_Label, Loc: TopLoc_Location): TDF_Label;
  AddSubShape(shapeL: TDF_Label, sub: TopoDS_Shape): TDF_Label;
  UpdateAssemblies(): void;
  FindShape(S: TopoDS_Shape, findInstance: boolean): TDF_Label;
  Search(S: TopoDS_Shape, L: TDF_Label, findInstance: boolean, findComponent: boolean, findSubshape: boolean): boolean;
}
type Quantity_ColorRGBA = EmbindObject;
interface XCAFDoc_ColorTool extends EmbindObject {
  SetColor(L: TDF_Label, Color: Quantity_ColorRGBA, type_: XCAFDoc_ColorType): void
}
type Standard_Transient = EmbindObject;
export interface StepData_StepModel extends EmbindObject { Value(num: number): Standard_Transient }
export interface STEPControl_Reader extends EmbindObject {
  ReadFile(filename: string): IFSelect_ReturnStatus;
  StepModel(): StepData_StepModel;
  TransferEntity(start: Standard_Transient, theProgress?: Message_ProgressRange): boolean;
  TransferRoots(theProgress?: Message_ProgressRange): number;
  NbShapes(): number;
  OneShape(): TopoDS_Shape;
  Shape(num?: number): TopoDS_Shape;
}
interface STEPControl_Writer extends EmbindObject {
  Transfer(sh: TopoDS_Shape, mode: STEPControl_StepModelType, compgraph: boolean, theProgress: Message_ProgressRange): IFSelect_ReturnStatus;
  Write(theFileName: string): IFSelect_ReturnStatus;
}
interface STEPCAFControl_Writer extends EmbindObject {
  SetColorMode(theColorMode: boolean): void;
  SetNameMode(theNameMode: boolean): void;
  SetLayerMode(theLayerMode: boolean): void;
  SetPropsMode(thePropsMode: boolean): void;
  Perform(theDoc: TDocStd_Document, theFileName: string, theProgress: Message_ProgressRange): boolean;
}

export interface OpenCascade {
  FS: EmscriptenFS;
  wasmMemory: WebAssembly.Memory;
  TopAbs_ShapeEnum: TopAbs_ShapeEnumValues;
  TopAbs_Orientation: TopAbs_OrientationValues;
  IFSelect_ReturnStatus: IFSelect_ReturnStatusValues;
  BRepBuilderAPI_TransitionMode: BRepBuilderAPI_TransitionModeValues;
  XCAFDoc_ColorType: XCAFDoc_ColorTypeValues;
  STEPControl_StepModelType: STEPControl_StepModelTypeValues;
  gp_Pnt: new (theXp: number, theYp: number, theZp: number) => gp_Pnt;
  gp_Dir: new (theXv: number, theYv: number, theZv: number) => gp_Dir;
  gp_Vec: new (theXv: number, theYv: number, theZv: number) => gp_Vec;
  gp_Ax1: new (theP: gp_Pnt, theV: gp_Dir) => gp_Ax1;
  gp_Ax2: new (P: gp_Pnt, V: gp_Dir, Vx?: gp_Dir) => gp_Ax2;
  gp_Circ: new (theA2: gp_Ax2, theRadius: number) => gp_Circ;
  gp_Trsf: new () => gp_Trsf;
  TopLoc_Location: new (T?: gp_Trsf) => TopLoc_Location;
  Quantity_ColorRGBA: new (theRed: number, theGreen: number, theBlue: number, theAlpha: number) => Quantity_ColorRGBA;
  Message_ProgressRange: new () => Message_ProgressRange;
  TCollection_ExtendedString: new (theString: string, theIsMultiByte?: boolean) => TCollection_ExtendedString;
  TopoDS_Shape: new () => TopoDS_Shape;
  TopoDS_Compound: new () => TopoDS_Compound;
  TopoDS_Builder: new () => TopoDS_Builder;
  TopExp_Explorer: new (S: TopoDS_Shape, ToFind: TopAbs_ShapeEnum, ToAvoid?: TopAbs_ShapeEnum) => TopExp_Explorer;
  TopoDS: { Edge(shape: TopoDS_Shape): TopoDS_Edge; Face(shape: TopoDS_Shape): TopoDS_Face; Vertex(shape: TopoDS_Shape): TopoDS_Vertex; Solid(shape: TopoDS_Shape): TopoDS_Solid; Shell(shape: TopoDS_Shape): TopoDS_Shape };
  BRepBuilderAPI_MakeEdge: { new(P1: gp_Pnt, P2: gp_Pnt): BRepBuilderAPI_MakeEdge; new(L: Geom_Curve): BRepBuilderAPI_MakeEdge };
  BRepBuilderAPI_MakeWire: new () => BRepBuilderAPI_MakeWire;
  BRepBuilderAPI_MakeFace: new (W: TopoDS_Wire, OnlyPlane?: boolean) => BRepBuilderAPI_MakeFace;
  BRepBuilderAPI_Sewing: new (tolerance: number, option1: boolean, option2: boolean, option3: boolean, option4: boolean) => BRepBuilderAPI_Sewing;
  BRepBuilderAPI_MakeSolid: new (S: TopoDS_Shape) => BRepBuilderAPI_MakeShape & { Solid(): TopoDS_Solid };
  GC_MakeArcOfCircle: new (theP1: gp_Pnt, theP2: gp_Pnt, theP3: gp_Pnt) => GC_MakeArcOfCircle;
  ShapeFix_Face: new (face: TopoDS_Face) => ShapeFix_Face;
  BRepPrimAPI_MakePrism: new (S: TopoDS_Shape, V: gp_Vec, Copy?: boolean, Canonize?: boolean) => BRepBuilderAPI_MakeShape;
  BRepPrimAPI_MakeRevol: { new(S: TopoDS_Shape, A: gp_Ax1, Copy?: boolean): BRepBuilderAPI_MakeShape; new(S: TopoDS_Shape, A: gp_Ax1, D: number, Copy?: boolean): BRepBuilderAPI_MakeShape };
  BRepPrimAPI_MakeBox: new (dx: number, dy: number, dz: number) => BRepBuilderAPI_MakeShape;
  BRepPrimAPI_MakeCylinder: new (R: number, H: number) => BRepBuilderAPI_MakeShape;
  BRepPrimAPI_MakeSphere: new (R: number) => BRepBuilderAPI_MakeShape;
  BRepOffsetAPI_MakePipeShell: new (Spine: TopoDS_Wire) => BRepOffsetAPI_MakePipeShell;
  BRepAlgoAPI_Cut: new (S1: TopoDS_Shape, S2: TopoDS_Shape, theRange?: Message_ProgressRange) => BRepBuilderAPI_MakeShape;
  BRepMesh_IncrementalMesh: new (theShape: TopoDS_Shape, theLinDeflection: number, isRelative?: boolean, theAngDeflection?: number, isInParallel?: boolean) => BRepMesh_IncrementalMesh;
  BRepAdaptor_Surface: new (F: TopoDS_Face, R?: boolean) => BRepAdaptor_Surface;
  BRepCheck_Analyzer: new (S: TopoDS_Shape, GeomControls?: boolean, theIsParallel?: boolean, theIsExact?: boolean) => BRepCheck_Analyzer;
  BRepExtrema_DistShapeShape: new (Shape1: TopoDS_Shape, Shape2: TopoDS_Shape) => BRepExtrema_DistShapeShape;
  BRepBuilderAPI_MakeVertex: new (P: gp_Pnt) => EmbindObject & { Vertex(): TopoDS_Vertex };
  BRepBuilderAPI_Transform: new (S: TopoDS_Shape, T: gp_Trsf, Copy: boolean) => BRepBuilderAPI_MakeShape;
  GProp_GProps: new () => GProp_GProps;
  Bnd_Box: new () => Bnd_Box;
  BRepGProp: {
    SurfaceProperties(S: TopoDS_Shape, SProps: GProp_GProps, SkipShared: boolean, UseTriangulation: boolean): void;
    LinearProperties(S: TopoDS_Shape, LProps: GProp_GProps, SkipShared: boolean, UseTriangulation: boolean): void;
    VolumeProperties(S: TopoDS_Shape, VProps: GProp_GProps, OnlyClosed: boolean, SkipShared: boolean, UseTriangulation: boolean): void;
  };
  BRepBndLib: { Add(S: TopoDS_Shape, B: Bnd_Box, useTriangulation: boolean): void; AddOptimal(S: TopoDS_Shape, B: Bnd_Box, useTriangulation: boolean, useShapeTolerance: boolean): void };
  BRepLib_ToolTriangulatedShape: { ComputeNormals(theFace: TopoDS_Face, theTris: Poly_Triangulation): void };
  BRepTools: { Clean(theShape: TopoDS_Shape, theForce?: boolean): void };
  BRep_Tool: {
    Pnt(V: TopoDS_Vertex): gp_Pnt; Surface(F: TopoDS_Face): Geom_Surface;
    Triangulation(theFace: TopoDS_Face, theLocation: TopLoc_Location, theMeshPurpose: number): Poly_Triangulation | null;
    Tolerance(F: TopoDS_Face): number;
  };
  TDocStd_Document: new (astorageformat: TCollection_ExtendedString) => TDocStd_Document;
  TDF_Label: new () => TDF_Label;
  TDataStd_Name: { Set(label: TDF_Label, string_: TCollection_ExtendedString): EmbindObject };
  XCAFDoc_DocumentTool: { ShapeTool(acces: TDF_Label): XCAFDoc_ShapeTool; ColorTool(acces: TDF_Label): XCAFDoc_ColorTool };
  XCAFDoc_ShapeTool: {
    GetShape(L: TDF_Label): TopoDS_Shape; GetLocation(L: TDF_Label): TopLoc_Location;
    GetReferredShape(L: TDF_Label, Label: TDF_Label): boolean; IsAssembly(L: TDF_Label): boolean; IsComponent(L: TDF_Label): boolean;
  };
  STEPControl_Reader: new () => STEPControl_Reader;
  STEPControl_Writer: new () => STEPControl_Writer;
  STEPCAFControl_Writer: new () => STEPCAFControl_Writer;
  Interface_Static: { SetCVal(name: string, val: string): boolean; SetIVal(name: string, val: number): boolean; SetRVal(name: string, val: number): boolean };
}
