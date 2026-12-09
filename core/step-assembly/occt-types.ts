// Declarations derived from replicad-opencascadejs 1.1.0, LGPL-2.1-only (see NOTICE). Not under the MIT licence.
export interface EmbindObject { delete():void }

export interface TopAbs_ShapeEnumValues {
  readonly TopAbs_COMPOUND:'TopAbs_COMPOUND';readonly TopAbs_COMPSOLID:'TopAbs_COMPSOLID';readonly TopAbs_SOLID:'TopAbs_SOLID';
  readonly TopAbs_SHELL:'TopAbs_SHELL';readonly TopAbs_FACE:'TopAbs_FACE';readonly TopAbs_WIRE:'TopAbs_WIRE';
  readonly TopAbs_EDGE:'TopAbs_EDGE';readonly TopAbs_VERTEX:'TopAbs_VERTEX';readonly TopAbs_SHAPE:'TopAbs_SHAPE';
}
export type TopAbs_ShapeEnum=TopAbs_ShapeEnumValues[keyof TopAbs_ShapeEnumValues];
export interface TopAbs_OrientationValues {
  readonly TopAbs_FORWARD:'TopAbs_FORWARD';readonly TopAbs_REVERSED:'TopAbs_REVERSED';
  readonly TopAbs_INTERNAL:'TopAbs_INTERNAL';readonly TopAbs_EXTERNAL:'TopAbs_EXTERNAL';
}
export type TopAbs_Orientation=TopAbs_OrientationValues[keyof TopAbs_OrientationValues];
export interface IFSelect_ReturnStatusValues {
  readonly IFSelect_RetVoid:'IFSelect_RetVoid';readonly IFSelect_RetDone:'IFSelect_RetDone';readonly IFSelect_RetError:'IFSelect_RetError';
  readonly IFSelect_RetFail:'IFSelect_RetFail';readonly IFSelect_RetStop:'IFSelect_RetStop';
}
export type IFSelect_ReturnStatus=IFSelect_ReturnStatusValues[keyof IFSelect_ReturnStatusValues];
export interface GeomAbs_SurfaceTypeValues {
  readonly GeomAbs_Plane:'GeomAbs_Plane';readonly GeomAbs_Cylinder:'GeomAbs_Cylinder';readonly GeomAbs_Cone:'GeomAbs_Cone';
  readonly GeomAbs_Sphere:'GeomAbs_Sphere';readonly GeomAbs_Torus:'GeomAbs_Torus';readonly GeomAbs_BezierSurface:'GeomAbs_BezierSurface';
  readonly GeomAbs_BSplineSurface:'GeomAbs_BSplineSurface';readonly GeomAbs_SurfaceOfRevolution:'GeomAbs_SurfaceOfRevolution';
  readonly GeomAbs_SurfaceOfExtrusion:'GeomAbs_SurfaceOfExtrusion';readonly GeomAbs_OffsetSurface:'GeomAbs_OffsetSurface';
  readonly GeomAbs_OtherSurface:'GeomAbs_OtherSurface';
}
export type GeomAbs_SurfaceType=GeomAbs_SurfaceTypeValues[keyof GeomAbs_SurfaceTypeValues];
export interface BRepOffset_ModeValues { readonly BRepOffset_Skin:'BRepOffset_Skin';readonly BRepOffset_Pipe:'BRepOffset_Pipe';readonly BRepOffset_RectoVerso:'BRepOffset_RectoVerso' }
export type BRepOffset_Mode=BRepOffset_ModeValues[keyof BRepOffset_ModeValues];
export interface GeomAbs_JoinTypeValues { readonly GeomAbs_Arc:'GeomAbs_Arc';readonly GeomAbs_Tangent:'GeomAbs_Tangent';readonly GeomAbs_Intersection:'GeomAbs_Intersection' }
export type GeomAbs_JoinType=GeomAbs_JoinTypeValues[keyof GeomAbs_JoinTypeValues];
export interface BRepBuilderAPI_TransitionModeValues {
  readonly BRepBuilderAPI_Transformed:'BRepBuilderAPI_Transformed';readonly BRepBuilderAPI_RightCorner:'BRepBuilderAPI_RightCorner';
  readonly BRepBuilderAPI_RoundCorner:'BRepBuilderAPI_RoundCorner';
}
export type BRepBuilderAPI_TransitionMode=BRepBuilderAPI_TransitionModeValues[keyof BRepBuilderAPI_TransitionModeValues];
export interface XCAFDoc_ColorTypeValues {
  readonly XCAFDoc_ColorGen:'XCAFDoc_ColorGen';readonly XCAFDoc_ColorSurf:'XCAFDoc_ColorSurf';readonly XCAFDoc_ColorCurv:'XCAFDoc_ColorCurv';
}
export type XCAFDoc_ColorType=XCAFDoc_ColorTypeValues[keyof XCAFDoc_ColorTypeValues];
export interface STEPControl_StepModelTypeValues {
  readonly STEPControl_AsIs:'STEPControl_AsIs';readonly STEPControl_ManifoldSolidBrep:'STEPControl_ManifoldSolidBrep';
  readonly STEPControl_BrepWithVoids:'STEPControl_BrepWithVoids';readonly STEPControl_FacetedBrep:'STEPControl_FacetedBrep';
  readonly STEPControl_FacetedBrepAndBrepWithVoids:'STEPControl_FacetedBrepAndBrepWithVoids';
  readonly STEPControl_ShellBasedSurfaceModel:'STEPControl_ShellBasedSurfaceModel';
  readonly STEPControl_GeometricCurveSet:'STEPControl_GeometricCurveSet';readonly STEPControl_Hybrid:'STEPControl_Hybrid';
}
export type STEPControl_StepModelType=STEPControl_StepModelTypeValues[keyof STEPControl_StepModelTypeValues];

