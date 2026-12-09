import type { Oc } from './kernel.js';
import type { EmbindObject, STEPControl_Reader, StepData_StepModel, TDF_Label, TopAbs_ShapeEnumValues, TopoDS_Edge, TopoDS_Shape, gp_Dir, gp_Pnt } from './occt-types.js';
import { IDENTITY16, invertRigid, multiply, readStepStructure } from './step-structure.js';
import type { Matrix16, StepItemColor, StepLeaf, StepStructure } from './step-structure.js';
import { MATCH_TOLERANCE_MM, fileFrame, matchParts, partKey } from './match.js';
import { registerRigid } from './register.js';
import type { Point2, SectionArc, SectionCircle, SectionLine, SectionProfile } from '../frame-geometry.js';
import { at, must } from '../checked.js';

export type { Matrix16 } from './step-structure.js';
export const IDENTITY:Matrix16=IDENTITY16;

const SAME_PART_MM=0.05;
const MESH_FIT_MM=1.25;

const AXIS_TURNS:readonly (readonly number[])[]=(()=>{
  const out:number[][]=[];
  for(const [i,j,k] of [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]] as const) for(const sx of [1,-1]) for(const sy of [1,-1]) for(const sz of [1,-1]){
    const m:[number,number,number,number,number,number,number,number,number]=[0,0,0,0,0,0,0,0,0];
    m[i]=sx;m[3+j]=sy;m[6+k]=sz;
    const det=m[0]*(m[4]*m[8]-m[5]*m[7])-m[1]*(m[3]*m[8]-m[5]*m[6])+m[2]*(m[3]*m[7]-m[4]*m[6]);
    if(det>0) out.push(m);
  }
  return out;
})();

export const FINISH=Object.freeze({
  beam:Object.freeze([96/255,96/255,96/255]),
  clearBeam:Object.freeze([199/255,199/255,199/255]),
  rail:Object.freeze([160/255,160/255,160/255]),
  belt:Object.freeze([39/255,39/255,39/255])
});

export interface StepSource {
  url:string;
  folder:string;label:string;
  id?:string;place?:string;
  seats?:readonly Matrix16[];
  seatAt?:Matrix16;
  group?:readonly string[];
  partName?:string;
}
export const sourceId=(source:{url:string;id?:string})=>source.id||source.url;
export interface BuildPart {
  key:string;name:string;shown:boolean;
  at?:Matrix16;placements:readonly Matrix16[];
  group:readonly string[];
  file?:string;
  center?:readonly number[];
  id?:string;
  meshPoints?:readonly number[];
}
export interface RailHoles { zMm:readonly number[];throughDiaMm:number;counterboreDiaMm:number;counterboreDepthMm:number;leadInChamferMm:number }
export interface ExtrusionPart { name:string;profile:SectionProfile;lengthMm:number;matrix:Matrix16;color?:readonly number[];role?:string;group?:readonly string[] }
export interface RailPart { name:string;profile:SectionProfile;lengthMm:number;matrix:Matrix16;holes:RailHoles;color?:readonly number[];role?:string;group?:readonly string[] }
export interface BeltPrimitive { type:string;start:readonly number[];end:readonly number[];center?:readonly number[];radius?:number;startAngle?:number;sweep?:number;length?:number }
export interface BeltPart { name:string;primitives:readonly BeltPrimitive[];pathLengthMm:number;widthMm:number;thicknessMm:number;
  offsetMm?:readonly [number,number];matrix:Matrix16;color?:readonly number[] }
export interface AssemblyInput {
  name:string;
  sources:readonly StepSource[];
  parts:readonly BuildPart[];
  extrusions:readonly ExtrusionPart[];
  rails:readonly RailPart[];
  belts:readonly BeltPart[];
  groups?:{frame:string;belts:string};
  groupNames?:Readonly<Record<string,string>>;
  writePcurves?:boolean;
}
export interface AssemblyProgress { phase:'files'|'read'|'generate'|'write';done:number;total:number;bytes?:number;label?:string }
export interface AssemblyIO {
  fetchFile:(url:string)=>Promise<Uint8Array>;
  progress?:(progress:AssemblyProgress)=>void;
}
export interface GeneratedStat { name:string;kind:'extrusion'|'rail'|'belt';matrix:Matrix16;lengthMm?:number;holes?:number;
  widthMm?:number;thicknessMm?:number;pathLengthMm?:number;spineLengthMm?:number;sweptLengthMm?:number;
  bandLengthMm?:number;volumeMm3:number;role?:string }
export interface SourceStat {
  url:string;folder:string;label:string;bytes:number;
  id?:string;
  error?:string;
  parts:number;placed:number;
  notInBuild:number;hidden:number;
  covered?:number;
  frameScore:number;
  centred:number;
  colors:number;colorsLost:number;
}
export interface AssemblyStats {
  timings:Record<string,number>;
  sources:SourceStat[];
  placedFromFiles:number;placedReused:number;
  unplaced:number[];
  unfitted?:number[];
  generated:GeneratedStat[];
  bytes:number;heapBytes:number;
}

const now=()=>(globalThis.performance?performance.now():Date.now());

export function matrixProblems(value:unknown):string[]{
  if(!Array.isArray(value)||value.length!==16||!value.every(v=>typeof v==='number'&&Number.isFinite(v))) return ['a placement is 16 finite numbers'];
  const m=value as number[];
  if(Math.abs(at(m,12))+Math.abs(at(m,13))+Math.abs(at(m,14))>1e-9||Math.abs(at(m,15)-1)>1e-9) return ['a placement\'s bottom row is 0 0 0 1'];
  return [];
}

export { multiply } from './step-structure.js';

export function srgbToLinear(c:number):number{
  return c<=0.04045?c/12.92:Math.pow((c+0.055)/1.055,2.4);
}

export function treeName(name:string):string{
  return String(name||'').replace(/:\d+$/,'').replace(/^_+/,'').replace(/_+/g,' ').replace(/\s+/g,' ').trim();
}

