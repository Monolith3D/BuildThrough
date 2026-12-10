import * as THREE from 'three';
import { MATRIX_STATE } from '../../state-matrix.js';
import { cellsSelected } from '../../matrix-selection-domain.js';
import type { MatrixConfig } from '../../matrix-selection.js';
import { printerGantrySelection } from '../../printer-config.js';
import { GT2_PROFILE } from '../../belt-driver/xy_belt_data.js';
import { ZBeltModel } from '../../belt-driver/z_belt_model.js';
import type { ZBeltModelApi } from '../../belt-driver/z_belt_model.js';
import { gantrySeat, printerBeltMesh, printerXRailHoleSeats } from '../../printer-gantry.js';
import { gantryBeltPathAt, memberPlacement, printerConfigFor, sizingRuleFor, stationDelta } from '../../gantry-sizing.js';
import { FRAME_FINISH_BY_CODE, FRAME_FINISH_GANTRY_ROLES, combinedFrameTier } from '../../frame-config.js';
import { frameProfileFiles, profileFilePath } from '../../frame-geometry.js';
import { MEMBERS_FILE, generatedMembersFor, memberDatumMatrix, memberFastenerMatrices, memberProfileIds, parseMemberSpecs } from '../../generated-members.js';
import type { MemberSpec } from '../../generated-members.js';
import { extrusionSeries, railHoles } from '../../frame-model.js';
import { effectiveMatrixMm } from '../../placement.js';
import { matrixSourceLabel, matrixSourceSegment } from '../../matrix-seed.js';
import { chosenGantrySize, sizingBaselineMm, sizingDocument, validSizingDocument, SIZING_FILE } from '../../configure-sizing.js';
import type { SizingDocument, SizingRule } from '../../configure-sizing.js';
import { memberDrawingSources } from '../../generated-members.js';
import type { SectionProfile } from '../../frame-geometry.js';
import { FINISH, multiply, sourceId, treeName } from '../assembler.js';
import { at, must } from '../../checked.js';
import type { MeshLibrary, MeshLibraryEntry } from '../../meshlib.js';
import type { AssemblyInput, BeltPart, BuildPart, ExtrusionPart, Matrix16, RailPart, StepSource } from '../assembler.js';
import { partKey } from '../match.js';
import { configureHidden, fetchRowRecipes, RECIPE_LINK, recipeSources, rowStepLink, settledBuild, subassemblyFileLabel, subassemblyFolderLabel } from '../adapter.js';
import type { CadRecipe, ConfigureHidden, ConfigureSequence, HiddenPart, ManifestPart, MissingSource, ResolvedStepBuild, StepAdapter, StepManifest } from '../adapter.js';

export interface StepManifestOptions {
  config:Record<string,unknown>;
  build?:ResolvedStepBuild|null;
  hidden?:ConfigureHidden|undefined;
  matrix?:typeof MATRIX_STATE.MAT|undefined;
  size:{x:number;y:number};
  sizing:SizingDocument;
  members?:readonly MemberSpec[];
  parts:readonly ManifestPart[];
  sequence:ConfigureSequence|null;
  sourceUrl:(url:string)=>string|null;
  nameOf?:(comp:string,occId?:string)=>string;
  sections:Readonly<Record<string,SectionProfile>>;
  fastenerMesh?:(libraryKey:string)=>readonly number[]|null;
  zBelt?:ZBeltSource|null;
  name?:string;
  groups:{frame:string;belts:string};
  seats?:Readonly<Record<string,{matrix:readonly number[]}>>|null;
  recipes?:ReadonlyMap<string,CadRecipe>|undefined;
  frameSeats?:Readonly<Record<string,{matrix:readonly number[]}>>|null|undefined;
}

export interface ZBeltSource {
  overrides:Readonly<Record<string,number>>;
  clampComponents:readonly string[];clampToBelt:readonly number[];
  buildCells?:Readonly<Record<string,Readonly<Record<string,string>>>>;
  seats:readonly {station:string;container:string;label?:string;target?:string}[];
}

