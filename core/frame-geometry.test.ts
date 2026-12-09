// Generated frame geometry, checked against arithmetic rather than against a
// picture.
//
// Nothing here eyeballs a mesh. Every claim this module makes is a number that
// can be recomputed a second way: the cap area has to equal the shoelace area of
// the loops it was triangulated from, the solid's volume has to equal that area
// times its length, the surface has to close (every edge in exactly two
// triangles) and it has to be wound outward (positive volume). A triangulation
// that drops a hole, bridges the wrong way, or takes a reflex arc the short way
// round fails at least one of those, so it cannot pass quietly.
//
// The synthetic profile fixtures under tests/fixtures/frame/ exercise closed
// loops, voids, arcs, rails, panels, gaskets, strips, determinism, and refusal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  DEFAULT_ARC_TOLERANCE_MM,
  DEFAULT_PROFILE_DIR,
  extrusionMesh,
  frameProfileDir,
  frameProfileFiles,
  gasketLoops,
  gasketMesh,
  gasketStripLoops,
  gasketStripMesh,
  isSectionProfile,
  loopArea,
  meshVolumeMm3,
  panelLoops,
  panelMesh,
  profileFilePath,
  railMesh,
  roundedRectLoop,
  sectionLoops,
  setFrameProfileDir,
  triangleCount,
} from './frame-geometry.js';
import type { MeshData, PanelSpec, RailSpec, SectionLoop, SectionProfile } from './frame-geometry.js';
import { DEFAULT_FRAME_RULES, FRAME_FAMILIES, FRAME_TIERS, buildFrameModel, railProfiles } from './frame-model.js';
import type { ExtrusionProfile, FrameGasketStrip, RailProfile } from './frame-model.js';
import { at, must } from './checked.js';

const eq=(actual:unknown,expected:unknown,label:string)=>assert.equal(JSON.stringify(actual),JSON.stringify(expected),label);
function near(actual:number,expected:number,tolerance:number,label:string){
  assert.ok(Math.abs(actual-expected)<=tolerance,`${label} ${JSON.stringify({actual,expected,tolerance,off:actual-expected})}`);
}

type Tier='2020'|'2040'|'4040';
const TIERS:readonly Tier[]=['2020','2040','4040'];
const byTier=<T,>(make:(tier:Tier)=>T):Record<Tier,T>=>({'2020':make('2020'),'2040':make('2040'),'4040':make('4040')});
interface ProfileFile extends SectionProfile {
  name:string;units:string;widthU_mm:number;widthV_mm:number;curveCount:number;source:unknown;
  lengthMm?:number;roundedCornerUV?:unknown;mountingFaceV_mm?:number;
}
const FIXTURE_DIR=new URL('../tests/fixtures/frame/',import.meta.url);
const profileFile=(name:string)=>JSON.parse(readFileSync(new URL(`${name}.profile.json`,FIXTURE_DIR),'utf8')) as ProfileFile;
const section=(tier:Tier)=>profileFile(tier);
const sections=byTier(tier=>section(tier));
let loopsOf:Record<Tier,SectionLoop[]>, areas:Record<Tier,number>;

test('loops: closed, oriented, classified',()=>{
  loopsOf=byTier(tier=>sectionLoops(sections[tier]));
  eq(TIERS.map(tier=>loopsOf[tier].length),[2,3,5],'loop counts per synthetic section');
  TIERS.forEach(tier=>{
    const loops=loopsOf[tier];
    eq(loops.filter(loop=>loop.kind==='outer').length,1,`${tier} has exactly one outer loop`);
    eq(at(loops,0).kind,'outer',`${tier} returns the outer loop first`);
    loops.forEach((loop,index)=>{
      assert.ok(loop.points.length>=3,`${tier} loop ${index} has at least three points`);
      const gaps=loop.points.map((point,i)=>{
        const next=at(loop.points,(i+1)%loop.points.length);
        return Math.hypot(next.u-point.u,next.v-point.v);
      });
      assert.ok(Math.min(...gaps)>1e-6,`${tier} loop ${index} closes without a doubled point`);
      near(loopArea(loop.points),loop.areaMm2,1e-9,`${tier} loop ${index} reports its own area`);
      assert.ok(loop.kind==='outer'?loop.areaMm2>0:loop.areaMm2<0,`${tier} loop ${index} is wound ${loop.kind==='outer'?'counter-clockwise':'clockwise'}`);
    });
  });

  // Reflex arc (>180 deg) tessellation check: taking the short complement would close the wrong loop.
  const reflexLoop=at(sectionLoops({name:'reflex',curves:[
    {t:'line',a:[0,-10],b:[10,-10]},{t:'line',a:[10,-10],b:[10,10]},{t:'line',a:[10,10],b:[-10,10]},
    {t:'line',a:[-10,10],b:[-10,-10]},{t:'line',a:[-10,-10],b:[0,-10]},
    {t:'arc',a:[2,1],m:[-2.2360679775,0],b:[2,-1]},{t:'line',a:[2,-1],b:[2,1]}
  ]}),1);
  assert.ok(reflexLoop.points.length>=12,'a reflex arc keeps its major sweep');
});

test('section areas: synthetic cross-sections scale with size',()=>{
  const sectionArea=(tier:Tier)=>loopsOf[tier].reduce((sum,loop)=>sum+loop.areaMm2,0);
  areas=byTier(tier=>sectionArea(tier));
  assert.ok(areas['2020']>100&&areas['2020']<400,`2020 section area (${areas['2020'].toFixed(2)} mm2)`);
  assert.ok(areas['2040']>areas['2020'],'2040 carries more material than 2020');
  assert.ok(areas['4040']>areas['2040'],'4040 carries more material than 2040');
});