class Scope {
  private readonly held:Array<{delete:()=>void}>=[];
  own<T>(value:T):T{ if(value&&typeof (value as {delete?:unknown}).delete==='function') this.held.push(value as unknown as {delete:()=>void});return value; }
  dispose():void{
    for(let i=this.held.length-1;i>=0;i--){ try{ at(this.held,i).delete(); }catch(_){ } }
    this.held.length=0;
  }
}

const wholeName=(source:StepSource,leaf:StepLeaf)=>source.partName||treeName(leaf.names[leaf.names.length-1]||'');

interface ReadSource {
  source:StepSource;stat:SourceStat;bytes:Uint8Array|null;leaves:StepLeaf[];
  colors:ReadonlyMap<number,readonly StepItemColor[]>;
  frame:Matrix16|null;matched:number[];
  members:Set<number>;
}

const latin1=new TextDecoder('latin1');

export async function assembleStep(oc:Oc,input:AssemblyInput,io:AssemblyIO):Promise<{step:Uint8Array;stats:AssemblyStats}>{
  const scope=new Scope();
  const o=<T>(value:T)=>scope.own(value);
  const t0=now();
  const stats:AssemblyStats={timings:{},sources:[],placedFromFiles:0,placedReused:0,unplaced:[],generated:[],bytes:0,heapBytes:0};
  const mark=(key:string,start:number)=>{ stats.timings[key]=Math.round((stats.timings[key]||0)+now()-start); };
  const progress=()=>o(new oc.Message_ProgressRange());
  const ext=(value:string)=>o(new oc.TCollection_ExtendedString(String(value),true));
  const doc=o(new oc.TDocStd_Document(ext('XmlXCAF')));
  try{
    const shapes=o(oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main()));
    const colors=o(oc.XCAFDoc_DocumentTool.ColorTool(doc.Main()));
    const setName=(label:TDF_Label,name:string)=>{ oc.TDataStd_Name.Set(label,ext(name)); };
    const setLinear=(label:TDF_Label,rgb:readonly number[])=>{
      colors.SetColor(label,o(new oc.Quantity_ColorRGBA(at(rgb,0),at(rgb,1),at(rgb,2),1)),oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
    };
    const setSrgb=(label:TDF_Label,rgb:readonly number[])=>setLinear(label,[srgbToLinear(at(rgb,0)),srgbToLinear(at(rgb,1)),srgbToLinear(at(rgb,2))]);
    const location=(m:Matrix16)=>{
      const problems=matrixProblems(m);
      if(problems.length) throw new Error(problems[0]);
      const trsf=o(new oc.gp_Trsf());
      trsf.SetValues(at(m,0),at(m,1),at(m,2),at(m,3),at(m,4),at(m,5),at(m,6),at(m,7),at(m,8),at(m,9),at(m,10),at(m,11));
      return o(new oc.TopLoc_Location(trsf));
    };
    const top=o(shapes.NewShape());setName(top,input.name||'Build');
    const groups=new Map<string,{label:TDF_Label;parent:TDF_Label;name:string}>();
    const renamed=(name:string)=>input.groupNames?.[name]||name;
    const group=(raw:readonly string[]):TDF_Label=>{
      const path=raw.map(renamed);
      let parent=top;
      for(const [i,name] of path.entries()){
        const key=path.slice(0,i+1).join('\u0000');
        let known=groups.get(key);
        if(!known){ const label=o(shapes.NewShape());setName(label,name);known={label,parent,name};groups.set(key,known); }
        parent=known.label;
      }
      return parent;
    };
    const place=(parent:TDF_Label,part:TDF_Label,name:string,matrix:Matrix16)=>{ setName(o(shapes.AddComponent(parent,part,location(matrix))),name); };
    const worldCentre=(placed:readonly {shape:TopoDS_Shape|null;matrix:Matrix16}[]):number[]|null=>{
      const box=o(new oc.Bnd_Box());
      for(const {shape,matrix} of placed){
        if(!shape) return null;
        oc.BRepBndLib.AddOptimal(o(shape.Moved(location(matrix),false)),box,false,false);
      }
      return box.IsVoid()?null:[(box.GetXMin()+box.GetXMax())/2,(box.GetYMin()+box.GetYMax())/2,(box.GetZMin()+box.GetZMax())/2];
    };

    const parts=input.parts||[];
    const candidates=parts.map(part=>part.at?{key:part.key,matrix:part.at}:null);
    const matchable=candidates.flatMap((candidate,i)=>candidate?[{...candidate,index:i}]:[]);
    let t=now();
    let fetched=0,fetchedBytes=0;
    const fetches=new Map<string,Promise<Uint8Array>>();
    const fetchOnce=(url:string)=>{
      let pending=fetches.get(url);
      if(!pending){ pending=io.fetchFile(url).then(bytes=>{ fetchedBytes+=bytes.length;return bytes; });fetches.set(url,pending); }
      return pending;
    };
    const sources:ReadSource[]=await Promise.all((input.sources||[]).map(async source=>{
      const stat:SourceStat={url:source.url,id:sourceId(source),folder:source.folder,label:source.label,bytes:0,parts:0,placed:0,notInBuild:0,hidden:0,frameScore:0,centred:0,colors:0,colorsLost:0};
      stats.sources.push(stat);
      try{
        const bytes=await fetchOnce(source.url);
        stat.bytes=bytes.length;
        return {source,stat,bytes,leaves:[],colors:new Map(),frame:null,matched:[],members:new Set<number>()};
      }catch(error){
        stat.error=error instanceof Error?error.message:String(error);
        return {source,stat,bytes:null,leaves:[],colors:new Map(),frame:null,matched:[],members:new Set<number>()};
      }finally{
        io.progress?.({phase:'files',done:++fetched,total:(input.sources||[]).length,bytes:fetchedBytes,label:source.label});
      }
    }));
    mark('fetchFiles',t);t=now();

    const kernelFiles=new Map<string,{reader:STEPControl_Reader;model:StepData_StepModel}|null>();
    const transferred=new Map<string,TopoDS_Shape|null>();
    const labelKey=(read:ReadSource,leaf:StepLeaf)=>read.source.url+'#'+leaf.definition;
    const shapeOf=(read:ReadSource,leaf:StepLeaf):TopoDS_Shape|null=>{
      const key=labelKey(read,leaf);
      const known=transferred.get(key);
      if(known!==undefined) return known;
      let file=kernelFiles.get(read.source.url);
      if(file===undefined){
        file=null;
        if(read.bytes){
          const path='/source.step';
          oc.FS.writeFile(path,read.bytes);
          const reader=o(new oc.STEPControl_Reader());
          const status=reader.ReadFile(path);
          oc.FS.unlink(path);
          if(status===oc.IFSelect_ReturnStatus.IFSelect_RetDone) file={reader,model:o(reader.StepModel())};
        }
        kernelFiles.set(read.source.url,file);
      }
      let shape:TopoDS_Shape|null=null;
      if(file){
        const before=file.reader.NbShapes();
        const entity=o(file.model.Value(leaf.rank));
        if(file.reader.TransferEntity(entity,progress())&&file.reader.NbShapes()>before) shape=o(file.reader.Shape(file.reader.NbShapes()));
      }
      transferred.set(key,shape);
      return shape;
    };

    const centred=matchable.some(candidate=>at(parts,candidate.index).center);
    const matchCentres=(read:ReadSource,frame:Matrix16)=>{
      const free=new Map<string,number[]>();
      matchable.forEach((candidate,j)=>{
        if(claimed.has(j)||!at(parts,candidate.index).center) return;
        const list=free.get(candidate.key);
        if(list) list.push(j);else free.set(candidate.key,[j]);
      });
      if(!free.size) return;
      const nodes=new Map<string,{key:string;depth:number;members:number[]}>();
      read.leaves.forEach((leaf,l)=>leaf.names.forEach((name,k)=>{
        const path=leaf.names.slice(0,k+1).join('\u0000');
        const node=nodes.get(path);
        if(node) node.members.push(l);else nodes.set(path,{key:partKey(name),depth:k+1,members:[l]});
      }));
      const pairs:Array<[number,string,number]>=[];
      nodes.forEach((node,path)=>{
        const wanted=free.get(node.key);
        if(!wanted||node.members.some(l=>at(read.matched,l)>=0)) return;
        const centre=worldCentre(node.members.map(l=>{ const leaf=at(read.leaves,l);return {shape:shapeOf(read,leaf),matrix:multiply(frame,leaf.matrix)}; }));
        if(!centre) return;
        wanted.forEach(j=>{
          const c=must(at(parts,at(matchable,j).index).center,'a centred part');
          const gap=Math.hypot(at(c,0)-at(centre,0),at(c,1)-at(centre,1),at(c,2)-at(centre,2));
          if(gap<=MATCH_TOLERANCE_MM) pairs.push([gap,path,j]);
        });
      });
      pairs.sort((a,b)=>a[0]-b[0]||(a[1]<b[1]?-1:a[1]>b[1]?1:0)||a[2]-b[2]);
      for(const [,path,j] of pairs){
        const node=must(nodes.get(path),'a centred node');
        if(claimed.has(j)||node.members.some(l=>at(read.matched,l)>=0)) continue;
        claimed.add(j);
        const index=at(matchable,j).index;
        node.members.forEach(l=>{ read.matched[l]=index;if(at(read.leaves,l).names.length>node.depth) read.members.add(l); });
        read.stat.centred+=node.members.length;
      }
    };

    const positionOf=new Map(matchable.map((candidate,j)=>[candidate.index,j]));
    const centreFrame=(read:ReadSource,pool:readonly {key:string;index:number}[]):{matrix:Matrix16;score:number}|null=>{
      const targets=new Map<string,number[][]>();
      pool.forEach(candidate=>{
        const c=at(parts,candidate.index).center;
        if(!c) return;
        const list=targets.get(candidate.key);
        if(list) list.push([...c]);else targets.set(candidate.key,[[...c]]);
      });
      const own=read.leaves.flatMap(leaf=>{
        const key=partKey(leaf.names[leaf.names.length-1]||'');
        if(!targets.has(key)) return [];
        const c=worldCentre([{shape:shapeOf(read,leaf),matrix:leaf.matrix}]);
        return c?[{key,c}]:[];
      });
      if(!own.length) return null;
      const counts=new Map<string,number>();
      own.forEach(item=>counts.set(item.key,(counts.get(item.key)||0)+1));
      const fewest=Math.min(...own.map(item=>counts.get(item.key)||0));
      const anchors=own.filter(item=>(counts.get(item.key)||0)===fewest).slice(0,4);
      let best:{matrix:Matrix16;score:number}|null=null;
      const tried=new Set<string>();
      for(const r of AXIS_TURNS) for(const anchor of anchors) for(const target of targets.get(anchor.key)||[]){
        const turned=(c:readonly number[])=>[0,1,2].map(k=>at(r,3*k)*at(c,0)+at(r,3*k+1)*at(c,1)+at(r,3*k+2)*at(c,2));
        const a=turned(anchor.c);
        const shift=[0,1,2].map(k=>at(target,k)-at(a,k));
        const matrix=[at(r,0),at(r,1),at(r,2),at(shift,0),at(r,3),at(r,4),at(r,5),at(shift,1),at(r,6),at(r,7),at(r,8),at(shift,2),0,0,0,1];
        const signature=matrix.map(v=>Math.round(v*100)).join(',');
        if(tried.has(signature)) continue;
        tried.add(signature);
        const score=own.reduce((sum,item)=>{
          const w=turned(item.c).map((v,k)=>v+at(shift,k));
          return sum+((targets.get(item.key)||[]).some(t=>Math.hypot(at(t,0)-at(w,0),at(t,1)-at(w,1),at(t,2)-at(w,2))<=MATCH_TOLERANCE_MM)?1:0);
        },0);
        if(!best||score>best.score) best={matrix,score};
      }
      return best;
    };

    const structures=new Map<string,StepStructure|string>();
    const claimed=new Set<number>();
    for(const read of sources){
      if(!read.bytes) continue;
      let structure=structures.get(read.source.url);
      if(structure===undefined){
        try{ structure=readStepStructure(latin1.decode(read.bytes)); }
        catch(error){ structure='not a readable STEP file ('+(error instanceof Error?error.message:String(error))+')'; }
        structures.set(read.source.url,structure);
      }
      if(typeof structure==='string'){ read.stat.error=structure;read.bytes=null;continue; }
      read.leaves=structure.leaves;
      read.colors=structure.colors;
      read.stat.parts=read.leaves.length;
      read.matched=read.leaves.map(()=>-1);
      if(read.source.seats) continue;
      const leaves=read.leaves.map(leaf=>({key:partKey(leaf.names[leaf.names.length-1]||''),matrix:leaf.matrix}));
      const id=sourceId(read.source);
      const free=matchable.filter((_,j)=>!claimed.has(j));
      const own=free.filter(candidate=>at(parts,candidate.index).file===id);
      const pool=own.length?own:free;
      const frame=fileFrame(leaves,pool);
      read.stat.frameScore=frame.score;
      const matchIn=(matrix:Matrix16,origins:boolean)=>{
        read.frame=matrix;
        const byOrigin=(sameAxes:boolean)=>{
          const rest=leaves.flatMap((_,l)=>at(read.matched,l)<0?[l]:[]);
          matchParts(rest.map(l=>at(leaves,l)),matchable,matrix,claimed,{sameAxes})
            .forEach((i,k)=>{ if(i>=0) read.matched[at(rest,k)]=at(matchable,i).index; });
        };
        if(centred){ byOrigin(true);matchCentres(read,matrix); }
        if(origins) byOrigin(false);
      };
      if(frame.matrix) matchIn(frame.matrix,true);
      const placed=()=>read.matched.filter(i=>i>=0).length;
      if(centred&&placed()*2<read.leaves.length){
        const byCentre=centreFrame(read,pool);
        if(byCentre&&byCentre.score>placed()){
          read.matched.forEach(i=>{ if(i>=0) claimed.delete(must(positionOf.get(i),'a claimed part')); });
          read.matched=read.leaves.map(()=>-1);read.members.clear();read.stat.centred=0;
          read.stat.frameScore=byCentre.score;
          matchIn(byCentre.matrix,false);
        }
      }
    }
    mark('matchFiles',t);

    const covered=new Set<number>();
    const seatedBoxes:number[][]=[];
    const seatedCentres:{key:string;centre:number[]}[]=[];
    const boxOf=(shape:TopoDS_Shape|null,matrix:Matrix16):number[]|null=>{
      if(!shape) return null;
      const box=o(new oc.Bnd_Box());
      oc.BRepBndLib.AddOptimal(o(shape.Moved(location(matrix),false)),box,false,false);
      return box.IsVoid()?null:[box.GetXMin(),box.GetYMin(),box.GetZMin(),box.GetXMax(),box.GetYMax(),box.GetZMax()];
    };
    sources.forEach(read=>{
      const seatAt=read.source.seatAt;
      if(!read.source.seats||!seatAt||!read.bytes) return;
      read.leaves.forEach(leaf=>{
        const box=boxOf(shapeOf(read,leaf),multiply(seatAt,leaf.matrix));
        if(!box) return;
        seatedBoxes.push(box);
        seatedCentres.push({key:partKey(leaf.names[leaf.names.length-1]||''),centre:[0,1,2].map(k=>(at(box,k)+at(box,k+3))/2)});
      });
    });
    if(seatedBoxes.length) sources.forEach(read=>{
      if(read.source.seats||!read.bytes||!read.frame) return;
      const frame=read.frame;
      read.leaves.forEach((leaf,l)=>{
        const i=at(read.matched,l);
        if(i<0) return;
        const box=boxOf(shapeOf(read,leaf),multiply(frame,leaf.matrix));
        if(!box||!seatedBoxes.some(other=>other.every((v,k)=>Math.abs(v-at(box,k))<=SAME_PART_MM))) return;
        read.matched[l]=-1;covered.add(i);read.stat.covered=(read.stat.covered||0)+1;
      });
    });

    const fits=new Map<string,Matrix16|null>();
    const meshIds=new Map<readonly number[],number>();
    const shapePoints=(shape:TopoDS_Shape):Float64Array=>{
      o(new oc.BRepMesh_IncrementalMesh(shape,0.05,false,0.3,false)).Perform(progress());
      const out:number[]=[];
      const faces=o(new oc.TopExp_Explorer(shape,oc.TopAbs_ShapeEnum.TopAbs_FACE));
      while(faces.More()){
        const where=o(new oc.TopLoc_Location());
        const mesh=oc.BRep_Tool.Triangulation(o(oc.TopoDS.Face(o(faces.Current()))),where,0);
        if(mesh){
          o(mesh);
          const move=where.IsIdentity()?null:o(where.Transformation());
          for(let n=1;n<=mesh.NbNodes();n++){
            const node=o(mesh.Node(n)), p=move?o(node.Transformed(move)):node;
            out.push(p.X(),p.Y(),p.Z());
          }
        }
        faces.Next();
      }
      oc.BRepTools.Clean(shape,true);
      return Float64Array.from(out);
    };
    const fitted=(read:ReadSource,leaf:StepLeaf,points:readonly number[]):Matrix16|null=>{
      let mesh=meshIds.get(points);
      if(mesh===undefined){ mesh=meshIds.size;meshIds.set(points,mesh); }
      const key=labelKey(read,leaf)+'|'+mesh;
      const known=fits.get(key);
      if(known!==undefined) return known;
      const shape=shapeOf(read,leaf);
      const frame=shape?registerRigid(shapePoints(shape),Float64Array.from(points),MESH_FIT_MM)?.matrix??null:null;
      fits.set(key,frame);
      return frame;
    };

    const placedParts=new Set<number>();
    sources.forEach(read=>read.matched.forEach(i=>{ if(i>=0) placedParts.add(i); }));
    const library=new Map<string,{read:ReadSource;leaf:StepLeaf}[]>();
    sources.forEach(read=>{ if(read.bytes) read.leaves.forEach(leaf=>{
      const key=partKey(leaf.names[leaf.names.length-1]||''), known=library.get(key);
      if(!known) library.set(key,[{read,leaf}]);
      else if(!known.some(item=>item.read.source.url===read.source.url&&item.leaf.definition===leaf.definition)) known.push({read,leaf});
    }); });
    const failed=new Set(sources.filter(read=>!read.bytes).map(read=>sourceId(read.source)));
    const reuse=new Map<number,{read:ReadSource;leaf:StepLeaf;frame?:Matrix16}>();
    const unfitted:number[]=[];
    parts.forEach((part,i)=>{
      if(!part.shown||placedParts.has(i)||covered.has(i)||!part.placements.length) return;
      const named=part.file&&failed.has(part.file)?undefined:library.get(part.key);
      const meshPoints=part.meshPoints;
      if(named&&meshPoints){
        let found:{read:ReadSource;leaf:StepLeaf;frame:Matrix16}|undefined;
        for(const item of named){ const frame=fitted(item.read,item.leaf,meshPoints);if(frame){ found={...item,frame};break; } }
        if(found) reuse.set(i,found); else unfitted.push(i);
        return;
      }
      const from=named?.[0];
      const centre=part.center;
      if(centre&&seatedCentres.some(seated=>seated.key===part.key&&Math.hypot(at(seated.centre,0)-at(centre,0),at(seated.centre,1)-at(centre,1),at(seated.centre,2)-at(centre,2))<=MATCH_TOLERANCE_MM)){
        covered.add(i);return;
      }
      if(from&&part.at&&seatedBoxes.length){
        const box=boxOf(shapeOf(from.read,from.leaf),part.at);
        if(box&&seatedBoxes.some(other=>other.every((v,k)=>Math.abs(v-at(box,k))<=SAME_PART_MM))){ covered.add(i);return; }
      }
      if(from) reuse.set(i,from); else stats.unplaced.push(i);
    });
    if(unfitted.length) stats.unfitted=unfitted;

    const subShapes=(shape:TopoDS_Shape,kind:'TopAbs_SOLID'|'TopAbs_FACE')=>{
      const out:TopoDS_Shape[]=[];
      const explorer=o(new oc.TopExp_Explorer(shape,oc.TopAbs_ShapeEnum[kind]));
      while(explorer.More()){ out.push(o(explorer.Current()));explorer.Next(); }
      return out;
    };
    const paint=(read:ReadSource,leaf:StepLeaf,label:TDF_Label,shape:TopoDS_Shape)=>{
      const file=kernelFiles.get(read.source.url);
      const items=read.colors.get(leaf.definition)||[];
      if(!file||!items.length) return;
      const found=new Map<string,TopoDS_Shape[]>();
      for(const item of items){
        const before=file.reader.NbShapes();
        const done=file.reader.TransferEntity(o(file.model.Value(item.rank)),progress())&&file.reader.NbShapes()>before;
        const sub=done?o(file.reader.Shape(file.reader.NbShapes())):null;
        let target:TDF_Label|null=null;
        if(sub&&item.kind==='solid'&&sub.IsSame(shape)) target=label;
        else if(sub){
          const added=o(shapes.AddSubShape(label,sub));
          if(!added.IsNull()) target=added;
          else{
            const kind=item.kind==='solid'?'TopAbs_SOLID':'TopAbs_FACE';
            let pool=found.get(kind);
            if(!pool){ pool=subShapes(shape,kind);found.set(kind,pool); }
            const partner=pool.find(candidate=>candidate.IsPartner(sub));
            const again=partner?o(shapes.AddSubShape(label,partner)):null;
            if(again&&!again.IsNull()) target=again;
          }
        }
        if(target){ setSrgb(target,item.rgb);read.stat.colors++; }
        else read.stat.colorsLost++;
      }
    };

    const partLabels=new Map<string,TDF_Label>();
    const readsTotal=sources.filter(read=>read.bytes).length;
    let readsDone=0;
    for(const read of sources){
      if(!read.bytes) continue;
      t=now();
      const wanted=new Map<number,{leaf:StepLeaf;name:string}>();
      if(read.source.seats) read.leaves.forEach(leaf=>{ if(!wanted.has(leaf.definition)) wanted.set(leaf.definition,{leaf,name:wholeName(read.source,leaf)}); });
      else read.leaves.forEach((leaf,l)=>{
        const i=at(read.matched,l);
        if(i<0){ read.stat.notInBuild++;return; }
        const part=at(parts,i);
        if(!part.shown||!part.placements.length){ read.stat.hidden++;return; }
        const name=read.members.has(l)?treeName(leaf.names[leaf.names.length-1]||''):part.name;
        if(!wanted.has(leaf.definition)) wanted.set(leaf.definition,{leaf,name});
      });
      reuse.forEach((from,i)=>{
        if(from.read!==read||wanted.has(from.leaf.definition)) return;
        wanted.set(from.leaf.definition,{leaf:from.leaf,name:at(parts,i).name});
      });
      for(const want of wanted.values()){
        const key=labelKey(read,want.leaf);
        if(partLabels.has(key)) continue;
        const shape=shapeOf(read,want.leaf);
        if(kernelFiles.get(read.source.url)===null){ read.stat.error='the kernel could not read it';read.bytes=null;break; }
        if(!shape) continue;
        const label=o(shapes.AddShape(shape,false,false));
        setName(label,want.name);
        paint(read,want.leaf,label,shape);
        partLabels.set(key,label);
      }
      read.bytes=null;
      mark('readFiles',t);
      io.progress?.({phase:'read',done:++readsDone,total:readsTotal,label:read.source.label});
    }

    t=now();
    for(const read of sources){
      const seats=read.source.seats;
      if(seats){
        read.leaves.forEach(leaf=>{
          const label=partLabels.get(labelKey(read,leaf));
          if(!label) return;
          const within=leaf.names.slice(0,-1).map(treeName);
          const parent=group(read.source.group?[...read.source.group,...within]:[read.source.folder,read.source.label,...(read.source.place?[read.source.place]:[]),...within]);
          const name=wholeName(read.source,leaf);
          seats.forEach(seat=>place(parent,label,name,multiply(seat,leaf.matrix)));
          read.stat.placed++;
          stats.placedFromFiles+=seats.length;
        });
        continue;
      }
      read.leaves.forEach((leaf,l)=>{
        const i=at(read.matched,l);
        if(i<0) return;
        const part=at(parts,i);
        if(!part.shown||!part.placements.length) return;
        const label=partLabels.get(labelKey(read,leaf));
        if(!label){ if(!stats.unplaced.includes(i)) stats.unplaced.push(i);return; }
        const inFile=multiply(must(read.frame,'the frame of a matched file'),leaf.matrix);
        const fromBaseline=invertRigid(must(part.at,'the baseline placement of a matched part'));
        const parent=group([read.source.folder,read.source.label,...(read.source.place?[read.source.place]:[]),...leaf.names.slice(0,-1).map(treeName)]);
        const name=read.members.has(l)?treeName(leaf.names[leaf.names.length-1]||''):part.name;
        part.placements.forEach(placement=>place(parent,label,name,multiply(multiply(placement,fromBaseline),inFile)));
        read.stat.placed++;
        stats.placedFromFiles+=part.placements.length;
      });
    }
    reuse.forEach((from,i)=>{
      const label=partLabels.get(labelKey(from.read,from.leaf));
      const part=at(parts,i);
      if(!label){ stats.unplaced.push(i);return; }
      const parent=group(part.group);
      const frame=from.frame;
      part.placements.forEach(placement=>place(parent,label,part.name,frame?multiply(placement,frame):placement));
      stats.placedReused+=part.placements.length;
    });
    stats.unplaced.sort((a,b)=>a-b);
    mark('placeParts',t);

    const geometry=new Geometry(oc,o);
    const generatedTotal=(input.extrusions||[]).length+(input.rails||[]).length+(input.belts||[]).length;
    let generatedDone=0;
    const addPart=(groupPath:readonly string[],name:string,shape:TopoDS_Shape,matrix:Matrix16,rgb:readonly number[],stat:Omit<GeneratedStat,'name'|'matrix'>)=>{
      const label=o(shapes.AddShape(shape,false,false));
      setName(label,name);setSrgb(label,rgb);
      place(group(groupPath),label,name,matrix);
      stats.generated.push({name,matrix,...stat});
      io.progress?.({phase:'generate',done:++generatedDone,total:generatedTotal,label:name});
    };
    const frameGroup=[input.groups?.frame||'Frames'], beltGroup=[input.groups?.belts||'Belt paths'];
    t=now();
    for(const part of input.extrusions||[]){
      const solid=geometry.extrusion(part.profile,part.lengthMm);
      addPart(part.group||frameGroup,part.name,solid,part.matrix,part.color||FINISH.beam,
        {kind:'extrusion',lengthMm:part.lengthMm,volumeMm3:geometry.volume(solid),...(part.role?{role:part.role}:{})});
    }
    mark('extrusions',t);t=now();
    for(const part of input.rails||[]){
      const solid=geometry.rail(part.profile,part.lengthMm,part.holes);
      addPart(part.group||frameGroup,part.name,solid,part.matrix,part.color||FINISH.rail,
        {kind:'rail',lengthMm:part.lengthMm,holes:part.holes.zMm.length,volumeMm3:geometry.volume(solid),...(part.role?{role:part.role}:{})});
    }
    mark('rails',t);t=now();
    for(const belt of input.belts||[]){
      const offset=belt.offsetMm||[-belt.thicknessMm/2,belt.thicknessMm/2];
      const {solid,spineLengthMm}=geometry.belt(belt.primitives,belt.widthMm,offset);
      const volumeMm3=geometry.volume(solid);
      const turn=belt.primitives.reduce((sum,s)=>sum+(s.type==='arc'?Number(s.sweep)||0:0),0);
      addPart(beltGroup,belt.name,solid,belt.matrix,belt.color||FINISH.belt,
        {kind:'belt',widthMm:belt.widthMm,thicknessMm:belt.thicknessMm,pathLengthMm:belt.pathLengthMm,
          spineLengthMm,sweptLengthMm:volumeMm3/(belt.widthMm*(offset[1]-offset[0])),
          bandLengthMm:belt.pathLengthMm-(offset[0]+offset[1])/2*turn,volumeMm3});
    }
    mark('belts',t);

    t=now();
    groups.forEach(({label,parent,name})=>setName(o(shapes.AddComponent(parent,label,location(IDENTITY16))),name));
    shapes.UpdateAssemblies();
    mark('updateAssemblies',t);
    t=now();
    io.progress?.({phase:'write',done:0,total:1});
    const writer=o(new oc.STEPCAFControl_Writer());
    const accepted=[oc.Interface_Static.SetCVal('write.step.schema','AP214IS'),oc.Interface_Static.SetCVal('write.step.unit','MM'),
      oc.Interface_Static.SetIVal('write.surfacecurve.mode',input.writePcurves?1:0)];
    if(!accepted.every(Boolean)) throw new Error('The STEP writer refused a setting');
    writer.SetColorMode(true);writer.SetNameMode(true);writer.SetLayerMode(false);writer.SetPropsMode(false);
    const out='/assembly.step';
    if(!writer.Perform(doc,out,progress())) throw new Error('The STEP file could not be written');
    const step=oc.FS.readFile(out);
    oc.FS.unlink(out);
    mark('write',t);
    io.progress?.({phase:'write',done:1,total:1});
    stats.timings.total=Math.round(now()-t0);
    stats.bytes=step.length;
    const memory=oc.wasmMemory as WebAssembly.Memory|undefined;
    stats.heapBytes=memory?memory.buffer.byteLength:0;
    return {step:step.slice(),stats};
  }finally{
    try{ doc.Main().Root().ForgetAllAttributes(true); }catch(_){ }
    scope.dispose();
  }
}