const translation=([x,y,z]:readonly [number,number,number]):Matrix16=>[1,0,0,x,0,1,0,y,0,0,1,z,0,0,0,1];
const RECIPE_MATCH_MM=0.5;
export function rowMajor(matrix:THREE.Matrix4):number[]{
  const e=matrix.elements;
  return [e[0],e[4],e[8],e[12],e[1],e[5],e[9],e[13],e[2],e[6],e[10],e[14],0,0,0,1];
}
const clean=(values:number[])=>values.map(value=>Math.abs(value)<1e-12?0:value);

function sectionLabels(matrix:typeof MATRIX_STATE.MAT){
  const out=new Map<string,string>();
  (matrix?.sections||[]).forEach((section:{id:string;label?:string;name?:string})=>out.set(section.id,String(section.label||section.name||'')));
  return out;
}

export const RAIL_FASTENER_PARTS:Readonly<Record<string,{comp:string;label:string}>>=Object.freeze({
  'M3x8 SHCS':Object.freeze({comp:'_M3x8 SHCS',label:'screw'}),
  'T-nut M3':Object.freeze({comp:'M3 2020 drop-in T-nut',label:'T-nut'})
});

const ROLE_LABELS:Readonly<Record<string,string>>={'x-beam':'X beam','x-rail':'X rail','y-rail':'Y rail','gantry-y':'Y extrusion',
  'flying-gantry-y':'Y extrusion','rear':'Rear extrusion'};
export function memberName(role:string,pos:string|undefined,profile:string,lengthMm:number):string{
  const side=pos==='left'?'Left ':pos==='right'?'Right ':'';
  const label=ROLE_LABELS[role]||role;
  return side+label+' - '+profile+' x '+lengthMm+' mm';
}
const beltThickness=()=>{
  const value=Number(GT2_PROFILE.thicknessMm);
  if(!Number.isFinite(value)||value<=0) throw new Error('The XY belt profile has no belt thickness');
  return value;
};

function zBeltModel(overrides:Readonly<Record<string,number>>):ZBeltModelApi{
  return ZBeltModel.withSpec({...overrides});
}

export function occurrenceMatrixMm(part:ManifestPart):number[]{
  return effectiveMatrixMm(part);
}

export function sizedPlacements(rule:SizingRule|null,at:Matrix16,x:number,y:number,baselineMm:number):number[][]{
  if(!rule||rule.member) return [[...at]];
  if(rule.hole!=null){
    const now=printerXRailHoleSeats(x), base=printerXRailHoleSeats(baselineMm), hole=Number(rule.hole);
    const out:number[][]=[];
    const seat=now[hole];
    if(seat!=null) out.push(multiply(translation([seat-(base[hole]??NaN),0,0]),at));
    if(hole===0) for(const extra of now.slice(base.length)) out.push(multiply(translation([extra-(base[0]??NaN),0,0]),at));
    return out;
  }
  if(rule.station) return [multiply(translation(stationDelta(rule,x,y)),at)];
  return [[...at]];
}

function manifestGroup(part:ManifestPart):string[]{
  const containers=(Array.isArray(part.rel)&&part.rel.length?part.rel.map(String):String(part.path||'').split('+')).slice(0,-1);
  return containers.map((name,i)=>i===0?matrixSourceLabel(name):treeName(name)).filter(Boolean);
}

export function stationKind(station:string):string{
  return String(station||'').replace(/_(?:left|right)$/,'');
}