// ── the meshes ──
type Range=[number,number];
function meshChecks(mesh:MeshData,label:string):[Range,Range,Range]{
  const {positions,normals,indices}=mesh;
  eq(positions.length,normals.length,`${label}: one normal per position`);
  eq(indices.length%3,0,`${label}: the index buffer is whole triangles`);
  // Groups tile the index buffer end to end, with nothing left over.
  eq(at(mesh.groups,0).start,0,`${label}: the first group starts at index 0`);
  eq(mesh.groups.reduce((sum,group)=>sum+group.count,0),indices.length,`${label}: the groups cover every index`);
  mesh.groups.forEach((group,i)=>{ if(i) eq(group.start,at(mesh.groups,i-1).start+at(mesh.groups,i-1).count,`${label}: group ${i} follows group ${i-1}`); });
  // Watertight, by POSITION rather than by index: walls and caps carry their own
  // vertices on purpose (a cut end faces +Z, the wall beside it faces sideways),
  // so a closed solid is one whose every edge is shared by exactly two triangles
  // wherever those triangles' vertices came from.
  const key=(index:number)=>`${at(positions,index*3)},${at(positions,index*3+1)},${at(positions,index*3+2)}`;
  const edges=new Map<string,number>();
  for(let i=0;i<indices.length;i+=3){
    const corners=[key(at(indices,i)),key(at(indices,i+1)),key(at(indices,i+2))];
    for(let j=0;j<3;j++){
      const a=at(corners,j), b=at(corners,(j+1)%3);
      const edge=a<b?`${a}|${b}`:`${b}|${a}`;
      edges.set(edge,(edges.get(edge)||0)+1);
    }
  }
  const loose=[...edges.values()].filter(count=>count!==2).length;
  eq(loose,0,`${label}: watertight - every edge is shared by exactly two triangles`);
  assert.ok(meshVolumeMm3(mesh)>0,`${label}: wound outward (positive volume)`);
  const bound=(axis:number):Range=>{
    let low=Infinity, high=-Infinity;
    for(let i=axis;i<positions.length;i+=3){ const value=at(positions,i); if(value<low) low=value; if(value>high) high=value; }
    return [low,high];
  };
  const bounds:[Range,Range,Range]=[bound(0),bound(1),bound(2)];
  return bounds;
}

// Every triangle of a cap, projected onto the section plane. Two caps, so half
// of it is the area the triangulation actually covered.
function capAreaMm2(mesh:MeshData,capMaterial:string){
  const group=must(mesh.groups.find(entry=>entry.material===capMaterial),`the ${capMaterial} group`);
  const {positions,indices}=mesh;
  const p=(index:number)=>at(positions,index);
  let sum=0;
  for(let i=group.start;i<group.start+group.count;i+=3){
    const a=at(indices,i)*3, b=at(indices,i+1)*3, c=at(indices,i+2)*3;
    sum+=Math.abs((p(b)-p(a))*(p(c+1)-p(a+1))-(p(b+1)-p(a+1))*(p(c)-p(a)))/2;
  }
  return sum/2;
}

test('the meshes: extrusions',()=>{
  const EXTRUSION_LENGTHS:Record<Tier,number>={'2020':500,'2040':370,'4040':540};
  // Every tier's count is written by the loop below before anything reads it.
  const extrusionTriangles:Record<Tier,number>={'2020':0,'2040':0,'4040':0};
  TIERS.forEach(tier=>{
    const length=EXTRUSION_LENGTHS[tier];
    const mesh=extrusionMesh(sections[tier],length);
    const label=`EXT-${tier}-${length}`;
    eq(mesh.groups.map(group=>group.material),['body','cutEnd'],`${label}: the swept walls and the two cut ends are separately materialable`);
    const bounds=meshChecks(mesh,label);
    // The cap has to cover exactly the loops it was built from - outer minus voids.
    near(capAreaMm2(mesh,'cutEnd'),areas[tier],Math.abs(areas[tier])*2e-6,`${label}: cap area equals outer minus voids`);
    // ... and the solid has to be that area, `length` long.
    near(meshVolumeMm3(mesh),areas[tier]*length,Math.abs(areas[tier]*length)*1e-3,`${label}: volume equals cap area x length within 0.1%`);
    near(bounds[0][1]-bounds[0][0],sections[tier].widthU_mm,1e-4,`${label}: spans its section width in x`);
    near(bounds[1][1]-bounds[1][0],sections[tier].widthV_mm,1e-4,`${label}: spans its section height in y`);
    eq([bounds[2][0],bounds[2][1]],[0,length],`${label}: sits on the z = 0 datum and runs +Z to its length`);
    extrusionTriangles[tier]=triangleCount(mesh);
  });
  assert.ok(extrusionTriangles['2020']<3000,`a 2020 extrusion stays cheap (${extrusionTriangles['2020']} triangles at ${DEFAULT_ARC_TOLERANCE_MM} mm)`);
  console.log(`frame-geometry extrusion triangles at ${DEFAULT_ARC_TOLERANCE_MM} mm chord tolerance: `+
    TIERS.map(tier=>`${tier} = ${extrusionTriangles[tier]}`).join(', '));

  // The tolerance is an input, not a constant baked into the numbers above.
  const coarse=extrusionMesh(sections['2020'],500,0.5);
  const fine=extrusionMesh(sections['2020'],500,0.005);
  assert.ok(triangleCount(coarse)<extrusionTriangles['2020'],'a coarser chord tolerance buys fewer triangles');
  assert.ok(triangleCount(fine)>extrusionTriangles['2020'],'a finer chord tolerance buys more');
  assert.ok(Math.abs(meshVolumeMm3(fine)/500-areas['2020'])<Math.abs(meshVolumeMm3(coarse)/500-areas['2020']),'and a finer tolerance lands closer to the true section area');
});