const pointKey=(p:Point2)=>Math.round(p[0]*1e5)+','+Math.round(p[1]*1e5);
type OpenSectionCurve=SectionLine|SectionArc;
type LoopCurve=OpenSectionCurve|SectionCircle;

export function sectionCurveLoops(section:SectionProfile):LoopCurve[][]{
  const loops:LoopCurve[][]=[],open:OpenSectionCurve[]=[];
  for(const curve of section.curves){
    if(curve.t==='circle') loops.push([curve]);
    else if(curve.t==='line'||curve.t==='arc') open.push(curve);
    else throw new Error('unknown section curve '+String((curve as {t?:unknown}).t));
  }
  const used=new Set<number>(),byPoint=new Map<string,number[]>();
  open.forEach((curve,i)=>{ for(const p of [curve.a,curve.b]){ const key=pointKey(p);byPoint.set(key,[...(byPoint.get(key)||[]),i]); } });
  for(let s=0;s<open.length;s++){
    if(used.has(s)) continue;
    const first=at(open,s);
    const loop:LoopCurve[]=[first];used.add(s);
    const startKey=pointKey(first.a);let cursor=pointKey(first.b);
    while(cursor!==startKey){
      const next=(byPoint.get(cursor)||[]).find(i=>!used.has(i));
      if(next===undefined) throw new Error((section.name||'section')+' does not close at '+cursor);
      used.add(next);
      const curve=at(open,next);
      loop.push(curve);
      cursor=pointKey(curve.a)===cursor?pointKey(curve.b):pointKey(curve.a);
    }
    loops.push(loop);
  }
  return loops;
}