export function sizedSubassembliesStepManifest(o:StepManifestOptions):StepManifest{
  const {x,y}=o.size;
  const build=settledBuild(o.config,o.build);
  const config=build.config as MatrixConfig;
  const matrix=o.matrix!==undefined?o.matrix:MATRIX_STATE.MAT;
  const winners=new Set(build.rows.map(String));
  const missing:MissingSource[]=[];
  const {hidden,outOfBuild}=o.hidden||configureHidden(config,o.sequence,o.parts.map(part=>part.occId),matrix);
  const inBuild=o.parts.filter(part=>!outOfBuild.has(part.occId));
  const baseline=o.sizing.baselineMm||250;
  const name=o.nameOf||((comp:string)=>comp);

  const labels=sectionLabels(matrix);
  const sources:(StepSource&{section?:string})[]=[];
  const fileOfSection=new Map<string,string>(), fileOfKind=new Map<string,string>(), fileOfPath=new Map<string,string>();
  const seatedSections=new Set<string>(), seatedKinds=new Set<string>();
  const claimed=new Set<string>(), recipeSections=new Map<string,number>();
  const winning=((matrix?.rows||[])).filter(row=>row.kind!=='option'&&winners.has(String(row.id||row.name)));
  winning.forEach(row=>{
    const section=labels.get(String(row.section||''))||'';
    const link=rowStepLink(row);
    if(link&&RECIPE_LINK.test(link)&&!/belt/i.test(section)) recipeSections.set(link,(recipeSections.get(link)||0)+1);
  });
  winning.forEach(row=>{
    const section=labels.get(String(row.section||''))||'';
    const link=rowStepLink(row);
    const url=link?o.sourceUrl(link):null;
    if(!link||!url||/belt/i.test(section)) return;
    const station=o.sizing.containers[section]?.station;
    const source={url,folder:subassemblyFolderLabel(link),label:subassemblyFileLabel(link)};
    if(RECIPE_LINK.test(link)){
      if(station){
        if(fileOfSection.has(section)) return;
        fileOfSection.set(section,link);seatedSections.add(section);seatedKinds.add(stationKind(station));
      }
      const recipe=o.recipes?.get(link);
      if(!recipe){ missing.push({what:source.label,file:source.label,reason:'its recipe could not be read'});return; }
      if(station){
        const seat=o.seats?.[String(row.id||'')];
        if(!seat){ missing.push({what:source.label,file:source.label,reason:'no seat measured for this recipe ('+STEP_SEATS_FILE+')'});return; }
        const now=multiply(translation(stationDelta(must(o.sizing.containers[section],'the station rule of '+section),x,y)),seat.matrix);
        const place=(recipeSections.get(link)||0)>1?section:undefined;
        sources.push(...recipeSources(recipe,link,o.sourceUrl,place,instance=>[multiply(now,instance.m)],missing));
        return;
      }
      const seat=o.frameSeats?.[String(row.id||'')];
      if(!seat){ missing.push({what:source.label,file:source.label,reason:'no seat measured for this recipe ('+STEP_SEATS_FILE+')'});return; }
      sources.push(...recipeSources(recipe,link,o.sourceUrl,undefined,instance=>{
        const c=Array.isArray(instance.c)&&instance.c.length>=3
          ? multiply(seat.matrix,[1,0,0,at(instance.c,0),0,1,0,at(instance.c,1),0,0,1,at(instance.c,2),0,0,0,1])
          : null;
        const key=partKey(instance.name);
        const part=c&&inBuild.find(candidate=>!claimed.has(candidate.occId)&&partKey(candidate.comp)===key
          &&Array.isArray(candidate.c)&&candidate.c.length>=3
          &&Math.hypot(at(candidate.c,0)-at(c,3),at(candidate.c,1)-at(c,7),at(candidate.c,2)-at(c,11))<=RECIPE_MATCH_MM);
        if(!part) return [];
        claimed.add(part.occId);
        const rule=sizingRuleFor(o.sizing,part.occId,part.path);
        if(rule?.member||hidden.has(part.occId)) return [];
        return sizedPlacements(rule,multiply(seat.matrix,instance.m),x,y,baseline);
      },missing));
      return;
    }
    if(!station){
      if(row.sourcePath) fileOfPath.set(String(row.sourcePath).split('+').map(matrixSourceSegment).join('+'),url);
      if(!sources.some(known=>known.url===url)) sources.push(source);
      return;
    }
    if(fileOfSection.has(section)) return;
    const readings=sources.filter(known=>known.url===url).length;
    const id=readings?url+'#'+section:url;
    fileOfSection.set(section,id);
    if(!fileOfKind.has(stationKind(station))) fileOfKind.set(stationKind(station),id);
    if(o.seats){
      const seat=o.seats[String(row.id||'')];
      seatedSections.add(section);seatedKinds.add(stationKind(station));
      if(!seat){ missing.push({what:source.label,file:source.label,reason:'no seat measured for this file ('+STEP_SEATS_FILE+')'});return; }
      const rule=must(o.sizing.containers[section],'the station rule of '+section);
      sources.push({...source,...(readings?{id}:{}),section,seatAt:[...seat.matrix],seats:[multiply(translation(stationDelta(rule,x,y)),seat.matrix)]});
      return;
    }
    sources.push({...source,...(readings?{id}:{}),section});
  });
  sources.forEach(source=>{
    if(source.section&&sources.filter(known=>known.url===source.url).length>1) source.place=source.section;
    delete source.section;
  });
  const sourceById=new Map(sources.map(source=>[sourceId(source),source]));

  const parts:BuildPart[]=[];
  inBuild.forEach(part=>{
    if(claimed.has(part.occId)) return;
    const rule=sizingRuleFor(o.sizing,part.occId,part.path);
    if(rule?.member) return;
    let at:number[];
    try{ at=occurrenceMatrixMm(part); }catch(_){ return; }
    const segments=String(part.path||'').split('+').map(matrixSourceSegment);
    const container=must(segments[0],'the path head');
    const station=o.sizing.containers[container]?.station;
    if(station&&(seatedSections.has(container)||(!fileOfSection.has(container)&&seatedKinds.has(stationKind(station))))) return;
    const file=station?fileOfSection.get(container)||fileOfKind.get(stationKind(station)):fileOfPath.get(segments.slice(0,2).join('+'));
    const source=file?sourceById.get(file):undefined;
    const center=Array.isArray(part.c)&&part.c.length===3&&part.c.every((v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v))?[...part.c]:null;
    parts.push({key:partKey(part.comp),name:name(part.comp,part.occId),shown:!hidden.has(part.occId),at,
      placements:sizedPlacements(rule,at,x,y,baseline),group:source?[source.folder,source.label,...(source.place?[source.place]:[])]:manifestGroup(part),
      id:part.occId,...(file?{file}:{}),...(center?{center}:{})});
  });

  const specs=new Map<string,MemberSpec>((o.members||[]).map(spec=>[spec.comp,spec]));
  const family=String(printerConfigFor(config).family||'FI');
  const extrusions:ExtrusionPart[]=[],rails:RailPart[]=[];
  const drawn=new Set<string>();
  o.parts.filter(part=>!hidden.has(part.occId)).forEach(part=>{
    const rule=sizingRuleFor(o.sizing,part.occId,part.path);
    const member=rule?.member;
    if(!member) return;
    const spec=specs.get(part.comp);
    if(!spec){ missing.push({what:part.comp,reason:'a generated member with no generator spec'});return; }
    const key=[member.family,member.role,member.pos||'',member.variant||''].join('|');
    if(drawn.has(key)) return;
    drawn.add(key);
    const placement=memberPlacement(member,x,y,family,combinedFrameTier(config));
    const profile=placement.profile&&placement.profile!=='2020'?frameProfileFiles()[placement.profile]:spec.profile;
    const section=o.sections[profile];
    if(!section){ missing.push({what:spec.comp,reason:'the '+profile+' section is not loaded'});return; }
    const matrix=clean(rowMajor(placement.matrix));
    const clear=FRAME_FINISH_GANTRY_ROLES.includes(member.role)&&FRAME_FINISH_BY_CODE[String(config.finish)]==='natural';
    const series=extrusionSeries();
    const memberLabel=memberName(member.role,member.pos,clear?profile.replace(series.black,series.natural):profile,placement.lengthMm);
    if(spec.kind==='rail'){
      const holes=spec.holes;
      if(!holes){ missing.push({what:spec.comp,reason:'a rail with no hole law'});return; }
      rails.push({name:memberLabel,profile:section,lengthMm:placement.lengthMm,matrix,role:member.role,holes:{zMm:railHoles(placement.lengthMm,holes.pitchMm),
        throughDiaMm:holes.throughDiaMm,counterboreDiaMm:holes.counterboreDiaMm,counterboreDepthMm:holes.counterboreDepthMm,leadInChamferMm:holes.leadInChamferMm}});
      const toWorld=placement.matrix.clone().multiply(memberDatumMatrix(spec).invert());
      (spec.fasteners||[]).forEach(fastener=>{
        const hardware=RAIL_FASTENER_PARTS[fastener.part];
        if(!hardware) return;
        const meshPoints=o.fastenerMesh?.(fastener.library);
        if(!meshPoints||!meshPoints.length){ missing.push({what:hardware.comp,reason:'the '+fastener.library+' mesh Configure draws it with is not loaded'});return; }
        const seats=memberFastenerMatrices({...spec,lengthMm:placement.lengthMm},fastener.part);
        parts.push({key:partKey(hardware.comp),name:name(hardware.comp),shown:true,
          placements:seats.map(seat=>clean(rowMajor(toWorld.clone().multiply(seat)))),meshPoints,
          group:[o.groups.frame,memberLabel.split(' - ')[0]+' '+hardware.label+'s']});
      });
    }else extrusions.push({name:memberLabel,profile:section,lengthMm:placement.lengthMm,matrix,role:member.role,...(clear?{color:FINISH.clearBeam}:{})});
  });

  const belt=gantryBeltPathAt(o.sizing,config,x,y);
  const thickness=beltThickness();
  const belts:BeltPart[]=[false,true].map(upper=>{
    const mesh=printerBeltMesh(belt.path,upper,belt.selection.width,belt.selection.drive);
    mesh.updateMatrix();
    const matrix=clean(rowMajor(mesh.matrix));
    mesh.traverse(node=>{
      if(node instanceof THREE.Mesh){ const meshNode=node as THREE.Mesh; meshNode.geometry.dispose();(Array.isArray(meshNode.material)?meshNode.material:[meshNode.material]).forEach(m=>m.dispose()); }
      if(node instanceof THREE.InstancedMesh) node.dispose();
    });
    return {name:'GT2 '+belt.selection.width+' mm belt ('+(upper?'upper':'lower')+')',primitives:belt.path.primitives,
      pathLengthMm:belt.path.totalLength,widthMm:belt.selection.width,thicknessMm:thickness,offsetMm:[-thickness/2,thickness/2],matrix};
  });

  const hiddenParts:HiddenPart[]=[];
  if(o.zBelt&&cellsSelected(o.zBelt.buildCells,config)){
    const shownSeats=o.zBelt.seats.filter(seat=>!seat.target||!hidden.has(seat.target));
    if(shownSeats.length<o.zBelt.seats.length) hiddenParts.push({what:'Z belts',count:o.zBelt.seats.length-shownSeats.length});
    belts.push(...zBelts({...o.zBelt,seats:shownSeats},config,o.parts,hidden,x,y,missing));
  }
  const hiddenStations=new Map<string,number>();
  o.parts.forEach(part=>{
    if(!hidden.has(part.occId)) return;
    const rule=sizingRuleFor(o.sizing,part.occId,part.path);
    if(rule?.station==='rear_brace'||rule?.station==='z_idler_spacer') hiddenStations.set(rule.station,(hiddenStations.get(rule.station)||0)+1);
  });
  hiddenStations.forEach((count,station)=>hiddenParts.push({what:station==='rear_brace'?'Rear brace hardware':'Z idler spacers',count}));

  const input:AssemblyInput={name:(o.name||'Assembly')+' '+x+' x '+y,sources,parts,extrusions,rails,belts,groups:o.groups};
  return {input,config,missing,hidden:hiddenParts,size:{x,y}};
}