export interface EmscriptenFS {
  writeFile(path:string,data:string|ArrayBufferView,opts?:{flags?:string}):void;
  readFile(path:string,opts?:{flags?:string}):Uint8Array;
  unlink(path:string):void;
}

export interface gp_Pnt extends EmbindObject { X():number;Y():number;Z():number;Transformed(theT:gp_Trsf):gp_Pnt }
export interface gp_Dir extends EmbindObject { X():number;Y():number;Z():number;Transformed(theT:gp_Trsf):gp_Dir }
export interface gp_Vec extends EmbindObject { X():number;Y():number;Z():number }
export interface gp_Ax1 extends EmbindObject { Direction():gp_Dir;Location():gp_Pnt }
export type gp_Ax2=EmbindObject;
export type gp_Circ=EmbindObject;
export type gp_Pln=EmbindObject;
export interface gp_Cylinder extends EmbindObject { Axis():gp_Ax1;Radius():number }
export interface gp_Trsf extends EmbindObject {
  SetValues(a11:number,a12:number,a13:number,a14:number,a21:number,a22:number,a23:number,a24:number,a31:number,a32:number,a33:number,a34:number):void;
  SetTranslation(theV:gp_Vec):void;
  Value(theRow:number,theCol:number):number;
}
export interface TopLoc_Location extends EmbindObject { IsIdentity():boolean;Transformation():gp_Trsf }

export interface TopoDS_Shape extends EmbindObject {
  IsNull():boolean;
  IsSame(theOther:TopoDS_Shape):boolean;
  IsPartner(theOther:TopoDS_Shape):boolean;
  Location():TopLoc_Location;
  Located(theLoc:TopLoc_Location,theRaiseExc?:boolean):TopoDS_Shape;
  Moved(thePosition:TopLoc_Location,theRaiseExc?:boolean):TopoDS_Shape;
  Orientation():TopAbs_Orientation;
  Reversed():TopoDS_Shape;
  ShapeType():TopAbs_ShapeEnum;
}
export type TopoDS_Vertex=TopoDS_Shape;
export type TopoDS_Edge=TopoDS_Shape;
export type TopoDS_Wire=TopoDS_Shape;
export type TopoDS_Face=TopoDS_Shape;
export type TopoDS_Solid=TopoDS_Shape;
export type TopoDS_Compound=TopoDS_Shape;
export interface TopoDS_Builder extends EmbindObject { MakeCompound(C:TopoDS_Compound):void;Add(S:TopoDS_Shape,C:TopoDS_Shape):void }
export interface TopExp_Explorer extends EmbindObject { More():boolean;Next():void;Current():TopoDS_Shape }
export interface NCollection_List_TopoDS_Shape extends EmbindObject { Append(theItem:TopoDS_Shape):TopoDS_Shape }