const loopSpan=(loop:LoopCurve[])=>{
  const xs:number[]=[],ys:number[]=[];
  for(const c of loop){
    if(c.t==='circle'){ xs.push(c.c[0]-c.r,c.c[0]+c.r);ys.push(c.c[1]-c.r,c.c[1]+c.r); }
    else for(const p of (c.t==='arc'?[c.a,c.b,c.m]:[c.a,c.b])){ xs.push(p[0]);ys.push(p[1]); }
  }
  return (Math.max(...xs)-Math.min(...xs))*(Math.max(...ys)-Math.min(...ys));
};

export class Geometry {
  private readonly oc:Oc;
  private readonly o:<T extends EmbindObject>(value:T)=>T;
  constructor(oc:Oc,o:<T extends EmbindObject>(value:T)=>T){ this.oc=oc; this.o=o; }
  private point(x:number,y:number,z=0){ return this.o(new this.oc.gp_Pnt(x,y,z)); }
  private dir(x:number,y:number,z:number){ return this.o(new this.oc.gp_Dir(x,y,z)); }
  private line(a:gp_Pnt,b:gp_Pnt){ return this.o(this.o(new this.oc.BRepBuilderAPI_MakeEdge(a,b)).Edge()); }
  private arc(a:gp_Pnt,m:gp_Pnt,b:gp_Pnt){
    const curve=this.o(this.o(new this.oc.GC_MakeArcOfCircle(a,m,b)).Value());
    return this.o(this.o(new this.oc.BRepBuilderAPI_MakeEdge(curve)).Edge());
  }
  private circle(center:gp_Pnt,normal:gp_Dir,r:number){
    const circ=this.o(new this.oc.gp_Circ(this.o(new this.oc.gp_Ax2(center,normal)),r));
    return this.o(this.o(new this.oc.BRepBuilderAPI_MakeEdge(circ)).Edge());
  }
  private wire(edges:TopoDS_Edge[]){
    const make=this.o(new this.oc.BRepBuilderAPI_MakeWire());
    for(const edge of edges){ make.Add(edge);if(!make.IsDone()) throw new Error('a wire does not connect'); }
    return this.o(make.Wire());
  }
  private loopWire(loop:LoopCurve[]){
    return this.wire(loop.map(c=>c.t==='line'?this.line(this.point(c.a[0],c.a[1]),this.point(c.b[0],c.b[1]))
      :c.t==='arc'?this.arc(this.point(c.a[0],c.a[1]),this.point(c.m[0],c.m[1]),this.point(c.b[0],c.b[1]))
      :this.circle(this.point(c.c[0],c.c[1]),this.dir(0,0,1),c.r)));
  }
  sectionFace(section:SectionProfile){
    const loops=sectionCurveLoops(section).sort((a,b)=>loopSpan(b)-loopSpan(a));
    const make=this.o(new this.oc.BRepBuilderAPI_MakeFace(this.loopWire(must(loops[0],'a section outline')),true));
    for(const loop of loops.slice(1)) make.Add(this.loopWire(loop));
    if(!make.IsDone()) throw new Error('section face failed for '+(section.name||'section'));
    const fix=this.o(new this.oc.ShapeFix_Face(this.o(make.Face())));
    fix.FixOrientation();fix.Perform(this.o(new this.oc.Message_ProgressRange()));
    return this.o(fix.Face());
  }
  extrusion(section:SectionProfile,lengthMm:number){
    if(!(lengthMm>0)) throw new Error('an extrusion length must be positive');
    const prism=this.o(new this.oc.BRepPrimAPI_MakePrism(this.sectionFace(section),this.o(new this.oc.gp_Vec(0,0,lengthMm)),false,true));
    return this.o(prism.Shape());
  }
  private holeCutter(z:number,topV:number,botV:number,holes:RailHoles){
    const throughR=holes.throughDiaMm/2,counterR=holes.counterboreDiaMm/2,chamfer=holes.leadInChamferMm||0;
    const floorV=topV-holes.counterboreDepthMm,e=0.5;
    const outline:Array<[number,number]>=[[0,botV-e]];
    if(chamfer>0) outline.push([throughR+chamfer+e,botV-e],[throughR,botV+chamfer]);
    else outline.push([throughR,botV-e]);
    outline.push([throughR,floorV],[counterR,floorV]);
    if(chamfer>0) outline.push([counterR,topV-chamfer],[counterR+chamfer+e,topV+e]);
    else outline.push([counterR,topV+e]);
    outline.push([0,topV+e]);
    const points=outline.map(([r,v])=>this.point(r,v,z));
    const face=this.o(this.o(new this.oc.BRepBuilderAPI_MakeFace(this.wire(points.map((p,i)=>this.line(p,at(points,(i+1)%points.length)))),true)).Face());
    const axis=this.o(new this.oc.gp_Ax1(this.point(0,0,z),this.dir(0,1,0)));
    return this.o(this.o(new this.oc.BRepPrimAPI_MakeRevol(face,axis,false)).Shape());
  }
  rail(section:SectionProfile,lengthMm:number,holes:RailHoles){
    const body=this.extrusion(section,lengthMm);
    const vs=section.curves.flatMap(c=>c.t==='circle'?[c.c[1]-c.r,c.c[1]+c.r]:[c.a[1],c.b[1]]);
    const topV=Math.max(...vs),botV=Math.min(...vs);
    const builder=this.o(new this.oc.TopoDS_Builder()),tools=this.o(new this.oc.TopoDS_Compound());
    builder.MakeCompound(tools);
    for(const z of holes.zMm) builder.Add(tools,this.holeCutter(z,topV,botV,holes));
    const cut=this.o(new this.oc.BRepAlgoAPI_Cut(body,tools,this.o(new this.oc.Message_ProgressRange())));
    if(!cut.IsDone()) throw new Error('the rail holes could not be cut');
    const result=this.o(cut.Shape());
    const solids=this.count(result,'TopAbs_SOLID');
    if(solids!==1) throw new Error('a rail came out as '+solids+' solids');
    return result;
  }
  private count(shape:TopoDS_Shape,kind:keyof TopAbs_ShapeEnumValues){
    let n=0;
    const explorer=this.o(new this.oc.TopExp_Explorer(shape,this.oc.TopAbs_ShapeEnum[kind]));
    while(explorer.More()){ n++;explorer.Next(); }
    return n;
  }
  belt(primitives:readonly BeltPrimitive[],widthMm:number,[inner,outer]:readonly [number,number]){
    if(!primitives.length) throw new Error('a belt path is empty');
    const edges=primitives.map(s=>{
      if(s.type==='line') return this.line(this.point(at(s.start,0),at(s.start,1)),this.point(at(s.end,0),at(s.end,1)));
      if(s.type==='arc'){
        const angle=(s.startAngle??NaN)+(s.sweep??NaN)/2, center=must(s.center,'an arc centre'), radius=s.radius??NaN;
        return this.arc(this.point(at(s.start,0),at(s.start,1)),this.point(at(center,0)+radius*Math.cos(angle),at(center,1)+radius*Math.sin(angle)),this.point(at(s.end,0),at(s.end,1)));
      }
      throw new Error('unknown belt primitive '+s.type);
    });
    const spine=this.wire(edges);
    const lengthProps=this.o(new this.oc.GProp_GProps());
    this.oc.BRepGProp.LinearProperties(spine,lengthProps,false,false);
    const spineLengthMm=lengthProps.Mass();
    const first=at(primitives,0);
    let tx:number,ty:number;
    if(first.type==='line'){ tx=at(first.end,0)-at(first.start,0);ty=at(first.end,1)-at(first.start,1); }
    else{ const sense=Math.sign(first.sweep??NaN)||1;tx=-Math.sin(first.startAngle??NaN)*sense;ty=Math.cos(first.startAngle??NaN)*sense; }
    const length=Math.hypot(tx,ty);tx/=length;ty/=length;
    if(!(outer>inner)) throw new Error('a belt band needs a positive thickness');
    const nx=-ty,ny=tx,w=widthMm/2,x0=at(first.start,0),y0=at(first.start,1);
    const corners=([[outer,-w],[outer,w],[inner,w],[inner,-w]] as const).map(([n,z])=>this.point(x0+nx*n,y0+ny*n,z));
    const profile=this.wire(corners.map((p,i)=>this.line(p,at(corners,(i+1)%4))));
    const pipe=this.o(new this.oc.BRepOffsetAPI_MakePipeShell(spine));
    pipe.SetMode(this.dir(0,0,1));
    pipe.SetTransitionMode(this.oc.BRepBuilderAPI_TransitionMode.BRepBuilderAPI_Transformed);
    pipe.Add(profile,false,false);
    pipe.Build(this.o(new this.oc.Message_ProgressRange()));
    if(!pipe.IsDone()) throw new Error('a belt sweep failed');
    if(!pipe.MakeSolid()) throw new Error('a belt sweep did not close into a solid');
    return {solid:this.o(pipe.Shape()),spineLengthMm};
  }
  volume(shape:TopoDS_Shape):number{
    const props=this.o(new this.oc.GProp_GProps());
    this.oc.BRepGProp.VolumeProperties(shape,props,false,false,false);
    return props.Mass();
  }
}