function zBelts(source:ZBeltSource,config:Record<string,unknown>,parts:readonly ManifestPart[],hidden:Set<string>,x:number,y:number,missing:MissingSource[]):BeltPart[]{
  const api=zBeltModel(source.overrides);
  const frame=api.frame(1);
  const pose=api.pose(frame.travel,1,0,frame.threaded,frame.closure);
  const spec=api.spec;
  const clampToBelt=new THREE.Matrix4().fromArray([...source.clampToBelt]);
  const components=new Set(source.clampComponents);
  const printer=printerGantrySelection(printerConfigFor(config));
  const pathRow=(path:string)=>String(path||'').split('+')[1]?.replace(/:\d+$/,'')||'';
  const out:BeltPart[]=[];
  source.seats.forEach(seat=>{
    const row=printer.choices.find(choice=>choice.station===seat.station&&!choice.corner)?.row;
    const prefix=seat.container+':';
    const candidates=parts.filter(part=>components.has(part.comp)&&String(part.path||'').startsWith(prefix))
      .sort((a,b)=>a.occId<b.occId?-1:a.occId>b.occId?1:0);
    const shown=(part:ManifestPart)=>!hidden.has(part.occId);
    const clamp=candidates.find(part=>pathRow(part.path)===row&&shown(part))||candidates.find(part=>pathRow(part.path)===row)
      ||candidates.find(shown)||candidates[0];
    if(!clamp){ missing.push({what:'Z belt ('+seat.station+')',reason:'no belt clamp in '+seat.container});return; }
    const matrix=new THREE.Matrix4().set(...(effectiveMatrixMm(clamp) as [number,number,number,number,number,number,number,number,number,number,number,number,number,number,number,number])).multiply(clampToBelt);
    if(matrix.elements[6]<0) matrix.multiply(new THREE.Matrix4().makeRotationX(Math.PI));
    const [dx,dy,dz]=gantrySeat(seat.station,x,y);
    matrix.premultiply(new THREE.Matrix4().makeTranslation(dx,dy,dz));
    out.push({name:'GT2 9 mm Z belt ('+(seat.label||seat.station.replace('_',' '))+')',primitives:pose.path.primitives,pathLengthMm:pose.path.totalLength,
      widthMm:Number(spec.width)||9,thicknessMm:Number(spec.thickness)||1.38,offsetMm:[0,Number(spec.thickness)||1.38],matrix:clean(rowMajor(matrix))});
  });
  return out;
}