// ── the rounded 4040 and the 1515 sections ──
// One traced section per `ExtrusionProfile` id the rule can emit, and the rule
// sheet has to name the same files. A profile id with no section behind it is a
// member the Builder cannot draw, which is worth catching here rather than there.
test('the rounded 4040 and the 1515 sections',()=>{
  const PROFILE_FILES:Readonly<Record<ExtrusionProfile,string>>=frameProfileFiles();
  const profileIds=new Set([DEFAULT_FRAME_RULES.rear_profile,DEFAULT_FRAME_RULES.bedSupport.profile]);
  FRAME_TIERS.forEach(tier=>{
    const rule=DEFAULT_FRAME_RULES.tiers[tier];
    [rule.verticalProfile,rule.bandProfile,rule.gantryProfile].forEach(id=>profileIds.add(id));
  });
  Object.values(DEFAULT_FRAME_RULES.door.flush).forEach(flush=>profileIds.add(flush.profile));
  eq([...profileIds].sort(),Object.keys(PROFILE_FILES).sort(),'every profile id the frame rule can emit has a section');

  const NEW_SECTIONS: {id:ExtrusionProfile; name:string; widthU:number; widthV:number; loops:number; length:number;
    area?:number; loopDetail?:ReturnType<typeof sectionLoops>; triangles?:number}[]=[
    {id:'4040-rounded',name:'SYN-4040 rounded',widthU:40,widthV:40,loops:5,length:540},
    {id:'1515',name:'SYN-1515',widthU:15,widthV:15,loops:2,length:455}
  ];
  NEW_SECTIONS.forEach(entry=>{
    const profile=profileFile(PROFILE_FILES[entry.id]);
    const label=`${entry.name}-${entry.length}`;
    eq(profile.units,'mm',`${entry.name} is stored in millimetres`);
    eq(profile.name,entry.name,`${entry.name} carries no length in its name`);
    eq(profile.profile,entry.id,`${entry.name} names the profile id the model knows it by`);
    eq(profile.lengthMm,undefined,`${entry.name} dropped the captured length`);
    eq(profile.curves.length,profile.curveCount,`${entry.name} curve count matches its curves`);
    const span=(axis:0|1)=>{
      const values=profile.curves.flatMap(curve=>curve.t==='circle'?[curve.c[axis]-curve.r,curve.c[axis]+curve.r]:[curve.a[axis],curve.b[axis]]);
      return Math.max(...values)-Math.min(...values);
    };
    near(span(0),profile.widthU_mm,1e-6,`${entry.name} spans its stated width`);
    near(span(1),profile.widthV_mm,1e-6,`${entry.name} spans its stated height`);
    eq([profile.widthU_mm,profile.widthV_mm],[entry.widthU,entry.widthV],`${entry.name} is a ${entry.widthU} x ${entry.widthV} section`);

    const loops=sectionLoops(profile);
    eq(loops.length,entry.loops,`${entry.name} closes into ${entry.loops} loops`);
    eq(loops.filter(loop=>loop.kind==='outer').length,1,`${entry.name} has exactly one outer loop`);
    eq(at(loops,0).kind,'outer',`${entry.name} returns the outer loop first`);
    loops.forEach((loop,index)=>{
      assert.ok(loop.points.length>=3,`${entry.name} loop ${index} has at least three points`);
      const gaps=loop.points.map((point,i)=>{
        const next=at(loop.points,(i+1)%loop.points.length);
        return Math.hypot(next.u-point.u,next.v-point.v);
      });
      assert.ok(Math.min(...gaps)>1e-6,`${entry.name} loop ${index} closes without a doubled point`);
      near(loopArea(loop.points),loop.areaMm2,1e-9,`${entry.name} loop ${index} reports its own area`);
      assert.ok(loop.kind==='outer'?loop.areaMm2>0:loop.areaMm2<0,`${entry.name} loop ${index} is wound ${loop.kind==='outer'?'counter-clockwise':'clockwise'}`);
    });
    const area=loops.reduce((sum,loop)=>sum+loop.areaMm2,0);

    const mesh=extrusionMesh(profile,entry.length);
    eq(mesh.groups.map(group=>group.material),['body','cutEnd'],`${label}: the swept walls and the two cut ends are separately materialable`);
    const bounds=meshChecks(mesh,label);
    near(capAreaMm2(mesh,'cutEnd'),area,Math.abs(area)*2e-6,`${label}: cap area equals outer minus voids`);
    near(meshVolumeMm3(mesh),area*entry.length,Math.abs(area*entry.length)*1e-3,`${label}: volume equals cap area x length within 0.1%`);
    near(bounds[0][1]-bounds[0][0],profile.widthU_mm,1e-4,`${label}: spans its section width in x`);
    near(bounds[1][1]-bounds[1][0],profile.widthV_mm,1e-4,`${label}: spans its section height in y`);
    eq([bounds[2][0],bounds[2][1]],[0,entry.length],`${label}: sits on the z = 0 datum and runs +Z to its length`);
    entry.area=area; entry.loopDetail=loops; entry.triangles=triangleCount(mesh);
  });

  const rounded=profileFile(PROFILE_FILES['4040-rounded']);
  eq(rounded.roundedCornerUV,[-20,-20],'the rounded corner is recorded, so a later placement can turn it outward');
  const onArc=(profile:ProfileFile)=>at(sectionLoops(profile),0).points.filter(point=>
    Math.abs(Math.hypot(point.u,point.v)-20)<1e-3&&point.u<0&&point.v<0).length;
  assert.ok(onArc(rounded)>=10,`the R20 arc survives tessellation (${onArc(rounded)} points 20 mm from the centre in the rounded corner)`);
  eq(onArc(sections['4040']),0,'and the plain 4040 has no such arc');
});