export type Geom_Curve=EmbindObject;
export type Geom_TrimmedCurve=Geom_Curve;
export type Geom_Surface=EmbindObject;
export interface Geom_BSplineSurface extends EmbindObject {
  IsUPeriodic():boolean;IsURational():boolean;IsVPeriodic():boolean;IsVRational():boolean;
  NbUKnots():number;NbUPoles():number;NbVKnots():number;NbVPoles():number;
  Pole(UIndex:number,VIndex:number):gp_Pnt;
  UDegree():number;UKnot(UIndex:number):number;VDegree():number;VKnot(VIndex:number):number;
}
export interface BRepAdaptor_Surface extends EmbindObject {
  Value(U:number,V:number):gp_Pnt;
  FirstUParameter():number;LastUParameter():number;FirstVParameter():number;LastVParameter():number;
  D1(theU:number,theV:number,theP:gp_Pnt,theD1U:gp_Vec,theD1V:gp_Vec):void;
  GetType():GeomAbs_SurfaceType;
  Cylinder():gp_Cylinder;
  BSpline():Geom_BSplineSurface;
}

export type Message_ProgressRange=EmbindObject;
export interface BRepBuilderAPI_MakeShape extends EmbindObject { IsDone():boolean;Shape():TopoDS_Shape }
export interface BRepBuilderAPI_MakeEdge extends BRepBuilderAPI_MakeShape { Edge():TopoDS_Edge }
export interface BRepBuilderAPI_MakeWire extends BRepBuilderAPI_MakeShape { Add(E:TopoDS_Edge):void;Wire():TopoDS_Wire }
export interface BRepBuilderAPI_MakeFace extends BRepBuilderAPI_MakeShape { Add(W:TopoDS_Wire):void;Face():TopoDS_Face }
export interface GC_MakeArcOfCircle extends EmbindObject { Value():Geom_TrimmedCurve }
export interface ShapeFix_Face extends EmbindObject { FixOrientation():boolean;Perform(theProgress?:Message_ProgressRange):boolean;Face():TopoDS_Face }
export interface BRepOffsetAPI_MakePipeShell extends BRepBuilderAPI_MakeShape {
  SetMode(BiNormal:gp_Dir):void;
  SetTransitionMode(Mode?:BRepBuilderAPI_TransitionMode):void;
  Add(Profile:TopoDS_Shape,WithContact:boolean,WithCorrection:boolean):void;
  Build(theRange?:Message_ProgressRange):void;
  MakeSolid():boolean;
}
export interface BRepAdaptor_Curve extends EmbindObject { FirstParameter():number;LastParameter():number;Value(U:number):gp_Pnt }
export interface BRepOffsetAPI_MakeOffsetShape extends BRepBuilderAPI_MakeShape {
  PerformByJoin(S:TopoDS_Shape,Offset:number,Tol:number,Mode:BRepOffset_Mode,Intersection:boolean,SelfInter:boolean,Join:GeomAbs_JoinType,RemoveIntEdges:boolean,theRange:Message_ProgressRange):void;
}
export interface BRepOffsetAPI_ThruSections extends BRepBuilderAPI_MakeShape { AddWire(wire:TopoDS_Wire):void;CheckCompatibility(check?:boolean):void;Build(theRange?:Message_ProgressRange):void }
export interface BRepAlgoAPI_BuilderAlgo extends BRepBuilderAPI_MakeShape {
  Clear():void;
  SetArguments(theLS:NCollection_List_TopoDS_Shape):void;
  SetTools(theLS:NCollection_List_TopoDS_Shape):void;
  SetNonDestructive(theFlag:boolean):void;
  SetToFillHistory(theHistFlag:boolean):void;
  Build(theRange?:Message_ProgressRange):void;
  HasErrors():boolean;
}
export interface BRepMesh_IncrementalMesh extends EmbindObject { Perform(theRange:Message_ProgressRange):void }
export interface Poly_Triangle extends EmbindObject { Value(theIndex:number):number }
export interface Poly_Triangulation extends EmbindObject {
  NbNodes():number;NbTriangles():number;Node(theIndex:number):gp_Pnt;Triangle(theIndex:number):Poly_Triangle;Normal(theIndex:number):gp_Dir;HasUVNodes():boolean;UVNode(theIndex:number):EmbindObject&{X():number;Y():number};
  IsNull?():boolean;
}
export interface GProp_GProps extends EmbindObject { Mass():number }
export interface BRepGProp_Face extends EmbindObject { Normal(U:number,V:number,P:gp_Pnt,VNor:gp_Vec):void }
export interface Bnd_Box extends EmbindObject {
  IsVoid():boolean;GetXMin():number;GetXMax():number;GetYMin():number;GetYMax():number;GetZMin():number;GetZMax():number;
}
export interface BRepCheck_Analyzer extends EmbindObject { Init(S:TopoDS_Shape,GeomControls?:boolean):void;IsValid():boolean }
export interface BRepExtrema_DistShapeShape extends EmbindObject {
  IsDone():boolean;Value():number;InnerSolution():boolean;PointOnShape1(N:number):gp_Pnt;PointOnShape2(N:number):gp_Pnt;
}