interface BeltDescriptorJson { model?:string;extends?:string;label?:string;buildCells?:Record<string,Record<string,string>>;
  modelOverrides?:Record<string,number>;clampSeat?:{components?:string[];clampToBelt?:number[]};placement?:{seat?:{station?:string;container?:string}} }

interface SmartObjectRecordJson { id?:string;kind?:string;descriptor?:string }
interface SequenceWithSmartObjects { stageTimelines?:Record<string,{smartObjects?:SmartObjectRecordJson[]}>;objects?:{record?:SmartObjectRecordJson}[] }

export function zBeltSourceFrom(smartObjects:{descriptors?:Record<string,BeltDescriptorJson>}|null|undefined,
  sequence?:SequenceWithSmartObjects|null):ZBeltSource|null{
  const descriptors=smartObjects?.descriptors||{};
  const targets=new Map<string,string>();
  [...Object.values(sequence?.stageTimelines||{}).flatMap(timeline=>timeline?.smartObjects||[]),
    ...(sequence?.objects||[]).map(object=>object?.record)].forEach(record=>{
    if(record?.descriptor&&record.id) targets.set(record.descriptor,String(record.kind||'belt')+'|'+record.id);
  });
  const seated=Object.entries(descriptors).filter(([,d])=>d.model==='z-belt'&&d.placement?.seat?.station&&d.placement.seat.container);
  if(!seated.length) return null;
  const first=must(seated[0],'the first seated Z belt')[1];
  const base=descriptors[String(first.extends||'')]||first;
  const clamp=base.clampSeat;
  if(!clamp?.components?.length||!Array.isArray(clamp.clampToBelt)||clamp.clampToBelt.length!==16) return null;
  return {
    overrides:{...(base.modelOverrides||{})},
    clampComponents:clamp.components,clampToBelt:clamp.clampToBelt,
    ...(base.buildCells?{buildCells:base.buildCells}:{}),
    seats:seated.map(([id,d])=>{
      const seat=must(d.placement?.seat,'a Z belt seat'), target=targets.get(id);
      return {station:must(seat.station,'a Z belt seat station'),container:must(seat.container,'a Z belt seat container'),
        label:String(seat.station).replace('_',' '),...(target!==undefined?{target}:{})};
    })
  };
}