test('the two rail sections, and the rails swept from them',()=>{
  const rails=railProfiles();
  rails.forEach(id=>{
    const profile=profileFile(id);
    const rule=must(DEFAULT_FRAME_RULES.rail.sections[id],`${id} rule`);
    eq(profile.units,'mm',`${id} is stored in millimetres`);
    eq(profile.name,id,`${id} carries no length in its name`);
    eq(profile.profile,id,`${id} names the profile id the model knows it by`);
    eq(profile.lengthMm,undefined,`${id} dropped the captured length`);
    eq(profile.curves.length,profile.curveCount,`${id} curve count matches its curves`);
    eq([profile.widthU_mm,profile.widthV_mm],[rule.widthMm,rule.heightMm],`${id} is the ${rule.widthMm} x ${rule.heightMm} section the rule expects`);
    eq(profile.mountingFaceV_mm,-rule.heightMm/2,`${id} records which face beds onto the extrusion`);

    const loops=sectionLoops(profile);
    eq(loops.length,1,`${id} closes into ONE loop - a rail section has no cavity`);
    const outer=at(loops,0);
    eq(outer.kind,'outer',`${id} returns it as the outer loop`);
    const gaps=outer.points.map((point,i)=>{
      const next=at(outer.points,(i+1)%outer.points.length);
      return Math.hypot(next.u-point.u,next.v-point.v);
    });
    assert.ok(Math.min(...gaps)>1e-6,`${id} closes without a doubled point`);
    near(loopArea(outer.points),outer.areaMm2,1e-9,`${id} reports its own area`);
    assert.ok(outer.areaMm2>0,`${id} is wound counter-clockwise`);
    const area=outer.areaMm2;

    const count=Math.floor(300/rule.hole_p), edge=(300-(count-1)*rule.hole_p)/2;
    const zs=Array.from({length:count},(_,i)=>edge+i*rule.hole_p);
    const spec=(length:number,list:number[]):RailSpec=>({section:profile,lengthMm:length,holes:{
      zMm:list,throughDiaMm:rule.hole_dia,counterboreDiaMm:rule.counterbore_dia,
      counterboreDepthMm:rule.counterbore_depth,leadInChamferMm:rule.lead_in_chamfer
    }});
    const mesh=railMesh(spec(300,zs));
    const label=`${id} rail - 300mm`;
    eq(mesh.groups.map(group=>group.material),['body','cutEnd'],`${label}: the swept body and the two cut ends are separately materialable`);
    const bounds=meshChecks(mesh,label);
    near(bounds[0][1]-bounds[0][0],rule.widthMm,1e-4,`${label}: spans its section width in x`);
    near(bounds[1][1]-bounds[1][0],rule.heightMm,1e-4,`${label}: spans its section height in y`);
    eq([bounds[2][0],bounds[2][1]],[0,300],`${label}: sits on the z = 0 datum and runs +Z to its length`);
    near(capAreaMm2(mesh,'cutEnd'),area,Math.abs(area)*2e-6,`${label}: cap area equals the section - a cut end has no hole in it`);
    const solid=area*300;
    assert.ok(meshVolumeMm3(mesh)<solid,`${label}: the holes take material out (${(solid-meshVolumeMm3(mesh)).toFixed(1)} mm3 over ${count} holes)`);

    [120,199,200,201,300,455,650].forEach(length=>{
      const n=Math.floor(length/rule.hole_p), e=(length-(n-1)*rule.hole_p)/2;
      const list=Array.from({length:n},(_,i)=>e+i*rule.hole_p);
      const bar=railMesh(spec(length,list));
      meshChecks(bar,`${id} rail - ${length}mm`);
      near(meshVolumeMm3(bar),area*length-n*(solid-meshVolumeMm3(mesh))/count,Math.abs(area*length)*0.02,
        `${id} at ${length} mm: one hole's worth of material gone per hole`);
    });
    const bare=railMesh(spec(rule.hole_p-1,[]));
    meshChecks(bare,`${id} shorter than one pitch`);
    near(meshVolumeMm3(bare),area*(rule.hole_p-1),Math.abs(area)*1e-3,`${id} shorter than one pitch is a plain bar`);
  });

  const profiles:Record<RailProfile,ProfileFile>=Object.fromEntries(rails.map(id=>[id,profileFile(id)]));
  let worstRailTriangles=0;
  FRAME_FAMILIES.forEach(family=>FRAME_TIERS.forEach(tier=>{
    buildFrameModel({build_x:400,build_y:300,build_z:350,top_hat_extra:0,tier,family}).rails.forEach(item=>{
      const mesh=railMesh({section:must(profiles[item.profile],item.profile),lengthMm:item.lengthMm,holes:{
        zMm:item.holes,throughDiaMm:item.throughDiaMm,counterboreDiaMm:item.counterboreDiaMm,
        counterboreDepthMm:item.counterboreDepthMm,leadInChamferMm:item.leadInChamferMm
      }});
      meshChecks(mesh,`${family} ${tier} ${item.role}`);
      worstRailTriangles=Math.max(worstRailTriangles,triangleCount(mesh));
    });
  }));
  assert.ok(worstRailTriangles<8000,`the busiest rail stays cheap (${worstRailTriangles} triangles at ${DEFAULT_ARC_TOLERANCE_MM} mm)`);
});
const RAIL_9:RailSpec={section:profileFile('rail-9'),lengthMm:300,
  holes:{zMm:[10,30],throughDiaMm:3.5,counterboreDiaMm:6,counterboreDepthMm:3.5,leadInChamferMm:0.2}};