export type TCollection_ExtendedString=EmbindObject;
export interface TDF_Label extends EmbindObject {
  IsNull():boolean;Father():TDF_Label;Tag():number;Root():TDF_Label;
  NbChildren():number;FindChild(aTag:number,create?:boolean):TDF_Label;
  ForgetAllAttributes(clearChildren?:boolean):void;
}
export interface TDocStd_Document extends EmbindObject { Main():TDF_Label }
export interface XCAFDoc_ShapeTool extends EmbindObject {
  NewShape():TDF_Label;
  AddShape(S:TopoDS_Shape,makeAssembly?:boolean,makePrepare?:boolean):TDF_Label;
  AddComponent(assembly:TDF_Label,comp:TDF_Label,Loc:TopLoc_Location):TDF_Label;
  AddSubShape(shapeL:TDF_Label,sub:TopoDS_Shape):TDF_Label;
  UpdateAssemblies():void;
  FindShape(S:TopoDS_Shape,findInstance:boolean):TDF_Label;
  Search(S:TopoDS_Shape,L:TDF_Label,findInstance:boolean,findComponent:boolean,findSubshape:boolean):boolean;
}
export type Quantity_ColorRGBA=EmbindObject;
export interface XCAFDoc_ColorTool extends EmbindObject { SetColor(L:TDF_Label,Color:Quantity_ColorRGBA,type_:XCAFDoc_ColorType):void }
export type Standard_Transient=EmbindObject;
export interface StepData_StepModel extends EmbindObject { Value(num:number):Standard_Transient }
export interface STEPControl_Reader extends EmbindObject {
  ReadFile(filename:string):IFSelect_ReturnStatus;
  StepModel():StepData_StepModel;
  TransferEntity(start:Standard_Transient,theProgress?:Message_ProgressRange):boolean;
  TransferRoots(theProgress?:Message_ProgressRange):number;
  NbShapes():number;
  Shape(num?:number):TopoDS_Shape;
}
export interface STEPControl_Writer extends EmbindObject {
  Transfer(sh:TopoDS_Shape,mode:STEPControl_StepModelType,compgraph:boolean,theProgress:Message_ProgressRange):IFSelect_ReturnStatus;
  Write(theFileName:string):IFSelect_ReturnStatus;
}
export interface STEPCAFControl_Writer extends EmbindObject {
  SetColorMode(theColorMode:boolean):void;SetNameMode(theNameMode:boolean):void;
  SetLayerMode(theLayerMode:boolean):void;SetPropsMode(thePropsMode:boolean):void;
  Perform(theDoc:TDocStd_Document,theFileName:string,theProgress:Message_ProgressRange):boolean;
}

export interface BooleanOperationClass {
  new():BRepAlgoAPI_BuilderAlgo;
  new(S1:TopoDS_Shape,S2:TopoDS_Shape,theRange?:Message_ProgressRange):BRepAlgoAPI_BuilderAlgo;
}

export interface OpenCascade {
  FS:EmscriptenFS;
  wasmMemory:WebAssembly.Memory;

  TopAbs_ShapeEnum:TopAbs_ShapeEnumValues;
  TopAbs_Orientation:TopAbs_OrientationValues;
  IFSelect_ReturnStatus:IFSelect_ReturnStatusValues;
  GeomAbs_SurfaceType:GeomAbs_SurfaceTypeValues;
  BRepOffset_Mode:BRepOffset_ModeValues;
  GeomAbs_JoinType:GeomAbs_JoinTypeValues;
  BRepBuilderAPI_TransitionMode:BRepBuilderAPI_TransitionModeValues;
  XCAFDoc_ColorType:XCAFDoc_ColorTypeValues;
  STEPControl_StepModelType:STEPControl_StepModelTypeValues;