function libraryPoints(entries:readonly MeshLibraryEntry[]|undefined):Float64Array|null{
  if(!entries||!entries.length) return null;
  const all:number[]=[];
  entries.forEach(entry=>{ const position=entry.geom.getAttribute('position');if(position) for(let i=0;i<position.count;i++) all.push(position.getX(i),position.getY(i),position.getZ(i)); });
  return all.length?Float64Array.from(all):null;
}

export function libraryFastenerMeshes(library:MeshLibrary):(libraryKey:string)=>readonly number[]|null{
  const known=new Map<string,readonly number[]|null>();
  return libraryKey=>{
    const hit=known.get(libraryKey);
    if(hit!==undefined) return hit;
    const points=libraryPoints(library.get(libraryKey));
    const out=points?Array.from(points):null;
    known.set(libraryKey,out);
    return out;
  };
}

export const STEP_SEATS_FILE='step_seats.json';
export const SIZED_SUBASSEMBLY_GROUPS=Object.freeze({frame:'Extrusions',belts:'Belt path'});

export const sizedSubassembliesAdapter:StepAdapter={
  id:'sized-subassemblies',
  size(){ return chosenGantrySize()||{x:sizingBaselineMm(),y:sizingBaselineMm()}; },
  async manifest(context){
    const size=context.gantrySize||must(this.size(),'the gantry size');
    const held=context.sizing!==undefined?context.sizing:sizingDocument();
    const sizing:SizingDocument=held||await context.fetchJson(context.base+SIZING_FILE).then(doc=>{
      if(!validSizingDocument(doc)) throw new Error(SIZING_FILE+' has an invalid shape');
      return doc;
    });
    const heldMembers=generatedMembersFor(context.project);
    const members=heldMembers.length?heldMembers:parseMemberSpecs(await context.fetchJson(context.base+MEMBERS_FILE).catch(()=>[]));
    const drawnWith=memberDrawingSources();
    const drawn=drawnWith?.sections||{};
    const sections:Record<string,SectionProfile>={};
    const baseProfiles=memberProfileIds(members);
    const profiles=combinedFrameTier(context.config)==='2020'?baseProfiles:[...new Set([...baseProfiles,frameProfileFiles()['2040']])];
    await Promise.all(profiles.map(async id=>{
      sections[id]=drawn[id]||await context.fetchJson(profileFilePath(id)) as SectionProfile;
    }));
    const seatsDoc=await context.fetchJson(context.base+STEP_SEATS_FILE) as {seats?:Record<string,{matrix:readonly number[]}>;frames?:Record<string,{matrix:readonly number[]}>}|null;
    if(!seatsDoc||typeof seatsDoc.seats!=='object'||!seatsDoc.seats) throw new Error(STEP_SEATS_FILE+' has an invalid shape');
    const build=settledBuild(context.config,context.build);
    const recipes=await fetchRowRecipes(context,build);
    return sizedSubassembliesStepManifest({config:context.config,build,hidden:context.hidden,matrix:context.matrix,size,sizing,members,parts:context.parts,sequence:context.sequence,seats:seatsDoc.seats,
      recipes,frameSeats:seatsDoc.frames||null,
      sourceUrl:context.sourceUrl,nameOf:context.nameOf,sections,
      fastenerMesh:drawnWith?libraryFastenerMeshes(drawnWith.library):()=>null,
      zBelt:zBeltSourceFrom(context.smartObjects as Parameters<typeof zBeltSourceFrom>[0],context.sequence as Parameters<typeof zBeltSourceFrom>[1]),
      name:context.label,groups:SIZED_SUBASSEMBLY_GROUPS});
  }
};