// ── panels ──
test('panels',()=>{
  const PANEL_BUILDS: {label:string; input:import('./frame-model.js').FrameInput}[]=[
    {label:'build 250',input:{build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020'}},
    {label:'300 x 400 x 300, +40 top hat',input:{build_x:300,build_y:400,build_z:300,top_hat_extra:40,tier:'2020'}},
    {label:'the odd 337',input:{build_x:337,build_y:337,build_z:337,top_hat_extra:0,tier:'4040'}},
    // Full cover: bigger plates whose holes sit on two
    // lines per covered edge instead of one, so the triangulator meets a hole
    // 30 mm in from an edge for the first time.
    {label:'2040-4040 full cover',input:{build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2040-4040',coverage:'full'}},
    {label:'4040 rounded full cover, tight',input:{build_x:337,build_y:300,build_z:400,top_hat_extra:100,tier:'4040 rounded',coverage:'full',spacing:'tight'}}
  ];
  let worstPanelTriangles=0;
  const panelReport:string[]=[];
  PANEL_BUILDS.forEach(({label,input})=>{
    buildFrameModel(input).panels.forEach(panel=>{
      const name=`${label} ${panel.role} ${panel.widthMm} x ${panel.heightMm}`;
      const loops=panelLoops(panel);
      eq(loops.length,panel.holes.length+1,`${name}: one loop per hole plus the outline`);
      eq(loops.filter(loop=>loop.kind==='hole').length,panel.holes.length,`${name}: ${panel.holes.length} holes`);
      const mesh=panelMesh(panel);
      eq(mesh.groups.map(group=>group.material),['edge','face'],`${name}: rim and hole walls are separate from the two faces`);
      const bounds=meshChecks(mesh,name);
      const tessellated=loops.reduce((sum,loop)=>sum+loop.areaMm2,0);
      near(capAreaMm2(mesh,'face'),tessellated,Math.abs(tessellated)*2e-6,`${name}: face area equals the plate minus its holes`);
      near(meshVolumeMm3(mesh),tessellated*panel.thicknessMm,Math.abs(tessellated*panel.thicknessMm)*1e-3,`${name}: volume equals face area x thickness within 0.1%`);
      // Against the ANALYTIC plate rather than against itself. A chord never sags
      // more than the tolerance, so the tessellated area cannot differ from the
      // true one by more than tolerance x the total arc length it replaced - four
      // corner quadrants and one circle per hole.
      const holeRadius=panel.holeDiaMm/2;
      const analytic=panel.widthMm*panel.heightMm-(4-Math.PI)*panel.cornerRadiusMm**2-panel.holes.length*Math.PI*holeRadius**2;
      const arcLength=2*Math.PI*panel.cornerRadiusMm+panel.holes.length*2*Math.PI*holeRadius;
      near(tessellated,analytic,DEFAULT_ARC_TOLERANCE_MM*arcLength,`${name}: within a chord tolerance of the analytic rounded plate`);
      near(bounds[0][1]-bounds[0][0],panel.widthMm,1e-3,`${name}: spans its width`);
      near(bounds[1][1]-bounds[1][0],panel.heightMm,1e-3,`${name}: spans its height`);
      eq([bounds[2][0],bounds[2][1]],[0,panel.thicknessMm],`${name}: sits on the z = 0 datum and runs +Z to its thickness`);
      // Holes are holes: the plate centre of a perimeter-only panel is solid, and
      // no hole may wander off the plate.
      panel.holes.forEach(hole=>{
        assert.ok(Math.abs(hole.u)+holeRadius<=panel.widthMm/2&&Math.abs(hole.v)+holeRadius<=panel.heightMm/2,`${name}: the hole at (${hole.u}, ${hole.v}) is fully on the plate`);
      });
      worstPanelTriangles=Math.max(worstPanelTriangles,triangleCount(mesh));
      panelReport.push(`${label} ${panel.role}: ${panel.holes.length} holes, ${triangleCount(mesh)} triangles`);
    });
  });
  assert.ok(worstPanelTriangles<6000,`the busiest panel stays cheap (${worstPanelTriangles} triangles at ${DEFAULT_ARC_TOLERANCE_MM} mm)`);
  console.log('frame-geometry panel triangles:\n  '+panelReport.join('\n  '));

  // A square plate with no holes is the one case that can be checked in the head.
  const plain=panelMesh({widthMm:100,heightMm:60,thicknessMm:3,cornerRadiusMm:0,holeDiaMm:5.5,holes:[]});
  near(meshVolumeMm3(plain),100*60*3,1e-3,'a 100 x 60 x 3 plate with square corners and no holes is exactly 18000 mm3');
  eq(triangleCount(plain),12,'and it is a box: twelve triangles');
  near(loopArea(roundedRectLoop(100,60,0,DEFAULT_ARC_TOLERANCE_MM)),6000,1e-9,'the square outline is counter-clockwise and 6000 mm2');
  assert.ok(loopArea(roundedRectLoop(100,60,10,DEFAULT_ARC_TOLERANCE_MM))<6000-(4-Math.PI)*100+1,'a 10 mm fillet takes the corners off');
});

// ── gaskets: the ring under a panel ──
// A full gasket that follows the outline of the panel,
// 20 mm wide, 2 mm thick, the panel's holes where they fall in the ring. Held to
// the same facts as a panel: closed, wound outward, and the ANALYTIC ring area -
// the rounded outline, less the square opening, less the holes - to a chord.
const GASKET_BUILDS: {label:string; input:import('./frame-model.js').FrameInput}[]=[
  {label:'FI build 250',input:{build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',gasket:2}},
  {label:'FI 300 x 400 x 300 +40, tight',input:{build_x:300,build_y:400,build_z:300,top_hat_extra:40,tier:'2020',gasket:2,spacing:'tight'}},
  {label:'FL 4040 600',input:{build_x:600,build_y:600,build_z:600,top_hat_extra:0,tier:'4040',family:'FL',gasket:2,panelThickness:5}},
  {label:'FI 150 tight',input:{build_x:150,build_y:150,build_z:150,top_hat_extra:0,tier:'2020',gasket:2,spacing:'tight'}},
  // MIXED-WIDTH RINGS (the gasket ring widens to 40 mm
  // on a full-cover edge). On the 2040-4040 tier the wall rings are 40 down
  // their legs and 20 across their ends while the top ring is 40 all round, so
  // the seam lines the cap is split on no longer sit where the side bands end.
  {label:'FI 2040-4040 full cover',input:{build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2040-4040',coverage:'full',gasket:2}},
  {label:'FI 4040 full cover, tight',input:{build_x:300,build_y:400,build_z:300,top_hat_extra:40,tier:'4040',coverage:'full',gasket:2,spacing:'tight'}},
  {label:'FL 4040 rounded 600 full cover',input:{build_x:600,build_y:600,build_z:600,top_hat_extra:0,tier:'4040 rounded',family:'FL',coverage:'full',gasket:2,panelThickness:5}}
];
test('gaskets: the ring under a panel',()=>{
  let worstGasketTriangles=0;
  GASKET_BUILDS.forEach(({label,input})=>{
    buildFrameModel(input).gaskets.forEach(gasket=>{
      const name=`${label} ${gasket.role} gasket ${gasket.widthMm} x ${gasket.heightMm}`;
      const loops=gasketLoops(gasket);
      eq(loops.map(loop=>loop.kind),['outer','hole',...gasket.holes.map(()=>'hole')],`${name}: the outline, the opening, and one void per hole it carries`);
      const mesh=gasketMesh(gasket);
      eq(mesh.groups.map(group=>group.material),['edge','face'],`${name}: rim, opening and hole walls apart from the two faces`);
      const bounds=meshChecks(mesh,name);
      const tessellated=loops.reduce((sum,loop)=>sum+loop.areaMm2,0);
      near(capAreaMm2(mesh,'face'),tessellated,Math.abs(tessellated)*2e-6,`${name}: face area equals the ring minus its holes`);
      near(meshVolumeMm3(mesh),tessellated*gasket.thicknessMm,Math.abs(tessellated*gasket.thicknessMm)*1e-3,`${name}: volume equals face area x 2 mm within 0.1%`);
      // The two bands are read separately: a full-cover ring can be 40 down its
      // legs and 20 across its ends, so one number no longer describes the opening.
      const ringU=gasket.ringWidthMm, ringV=gasket.ringWidthVMm, holeRadius=gasket.holeDiaMm/2;
      const analytic=gasket.widthMm*gasket.heightMm-(4-Math.PI)*gasket.cornerRadiusMm**2
        -(gasket.widthMm-2*ringU)*(gasket.heightMm-2*ringV)-gasket.holes.length*Math.PI*holeRadius**2;
      const arcLength=2*Math.PI*gasket.cornerRadiusMm+gasket.holes.length*2*Math.PI*holeRadius;
      near(tessellated,analytic,DEFAULT_ARC_TOLERANCE_MM*arcLength,`${name}: within a chord tolerance of the analytic ring`);
      near(bounds[0][1]-bounds[0][0],gasket.widthMm,1e-3,`${name}: spans the panel's width`);
      near(bounds[1][1]-bounds[1][0],gasket.heightMm,1e-3,`${name}: spans the panel's height`);
      eq([bounds[2][0],bounds[2][1]],[0,2],`${name}: sits on the z = 0 datum and is 2 mm thick`);
      // The opening is open: the ring's centre is not material.
      assert.ok(!mesh.positions.some((value,index)=>index%3===0&&Math.abs(value)<gasket.widthMm/2-ringU-1e-6&&Math.abs(at(mesh.positions,index+1))<gasket.heightMm/2-ringV-1e-6),`${name}: no vertex inside the opening`);
      worstGasketTriangles=Math.max(worstGasketTriangles,triangleCount(mesh));
    });
  });
  assert.ok(worstGasketTriangles<6000,`the busiest gasket stays cheap (${worstGasketTriangles} triangles)`);
  console.log(`frame-geometry gasket triangles: worst ${worstGasketTriangles}`);
  {
    // A MIXED ring in the head: 200 x 120 less an opening 200 - 2*40 by 120 - 2*20,
    // which is the shape a 2040-4040 full-cover wall gasket is.
    const mixed=gasketMesh({widthMm:200,heightMm:120,thicknessMm:2,cornerRadiusMm:0,holeDiaMm:5.5,ringWidthMm:40,ringWidthVMm:20,holes:[]});
    near(meshVolumeMm3(mixed),(200*120-120*80)*2,1e-3,'a 200 x 120 ring 40 down its legs and 20 across its ends is 28800 mm3');
    eq(at(gasketLoops({widthMm:200,heightMm:120,thicknessMm:2,cornerRadiusMm:0,holeDiaMm:5.5,ringWidthMm:40,ringWidthVMm:20,holes:[]}),1).points.map(point=>[point.u,point.v]).sort(),
      [[-60,-40],[-60,40],[60,-40],[60,40]].sort(),'its opening is inset by each edge\'s own band');
    // A hole that would have been in the opening of a 20 mm ring is on the band
    // of a 40 mm one, which is exactly what the zigzag's inner line does.
    const inner=gasketMesh({widthMm:200,heightMm:120,thicknessMm:2,cornerRadiusMm:3,holeDiaMm:5.5,ringWidthMm:40,ringWidthVMm:20,holes:[{u:70,v:0}]});
    near(meshVolumeMm3(inner),(200*120-(4-Math.PI)*9-120*80-Math.PI*2.75**2)*2,DEFAULT_ARC_TOLERANCE_MM*(2*Math.PI*3+2*Math.PI*2.75)*2,
      'and a hole 30 mm in from the leg is cut out of it - the band reaches that far now');
    let strayed=''; try{ gasketMesh({widthMm:200,heightMm:120,thicknessMm:2,cornerRadiusMm:3,holeDiaMm:5.5,ringWidthMm:40,ringWidthVMm:20,holes:[{u:50,v:0}]}); }catch(error){ strayed=String((error as Error).message); }
    assert.ok(strayed.includes('not in the gasket ring'),'while one 10 mm further in is still refused: the mixed ring knows where its own material is');
    // A ring with no holes is the case that checks in the head: 100 x 60 less 60 x 20, 2 thick.
    const bare=gasketMesh({widthMm:100,heightMm:60,thicknessMm:2,cornerRadiusMm:0,holeDiaMm:5.5,ringWidthMm:20,holes:[]});
    near(meshVolumeMm3(bare),(100*60-60*20)*2,1e-3,'a square 100 x 60 ring, 20 wide and 2 thick, is exactly 9600 mm3');
    meshChecks(bare,'the square ring');
    let threw=''; try{ gasketMesh({widthMm:100,heightMm:60,thicknessMm:2,cornerRadiusMm:3,holeDiaMm:5.5,ringWidthMm:20,holes:[{u:0,v:0}]}); }catch(error){ threw=String((error as Error).message); }
    assert.ok(threw.includes('not in the gasket ring'),'a hole in the opening is refused, not cut out of nothing');
  }
});

// ── gasket strips: under the FI side panels' gantry row ──
// A straight rectangle with the
// gantry row's kept holes, held to the same facts as the ring.
const stripSpec=(strip:FrameGasketStrip):PanelSpec=>({widthMm:strip.lengthMm,heightMm:strip.widthMm,thicknessMm:strip.thicknessMm,cornerRadiusMm:0,holeDiaMm:strip.holeDiaMm,holes:strip.holes});
test('gasket strips: under the FI side panels gantry row',()=>{
  let stripCount=0;
  GASKET_BUILDS.forEach(({label,input})=>{
    const model=buildFrameModel(input);
    eq(model.gasketStrips.length,model.params.family==='FI'?2:0,`${label}: ${model.params.family==='FI'?'a strip under each side panel\'s gantry row':'no gantry row, no strip'}`);
    model.gasketStrips.forEach(strip=>{
      const name=`${label} ${strip.role} gasket strip ${strip.lengthMm} x ${strip.widthMm}`;
      const spec=stripSpec(strip);
      const loops=gasketStripLoops(spec);
      eq(loops.map(loop=>loop.kind),['outer',...strip.holes.map(()=>'hole')],`${name}: the outline and one void per hole`);
      const mesh=gasketStripMesh(spec);
      eq(mesh.groups.map(group=>group.material),['edge','face'],`${name}: rim and hole walls apart from the two faces`);
      const bounds=meshChecks(mesh,name);
      const tessellated=loops.reduce((sum,loop)=>sum+loop.areaMm2,0);
      near(capAreaMm2(mesh,'face'),tessellated,Math.abs(tessellated)*2e-6,`${name}: face area equals the strip minus its holes`);
      near(meshVolumeMm3(mesh),tessellated*strip.thicknessMm,Math.abs(tessellated*strip.thicknessMm)*1e-3,`${name}: volume equals face area x 2 mm within 0.1%`);
      const holeRadius=strip.holeDiaMm/2;
      near(tessellated,strip.lengthMm*strip.widthMm-strip.holes.length*Math.PI*holeRadius**2,DEFAULT_ARC_TOLERANCE_MM*strip.holes.length*2*Math.PI*holeRadius,`${name}: within a chord tolerance of the analytic strip`);
      eq([bounds[0][1]-bounds[0][0],bounds[1][1]-bounds[1][0],bounds[2][0],bounds[2][1]],[strip.lengthMm,strip.widthMm,0,2],`${name}: its full length and width, on the z = 0 datum, 2 mm thick`);
      stripCount++;
    });
  });
  assert.ok(stripCount===2*GASKET_BUILDS.filter(({input})=>(input.family||'FI')==='FI').length,
    `two strips on every FI build in the list, and none on an FL one (${stripCount})`);
  {
    const bare=gasketStripMesh({widthMm:370,heightMm:20,thicknessMm:2,cornerRadiusMm:3,holeDiaMm:5.5,holes:[]});
    near(meshVolumeMm3(bare),370*20*2,1e-3,'a bare 370 x 20 x 2 strip is exactly 14800 mm3 - square-cut whatever radius is asked for');
    meshChecks(bare,'the bare strip');
    let threw=''; try{ gasketStripMesh({widthMm:370,heightMm:20,thicknessMm:2,cornerRadiusMm:0,holeDiaMm:5.5,holes:[{u:184,v:0}]}); }catch(error){ threw=String((error as Error).message); }
    assert.ok(threw.includes('not on the gasket strip'),'a hole that runs off the strip is refused');
  }
});

// ── determinism ──
const bytes=(array:Float32Array|Uint32Array)=>Buffer.from(array.buffer,array.byteOffset,array.byteLength).toString('base64');
const twice=(make:()=>MeshData)=>{ const a=make(), b=make(); return (['positions','normals','indices'] satisfies (keyof MeshData)[]).every(field=>bytes(a[field])===bytes(b[field]))&&JSON.stringify(a.groups)===JSON.stringify(b.groups); };
test('determinism',()=>{
  assert.ok(twice(()=>extrusionMesh(sections['4040'],540)),'the same extrusion input gives byte-identical arrays');
  const panel250=at(buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020'}).panels,0);
  assert.ok(twice(()=>panelMesh(panel250)),'the same panel input gives byte-identical arrays');
  const gasket250=at(buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',gasket:2}).gaskets,0);
  assert.ok(twice(()=>gasketMesh(gasket250)),'the same gasket input gives byte-identical arrays');
  const strip250=at(buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',gasket:2}).gasketStrips,0);
  assert.ok(twice(()=>gasketStripMesh(stripSpec(strip250))),'the same gasket strip input gives byte-identical arrays');
  assert.ok(twice(()=>railMesh(RAIL_9)),'the same rail input gives byte-identical arrays');
});

// ── a broken section is a throw, never a quietly wrong part ──
function throws(make:()=>unknown,fragment:string,label:string){
  try{ make(); }
  catch(error){ assert.ok(String((error as Error).message).includes(fragment),`${label} (${String((error as Error).message).slice(0,120)})`); return; }
  assert.fail(`${label} ${JSON.stringify({expected:`a throw mentioning "${fragment}"`,actual:'no throw'})}`);
}
const without=(tier:Tier,index:number):ProfileFile=>({...sections[tier],curves:sections[tier].curves.filter((_,i)=>i!==index)});
test('a broken section is a throw, never a quietly wrong part',()=>{
  throws(()=>sectionLoops(without('2020',0)),'does not close','a dropped curve is reported, not skipped');
  throws(()=>sectionLoops({...sections['2020'],curves:[...sections['2020'].curves,at(sections['2020'].curves,0)]}),'does not close','a duplicated curve is reported');
  throws(()=>sectionLoops({name:'empty',curves:[]}),'carries no curves','an empty section is rejected');
  throws(()=>extrusionMesh(sections['2020'],0),'length','a zero-length extrusion is rejected');
  throws(()=>sectionLoops(sections['2020'],0),'arcToleranceMm','a zero chord tolerance is rejected');
  throws(()=>sectionLoops({name:'collinear',curves:[{t:'arc',a:[0,0],m:[1,0],b:[2,0]},{t:'line',a:[2,0],b:[0,0]}]}),'collinear','an arc whose three points are in a line is rejected');
  // ... and a rail whose hole law cannot be cut is a throw too, not a rail with a
  // bore that quietly misses.
  throws(()=>railMesh({...RAIL_9,holes:{...RAIL_9.holes,counterboreDepthMm:7}}),'through-bore','a counterbore that reaches the mounting face is rejected');
  throws(()=>railMesh({...RAIL_9,holes:{...RAIL_9.holes,counterboreDiaMm:3}}),'wider','a counterbore no wider than its bore is rejected');
  throws(()=>railMesh({...RAIL_9,holes:{...RAIL_9.holes,counterboreDiaMm:9}}),'runs off','a counterbore wider than the top face is rejected');
  throws(()=>railMesh({...RAIL_9,holes:{...RAIL_9.holes,zMm:[1]}}),'runs off','a hole that runs off the end is rejected');
  throws(()=>railMesh({...RAIL_9,lengthMm:0}),'rail length','a zero-length rail is rejected');
  throws(()=>railMesh({...RAIL_9,section:sections['2020']}),'void','a hollow section is refused rather than swept with its cavity uncut');
});

// ── a profile file is checked before it is meshed ──
test('a profile file is checked before it is meshed',()=>{
  for(const name of readdirSync(FIXTURE_DIR).filter(file=>file.endsWith('.profile.json'))){
    assert.ok(isSectionProfile(JSON.parse(readFileSync(new URL(name,FIXTURE_DIR),'utf8'))),name+' is a section profile');
  }
  const goodLine={t:'line',a:[0,0],b:[1,0]};
  assert.ok(!isSectionProfile(null)&&!isSectionProfile({curves:[]}),'no curves is no section');
  assert.ok(!isSectionProfile({curves:[{...goodLine,b:[1]}]}),'a point has two coordinates');
  assert.ok(!isSectionProfile({curves:[{t:'arc',a:[0,0],b:[1,0]}]}),'an arc needs its middle point');
  assert.ok(!isSectionProfile({curves:[{t:'circle',c:[0,0],r:0}]}),'a circle has a positive radius');
  assert.ok(!isSectionProfile({curves:[{t:'spline',a:[0,0]}]}),'an unknown curve kind is refused');
  assert.ok(!isSectionProfile({curves:[goodLine],widthU_mm:'20'}),'a declared width is a number');
  assert.ok(isSectionProfile({curves:[goodLine]}),'widths may be left out');
  eq(frameProfileDir(),DEFAULT_PROFILE_DIR,'default profile dir');
  setFrameProfileDir('custom/profiles');
  try{
    eq(frameProfileDir(),'custom/profiles/','custom profile dir adds trailing slash');
    eq(profileFilePath('2020'),'custom/profiles/2020.profile.json','profileFilePath resolves against active dir');
  }finally{
    setFrameProfileDir(null);
  }
  eq(frameProfileDir(),DEFAULT_PROFILE_DIR,'reset restores default profile dir');
});