  gp_Pnt:new(theXp:number,theYp:number,theZp:number)=>gp_Pnt;
  gp_Dir:new(theXv:number,theYv:number,theZv:number)=>gp_Dir;
  gp_Vec:new(theXv:number,theYv:number,theZv:number)=>gp_Vec;
  gp_Ax1:new(theP:gp_Pnt,theV:gp_Dir)=>gp_Ax1;
  gp_Ax2:new(P:gp_Pnt,V:gp_Dir,Vx?:gp_Dir)=>gp_Ax2;
  gp_Circ:new(theA2:gp_Ax2,theRadius:number)=>gp_Circ;
  gp_Pln:new(theP:gp_Pnt,theV:gp_Dir)=>gp_Pln;
  gp_Trsf:new()=>gp_Trsf;
  TopLoc_Location:new(T?:gp_Trsf)=>TopLoc_Location;
  Quantity_ColorRGBA:new(theRed:number,theGreen:number,theBlue:number,theAlpha:number)=>Quantity_ColorRGBA;
  Message_ProgressRange:new()=>Message_ProgressRange;
  TCollection_ExtendedString:new(theString:string,theIsMultiByte?:boolean)=>TCollection_ExtendedString;

  TopoDS_Shape:new()=>TopoDS_Shape;
  TopoDS_Compound:new()=>TopoDS_Compound;
  TopoDS_Builder:new()=>TopoDS_Builder;
  TopExp_Explorer:new(S:TopoDS_Shape,ToFind:TopAbs_ShapeEnum,ToAvoid?:TopAbs_ShapeEnum)=>TopExp_Explorer;
  NCollection_List_TopoDS_Shape:new()=>NCollection_List_TopoDS_Shape;
  TopoDS:{
    Edge(shape:TopoDS_Shape):TopoDS_Edge;Face(shape:TopoDS_Shape):TopoDS_Face;
    Vertex(shape:TopoDS_Shape):TopoDS_Vertex;Solid(shape:TopoDS_Shape):TopoDS_Solid;
  };

  BRepBuilderAPI_MakeEdge:{
    new(P1:gp_Pnt,P2:gp_Pnt):BRepBuilderAPI_MakeEdge;
    new(L:Geom_Curve):BRepBuilderAPI_MakeEdge;
  };
  BRepBuilderAPI_MakeWire:new()=>BRepBuilderAPI_MakeWire;
  BRepBuilderAPI_MakeFace:{ new(W:TopoDS_Wire,OnlyPlane?:boolean):BRepBuilderAPI_MakeFace;new(P:gp_Pln):BRepBuilderAPI_MakeFace };
  GC_MakeArcOfCircle:new(theP1:gp_Pnt,theP2:gp_Pnt,theP3:gp_Pnt)=>GC_MakeArcOfCircle;
  ShapeFix_Face:new(face:TopoDS_Face)=>ShapeFix_Face;
  BRepPrimAPI_MakePrism:new(S:TopoDS_Shape,V:gp_Vec,Copy?:boolean,Canonize?:boolean)=>BRepBuilderAPI_MakeShape;
  BRepPrimAPI_MakeRevol:{
    new(S:TopoDS_Shape,A:gp_Ax1,Copy?:boolean):BRepBuilderAPI_MakeShape;
    new(S:TopoDS_Shape,A:gp_Ax1,D:number,Copy?:boolean):BRepBuilderAPI_MakeShape;
  };
  BRepPrimAPI_MakeBox:new(dx:number,dy:number,dz:number)=>BRepBuilderAPI_MakeShape;
  BRepPrimAPI_MakeCylinder:new(R:number,H:number)=>BRepBuilderAPI_MakeShape;
  BRepPrimAPI_MakeSphere:new(R:number)=>BRepBuilderAPI_MakeShape;
  BRepOffsetAPI_MakePipeShell:new(Spine:TopoDS_Wire)=>BRepOffsetAPI_MakePipeShell;
  BRepOffsetAPI_ThruSections:new(isSolid?:boolean,ruled?:boolean,pres3d?:number)=>BRepOffsetAPI_ThruSections;
  BRepOffsetAPI_MakeOffsetShape:new()=>BRepOffsetAPI_MakeOffsetShape;
  BRepAlgoAPI_Cut:BooleanOperationClass;
  BRepAlgoAPI_Common:BooleanOperationClass;
  BRepAlgoAPI_Fuse:BooleanOperationClass;
  BRepAlgoAPI_Splitter:new()=>BRepAlgoAPI_BuilderAlgo;
  BRepMesh_IncrementalMesh:new(theShape:TopoDS_Shape,theLinDeflection:number,isRelative?:boolean,theAngDeflection?:number,isInParallel?:boolean)=>BRepMesh_IncrementalMesh;
  BRepAdaptor_Surface:new(F:TopoDS_Face,R?:boolean)=>BRepAdaptor_Surface;
  BRepAdaptor_Curve:new(E:TopoDS_Edge)=>BRepAdaptor_Curve;
  BRepCheck_Analyzer:new(S:TopoDS_Shape,GeomControls?:boolean,theIsParallel?:boolean,theIsExact?:boolean)=>BRepCheck_Analyzer;
  BRepExtrema_DistShapeShape:new(Shape1:TopoDS_Shape,Shape2:TopoDS_Shape)=>BRepExtrema_DistShapeShape;
  BRepBuilderAPI_MakeVertex:new(P:gp_Pnt)=>EmbindObject & {Vertex():TopoDS_Vertex};
  BRepBuilderAPI_Transform:new(S:TopoDS_Shape,T:gp_Trsf,Copy:boolean)=>BRepBuilderAPI_MakeShape;
  GProp_GProps:new()=>GProp_GProps;
  BRepGProp_Face:new(F:TopoDS_Face,IsUseSpan?:boolean)=>BRepGProp_Face;
  Bnd_Box:new()=>Bnd_Box;

  BRepGProp:{
    SurfaceProperties(S:TopoDS_Shape,SProps:GProp_GProps,SkipShared:boolean,UseTriangulation:boolean):void;
    LinearProperties(S:TopoDS_Shape,LProps:GProp_GProps,SkipShared:boolean,UseTriangulation:boolean):void;
    VolumeProperties(S:TopoDS_Shape,VProps:GProp_GProps,OnlyClosed:boolean,SkipShared:boolean,UseTriangulation:boolean):void;
    VolumeProperties(S:TopoDS_Shape,VProps:GProp_GProps,Eps:number,OnlyClosed:boolean,SkipShared:boolean):number;
    VolumePropertiesGK(S:TopoDS_Shape,VProps:GProp_GProps,Pln:gp_Pln,Eps:number,OnlyClosed:boolean,IsUseSpan:boolean,CGFlag:boolean,IFlag:boolean,SkipShared:boolean):number;
  };
  BRepBndLib:{ AddOptimal(S:TopoDS_Shape,B:Bnd_Box,useTriangulation:boolean,useShapeTolerance:boolean):void };
  BRepLib:{ OrientClosedSolid(solid:TopoDS_Solid):boolean };
  BRepLib_ToolTriangulatedShape:{ ComputeNormals(theFace:TopoDS_Face,theTris:Poly_Triangulation):void };
  BRepTools:{ Clean(theShape:TopoDS_Shape,theForce?:boolean):void };
  BRep_Tool:{
    Pnt(V:TopoDS_Vertex):gp_Pnt;
    Surface(F:TopoDS_Face):Geom_Surface;
    Triangulation(theFace:TopoDS_Face,theLocation:TopLoc_Location,theMeshPurpose:number):Poly_Triangulation|null;
    Tolerance(F:TopoDS_Face):number;
  };

  TDocStd_Document:new(astorageformat:TCollection_ExtendedString)=>TDocStd_Document;
  TDF_Label:new()=>TDF_Label;
  TDataStd_Name:{ Set(label:TDF_Label,string_:TCollection_ExtendedString):EmbindObject };
  XCAFDoc_DocumentTool:{ ShapeTool(acces:TDF_Label):XCAFDoc_ShapeTool;ColorTool(acces:TDF_Label):XCAFDoc_ColorTool };
  XCAFDoc_ShapeTool:{
    GetShape(L:TDF_Label):TopoDS_Shape;
    GetLocation(L:TDF_Label):TopLoc_Location;
    GetReferredShape(L:TDF_Label,Label:TDF_Label):boolean;
    IsAssembly(L:TDF_Label):boolean;
    IsComponent(L:TDF_Label):boolean;
  };
  STEPControl_Reader:new()=>STEPControl_Reader;
  STEPControl_Writer:new()=>STEPControl_Writer;
  STEPCAFControl_Writer:new()=>STEPCAFControl_Writer;
  Interface_Static:{ SetCVal(name:string,val:string):boolean;SetIVal(name:string,val:number):boolean;SetRVal(name:string,val:number):boolean };
}
