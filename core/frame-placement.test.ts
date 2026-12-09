// Where the frame parts land, checked against the frame the Fusion session
// measured.
//
// core/frame-model.test.ts holds the part LIST to its fixtures; this file
// holds the PLACEMENT to the ones the session read off the CAD: a 2020 frame
// is 410 x 410 x 500 with its outer faces at +-205 and its bands at -360..-340
// and 120..140, the 4040 tier is 450 x 450 x 540 around the same inner cell,
// the gantry faces stay at +-185 on every tier, and the panels sit on the outer
// faces rather than in them.
//
// The rest are properties no size may break: every transform a proper rotation
// (the Fusion side allowed no mirrored occurrence, and a mirrored extrusion
// would put a slot on the wrong face), one placement per instance the model
// counts, no two members sharing space, nothing growing into the inner cell,
// and a door either in front of the frame face or inside the opening with its
// 2.5 mm gap - over all ten Frame rows, at the reference build and at a
// non-square odd one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_FRAME_RULES,
  DOOR_STYLES,
  FRAME_FAMILIES,
  FRAME_TIERS,
  PANEL_COVERAGES,
  buildFrameModel,
} from './frame-model.js';
import {
  PLACEMENT_ASSUMPTIONS,
  PROFILE_SECTION_MM,
  framePlacements,
  placementsBox,
} from './frame-placement.js';
import type {
  DoorStyle, FrameFamily, FrameInput, FrameModel, FrameTier, FrameVars, GasketThickness, MemberRole, PanelRole, PanelThickness, ScrewSpacing,
} from './frame-model.js';
import type { FramePlacement, PlacementBox, PlacementKind, PlacementRole } from './frame-placement.js';
import { at, must } from './checked.js';

const eq=(actual:unknown,expected:unknown,label:string)=>assert.equal(JSON.stringify(actual),JSON.stringify(expected),label);
type Axis=0|1|2;
type Vec3=[number,number,number];
const AXES:readonly Axis[]=[0,1,2];
/** [f(0), f(1), f(2)]: a point made axis by axis, in axis order. */
const vec=(f:(axis:Axis)=>number):Vec3=>[f(0),f(1),f(2)];
/** A family or tier name read off a CAD row label, checked against the model's own list. */
const familyOf=(name:string|undefined)=>must(FRAME_FAMILIES.find(family=>family===name),`frame family ${String(name)}`);
const tierOf=(name:string)=>must(FRAME_TIERS.find(tier=>tier===name),`frame tier ${name}`);

const build=(extra:Partial<FrameInput>={})=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',...extra});
const placed=(extra:Partial<FrameInput>={})=>framePlacements(build(extra));
const ofKind=(items:readonly FramePlacement[],kind:PlacementKind)=>items.filter(item=>item.kind===kind);
const ofRole=(items:readonly FramePlacement[],role:PlacementRole)=>items.filter(item=>item.role===role);
const boxOf=(items:readonly FramePlacement[])=>placementsBox(items);
const members=(items:readonly FramePlacement[])=>ofKind(items,'member');
/** The plate of the first placement in a role, which a panel placement always carries. */
const plateOf=(items:readonly FramePlacement[],role:PanelRole)=>must(at(ofRole(items,role),0).panel,`the ${role} plate`);
const base=placed();
// Touching is fine everywhere in this frame - a bracket leg, a panel on a face,
// a door panel in its slot - so only a shared VOLUME counts as a collision.
const TOUCH=1e-6;
const intersects=(a:PlacementBox,b:PlacementBox)=>AXES.every(axis=>Math.min(a.max[axis],b.max[axis])-Math.max(a.min[axis],b.min[axis])>TOUCH);

// Every family, tier and door the model can build, at the reference size and at
// a non-square odd one with a top hat over stock.
const BUILDS:{label:string; vars:FrameVars}[]=[
  {label:'250 cube',vars:{build_x:250,build_y:250,build_z:250,top_hat_extra:0}},
  {label:'300 x 400 x 337 +40',vars:{build_x:300,build_y:400,build_z:337,top_hat_extra:40}}
];
const ROWS:{family:FrameFamily; tier:FrameTier}[]=[];
FRAME_FAMILIES.forEach(family=>FRAME_TIERS.forEach(tier=>ROWS.push({family,tier})));
const everyFrame:{label:string; model:FrameModel; placements:FramePlacement[]}[]=[];
// PANEL COVERAGE (full cover) joins the sweep rather than getting a corner of
// its own: a full-cover frame has to pass the same
// collision, symmetry and envelope checks every other frame does, and the
// panels it grows are the parts most likely to start overlapping something.
BUILDS.forEach(({label,vars})=>ROWS.forEach(({family,tier})=>DOOR_STYLES.forEach(door=>PANEL_COVERAGES.forEach(coverage=>{
  const model=buildFrameModel({...vars,tier,family,door,coverage});
  everyFrame.push({label:`${family} ${tier} / ${door} / ${coverage} at ${label}`,model,placements:framePlacements(model)});
}))));

/** The two keys of a traced profile file this file reads. */
interface SectionSize { widthU_mm:unknown; widthV_mm:unknown }
test('the section table matches the synthetic profile fixtures',()=>{
  Object.entries(PROFILE_SECTION_MM).forEach(([profile,[widthU,widthV]])=>{
    const section=JSON.parse(readFileSync(new URL(`../tests/fixtures/frame/${profile}.profile.json`,import.meta.url),'utf8')) as SectionSize;
    eq([section.widthU_mm,section.widthV_mm],[widthU,widthV],`the ${profile} section table matches its profile fixture`);
  });
  Object.entries(DEFAULT_FRAME_RULES.rail.sections).forEach(([profile,rule])=>{
    const section=JSON.parse(readFileSync(new URL(`../tests/fixtures/frame/${profile}.profile.json`,import.meta.url),'utf8')) as SectionSize;
    eq([section.widthU_mm,section.widthV_mm],[rule.widthMm,rule.heightMm],`the ${profile} rail rule matches its profile fixture`);
  });
  eq(PLACEMENT_ASSUMPTIONS.length,5,'five placement facts are declared assumptions rather than passed off as sourced');
  assert.ok(PLACEMENT_ASSUMPTIONS.every(item=>typeof item==='string'&&item.length>80),'and each one says what it assumed and why');
  assert.ok(!PLACEMENT_ASSUMPTIONS.some(item=>/flying gantry's Y member/.test(item)),'and the gantry Y law is not among them: it is measured');
});

test('every transform is a proper rotation',()=>{
  // ── every transform is a proper rotation ──
  function rigidFault(matrix:readonly number[]){
    if(matrix.length!==16) return 'not 16 numbers';
    if(!matrix.every(value=>Number.isFinite(value))) return 'carries a non-finite number';
    const column=(index:number):Vec3=>[at(matrix,index*4),at(matrix,index*4+1),at(matrix,index*4+2)];
    const axes:[Vec3,Vec3,Vec3]=[column(0),column(1),column(2)];
    if([3,7,11].some(index=>matrix[index]!==0)||matrix[15]!==1) return 'is not an affine transform';
    const dot=(a:Vec3,b:Vec3)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
    for(let i=0;i<3;i++){
      if(Math.abs(dot(at(axes,i),at(axes,i))-1)>1e-12) return `axis ${i} is not a unit vector`;
      for(let j=i+1;j<3;j++) if(Math.abs(dot(at(axes,i),at(axes,j)))>1e-12) return `axes ${i} and ${j} are not perpendicular`;
    }
    const [u,v,w]=axes;
    const det=dot(u,[v[1]*w[2]-v[2]*w[1],v[2]*w[0]-v[0]*w[2],v[0]*w[1]-v[1]*w[0]]);
    if(Math.abs(det-1)>1e-12) return `determinant is ${det}, so the part is mirrored`;
    return null;
  }
  let faults=0, instances=0;
  everyFrame.forEach(({label,placements})=>{
    placements.forEach(item=>{
      instances++;
      const fault=rigidFault(item.matrix);
      if(fault){ faults++; console.error(`${label}: the ${item.role} ${item.pos} transform ${fault}`); }
    });
  });
  eq(faults,0,`all ${instances} transforms are rigid with determinant +1`);
});

test('one placement per instance the model counts',()=>{
  // ── one placement per instance the model counts ──
  everyFrame.forEach(({label,model,placements})=>{
    const counted: Record<string,number>={};
    model.members.forEach(item=>{ counted[item.role]=(counted[item.role]||0)+item.count; });
    model.panels.forEach(item=>{ counted[item.role]=(counted[item.role]||0)+item.count; });
    model.rails.forEach(item=>{ counted[item.role]=(counted[item.role]||0)+item.count; });
    if(model.door) counted['door-panel']=1;
    const got: Record<string,number>={};
    placements.forEach(item=>{ got[item.role]=(got[item.role]||0)+1; });
    const rows=(item:Record<string,number>)=>Object.entries(item).sort((a,b)=>a[0]<b[0]?-1:1);
    eq(rows(got),rows(counted),`${label}: one placement per instance, role for role`);
    eq(placements.length,Object.values(counted).reduce((sum,count)=>sum+count,0),`${label}: and nothing placed twice`);
    // Kinds and the mesh call each one implies.
    placements.forEach(item=>{
      const isPlate=item.kind==='panel'||item.kind==='door-panel';
      const wanted=item.kind==='rail'?'rail':isPlate?'panel':'profile';
      eq((['profile','panel','rail'] satisfies (keyof FramePlacement)[]).filter(field=>item[field]),[wanted],
        `${label}: the ${item.role} carries exactly one of a section, a plate and a rail, and it is the ${wanted}`);
      assert.ok(item.lengthMm>0,`${label}: the ${item.role} has a swept length`);
    });
  });
});

test('the frame the session measured',()=>{
  // ── the frame the session measured ──
  eq(boxOf(members(base)),{min:[-205,-205,-360],max:[205,205,140]},'an FI 2020 250 frame is 410 x 410 x 500, x and y +-205, z -360..140');
  eq(boxOf(members(placed({tier:'4040'}))),{min:[-225,-225,-380],max:[225,225,160]},'and the 4040 tier 450 x 450 x 540 around the same inner cell');
  eq(boxOf(members(placed({tier:'2040-4040'}))),{min:[-225,-225,-360],max:[225,225,140]},'the 2040-4040 tier grows the footprint but keeps the 500 height');
  eq(boxOf(members(placed({tier:'4040 rounded'}))),boxOf(members(placed({tier:'4040'}))),'a rounded tier fills the same box as its base tier');
  eq(boxOf(members(placed({family:'FL'}))),{min:[-205,-205,-100],max:[205,205,330]},'an FL 2020 250 frame is 410 x 410 x 430, hung off its own z limits');
  // The faces that hold invariant, tier for tier.
  FRAME_TIERS.forEach(tier=>{
    const items=placed({tier});
    const gantry=must(ofRole(items,'gantry-y').find(item=>item.pos==='right'),`the ${tier} right gantry member`);
    eq(gantry.bbox.min[0],185,`the gantry reference face stays at 185 on the ${tier} tier`);
    eq(gantry.bbox.min[2],-10,`and the gantry pair still occupies z -10..10 on the ${tier} tier`);
    eq(gantry.bbox.max[2],10,`on both faces on the ${tier} tier`);
    eq(must(ofRole(items,'bottom-y').find(item=>item.pos==='right'),`the ${tier} right bottom-y member`).bbox.max[2],-340,`the bottom band's inner face stays at -340 on the ${tier} tier`);
    eq(must(ofRole(items,'top-y').find(item=>item.pos==='right'),`the ${tier} right top-y member`).bbox.min[2],120,`and the top band's at 120 on the ${tier} tier`);
  });
  // The FI rear pair: the 240 across the rear face at gantry height, and the
  // middle vertical from the bottom ring up to its underside.
  eq(at(ofRole(base,'rear'),0).bbox,{min:[-120,185,-10],max:[120,205,10]},'the rear extrusion spans x -120..120 in the rear face, at gantry height');
  eq(at(ofRole(base,'rear-middle-vertical'),0).bbox,{min:[-10,185,-340],max:[10,205,-10]},'and the middle vertical runs the bottom ring up to its underside');
  eq(ofRole(placed({family:'FL'}),'bed-support').map(item=>item.bbox),
    [{min:[-85,-185,-80],max:[-65,185,-60]},{min:[65,-185,-80],max:[85,185,-60]}],
    'the FL bed supports sit on the bottom ring at the constant +-75');
  eq(ofRole(placed({family:'FL',build_x:400,build_y:300}),'bed-support').map(item=>[item.bbox.min[0],item.bbox.max[0]]),
    [[-85,-65],[65,85]],'and stay there on a wider build: 150 mm centres, whatever build_x is');
});

test('FL carries no gantry and no rear',()=>{
  // ── FL carries no gantry and no rear ──
  FRAME_TIERS.forEach(tier=>{
    const items=placed({family:'FL',tier});
    eq(items.filter(item=>['gantry-y','rear','rear-middle-vertical'].includes(item.role)).length,0,
      `a flying-gantry ${tier} frame places no gantry pair and no rear member`);
    eq(ofRole(items,'bed-support').length,2,`and two bed supports instead on the ${tier} tier`);
    eq(ofRole(placed({tier}),'bed-support').length,0,`while the fixed-gantry ${tier} frame places none`);
  });
});

test('the gantry Y law: the inner face plane, and half the member\'s own width',()=>{
  // ── the gantry Y law: the inner face plane, and half the member's OWN width ──
  // Both gantry pairs are anchored at x = +-h_len_x / 2 and grow outward, so a
  // member's centre is +-( h_len_x / 2 + w / 2 ) with w its own section width.
  // The rival reading an earlier export wrote - +-( h_len_x / 2 + pv / 2 ) -
  // agrees with it wherever w equals pv, which is EVERY FI row: the fixed pair is
  // a 2020 at pv 20 and a 2040 at pv 40. The flying pair is the counter-example,
  // being 2020-350 on every tier, and the CAD measures it at
  // x 185..205 on FL 2020 and on FL 4040 alike - where pv / 2 would have carried
  // it to 195..215. Both families, both section widths, both a square build and a
  // non-square one.
  const GANTRY_ROLE:Record<FrameFamily,MemberRole>={FI:'gantry-y',FL:'flying-gantry-y'};
  let decisive=0;
  ([[250,250],[300,400]] satisfies [number,number][]).forEach(([build_x,build_y])=>FRAME_TIERS.forEach(tier=>FRAME_FAMILIES.forEach(family=>{
    const model=buildFrameModel({build_x,build_y,build_z:250,top_hat_extra:0,family,tier});
    const role=GANTRY_ROLE[family];
    const member=must(model.members.find(item=>item.role===role),`the ${family} ${tier} ${role} member`);
    const hx=model.params.h_len_x/2, w=PROFILE_SECTION_MM[member.profile][0];
    const label=`${family} ${tier} ${build_x}x${build_y}`;
    const pair=ofRole(framePlacements(model),role);
    eq(pair.length,2,`${label}: a gantry member each side`);
    pair.forEach(item=>{
      const sx=item.pos==='right'?1:-1;
      eq([item.bbox.min[0],item.bbox.max[0]],sx<0?[-(hx+w),-hx]:[hx,hx+w],
        `${label}: the ${item.pos} gantry member stands on the inner face plane ${sx*hx} and grows outward by its own ${w} mm`);
      // ... which is the same statement about the centre, in the words the rule
      // and the export both use.
      eq((item.bbox.min[0]+item.bbox.max[0])/2,sx*(hx+w/2),`${label}: so its centre is h_len_x / 2 + w / 2 on the ${item.pos}`);
    });
    if(w!==model.params.pv) decisive++;
  })));
  eq(decisive,8,'eight of the twenty rows have a gantry member no pv wide - the flying pair on the four 40 mm tiers, at both builds - and they are what decides the law');
  // The two readings, side by side at the reference build: the FI pair moves
  // with its section, the FL pair does not move at all.
  eq(FRAME_TIERS.map(tier=>must(ofRole(placed({tier}),'gantry-y').find(item=>item.pos==='right'),`the ${tier} right gantry member`).bbox.max[0]),
    [205,225,225,225,225],'the FI gantry member reaches 205 on the 2020 tier and 225 on every 40 mm one, growing outward from the same 185');
  eq(FRAME_TIERS.map(tier=>must(ofRole(placed({family:'FL',tier}),'flying-gantry-y').find(item=>item.pos==='right'),`the FL ${tier} right flying gantry member`).bbox.max[0]),
    [205,205,205,205,205],'while the flying member is a 2020 on every tier and so never leaves 185..205 - the pv / 2 reading would put it at 215 on the four 40 mm rows');
});

test('panels sit on the outer faces and never in a member',()=>{
  // ── panels sit ON the outer faces and never in a member ──
  everyFrame.forEach(({label,model,placements})=>{
    const params=model.params;
    const face:Partial<Record<PlacementRole,readonly [Axis,number]>>={
      'side-left':[0,-(params.h_len_x/2+params.pv)],
      'side-right':[0,params.h_len_x/2+params.pv],
      back:[1,params.h_len_y/2+params.pv],
      top:[2,params.z_top_inner+params.band_h]
    };
    ofKind(placements,'panel').forEach(item=>{
      const [axis,plane]=must(face[item.role],`${label}: the ${item.role} face`);
      // The mounting face is the matrix translation: the plate's own datum.
      eq(item.matrix[12+axis],plane,`${label}: the ${item.role} panel mounts on the outer face`);
      const inner=at(item.matrix,12+axis)<0?item.bbox.max[axis]:item.bbox.min[axis];
      eq(inner,plane,`${label}: and its inner face is that plane, with the plate outside it`);
      members(placements).forEach(other=>{
        assert.ok(!intersects(item.bbox,other.bbox),`${label}: the ${item.role} panel does not run into the ${other.role} ${other.pos}`);
      });
    });
  });
  // One plate, used twice - and three times once the build is square on FL.
  eq(plateOf(base,'side-left').key,plateOf(base,'side-right').key,'the two side panels are one plate');
  assert.ok(plateOf(base,'back').key!==plateOf(base,'side-left').key,'while an FI side panel is a different plate, because the gantry row crosses it');
  const flSquare=placed({family:'FL'});
  eq(plateOf(flSquare,'back').key,plateOf(flSquare,'side-left').key,'on a square FL build the wall panel is one plate used three times');
  const flWide=framePlacements(buildFrameModel({build_x:300,build_y:400,build_z:300,top_hat_extra:0,tier:'2020',family:'FL'}));
  assert.ok(plateOf(flWide,'back').key!==plateOf(flWide,'side-left').key,'and a non-square one splits it in two');
});

test('no two members share space',()=>{
  // ── no two members share space ──
  everyFrame.forEach(({label,placements})=>{
    const items=members(placements);
    let collisions=0;
    for(let i=0;i<items.length;i++){
      for(let j=i+1;j<items.length;j++){
        const a=at(items,i), b=at(items,j);
        if(!intersects(a.bbox,b.bbox)) continue;
        collisions++;
        console.error(`${label}: ${a.role} ${a.pos} runs into ${b.role} ${b.pos}`);
      }
    }
    eq(collisions,0,`${label}: no two members interpenetrate`);
  });
});

test('the inner cell is invariant, and nothing grows into it',()=>{
  // ── the inner cell is invariant, and nothing grows into it ──
  // Read off the members themselves rather than the parameters: a tier that grew
  // the wrong way would still compute the right h_len.
  function innerCell(placements:readonly FramePlacement[]){
    const items=members(placements);
    const bound=(roles:readonly PlacementRole[],axis:Axis,side:number)=>{
      const faces=items.filter(item=>roles.includes(item.role)&&(side>0?item.bbox.min[axis]>0:item.bbox.max[axis]<0))
        .map(item=>side>0?item.bbox.min[axis]:item.bbox.max[axis]);
      return side>0?Math.min(...faces):Math.max(...faces);
    };
    return {
      x:bound(['vertical','bottom-y','top-y','gantry-y'],0,1),
      y:bound(['vertical','bottom-x','top-x'],1,1),
      zTop:Math.min(...items.filter(item=>item.role.startsWith('top-')).map(item=>item.bbox.min[2])),
      zBottom:Math.max(...items.filter(item=>item.role.startsWith('bottom-')).map(item=>item.bbox.max[2]))
    };
  }
  BUILDS.forEach(({label,vars})=>FRAME_FAMILIES.forEach(family=>{
    let reference:ReturnType<typeof innerCell>|null=null;
    FRAME_TIERS.forEach(tier=>{
      const model=buildFrameModel({...vars,tier,family});
      const placements=framePlacements(model);
      const cell=innerCell(placements);
      eq(cell,{x:model.params.h_len_x/2,y:model.params.h_len_y/2,zTop:model.params.z_top_inner,zBottom:model.params.z_bot_inner},
        `${family} ${tier} at ${label}: the inner faces are the clear spans and the band inner limits`);
      if(reference) eq(cell,reference,`${family} ${tier} at ${label}: the inner cell is the ${FRAME_TIERS[0]} tier's, to the micron`);
      reference=cell;
      // The bed supports carry the bed and stand INSIDE the cell by design; every
      // other member grows outward from it.
      const clear:PlacementBox={min:[-cell.x,-cell.y,cell.zBottom],max:[cell.x,cell.y,cell.zTop]};
      members(placements).filter(item=>item.role!=='bed-support').forEach(item=>{
        assert.ok(!intersects(item.bbox,clear),`${family} ${tier} at ${label}: the ${item.role} ${item.pos} stays out of the inner cell`);
      });
    });
  }));
});

test('symmetric about x',()=>{
  // ── symmetric about x ──
  everyFrame.forEach(({label,placements})=>{
    // The only role a mirror renames is the pair of side panels, which ARE each
    // other's reflection: the same plate on the opposite face.
    const mirrorRole=(role:PlacementRole)=>role==='side-left'?'side-right':role==='side-right'?'side-left':role;
    const key=(item:FramePlacement)=>`${item.role}|${[...item.bbox.min,...item.bbox.max].join(',')}`;
    const mirrored=(item:FramePlacement)=>`${mirrorRole(item.role)}|${[-item.bbox.max[0],item.bbox.min[1],item.bbox.min[2],-item.bbox.min[0],item.bbox.max[1],item.bbox.max[2]].join(',')}`;
    eq(placements.map(key).sort(),placements.map(mirrored).sort(),`${label}: the frame is symmetric about x`);
  });
});

test('the door: in front of the face, or into the opening',()=>{
  // ── the door: in front of the face, or into the opening ──
  everyFrame.filter(entry=>entry.model.door).forEach(({label,model,placements})=>{
    const door=must(model.door,`${label}: the door`), params=model.params, mount=model.doorMount;
    const doorBox=must(boxOf(placements.filter(item=>item.kind==='door-member')),`${label}: the door's box`);
    eq([doorBox.min[0],doorBox.max[0]],[-door.outerWidthMm/2,door.outerWidthMm/2],`${label}: the door envelope is its own outer width`);
    eq([doorBox.min[2],doorBox.max[2]],[mount.z-door.outerHeightMm/2,mount.z+door.outerHeightMm/2],`${label}: and its own outer height, centred on the Door mount`);
    if(door.style==='overlap'){
      // Standing clear of the frame face, its own section deep in front of it,
      // and lying OVER the frame verticals rather than between them.
      eq(doorBox.max[1],mount.y-door.standoffMm,`${label}: the overlap door stands door_gap clear of the front face`);
      eq(doorBox.min[1],mount.y-door.standoffMm-20,`${label}: and is its own 20 mm deep in front of it`);
      // A rounded tier's 2020 door verticals (the external door on a 4040R build
      // has only 2020 verticals) cover only the
      // INNER 20 mm of the frame vertical's front face - an ASSUMPTION, see
      // PLACEMENT_ASSUMPTIONS - and leave the R20 outer corner bare.
      const rounded=params.tier.endsWith('rounded');
      const reach=rounded?20:params.pv;
      eq(doorBox.min[0],-(params.h_len_x/2+reach),`${label}: its verticals lie over the frame's own`);
      const doorVerticals=placements.filter(item=>item.role==='door-vertical');
      const frameVerticals=placements.filter(item=>item.kind==='member'&&item.role==='vertical'&&item.pos.startsWith('front'));
      doorVerticals.forEach(item=>{
        const under=frameVerticals.find(frame=>frame.pos===`front-${item.pos}`);
        assert.ok(under&&item.bbox.min[0]>=under.bbox.min[0]-TOUCH&&item.bbox.max[0]<=under.bbox.max[0]+TOUCH,
          `${label}: the ${item.pos} door vertical stays inside the front face of its frame vertical`);
        if(rounded){
          eq(item.profile,'2020',`${label}: a rounded tier's door vertical is a 2020`);
          const inner=item.pos==='left'?-params.h_len_x/2:params.h_len_x/2;
          eq([item.bbox.min[0],item.bbox.max[0]],
            item.pos==='left'?[inner-20,inner]:[inner,inner+20],
            `${label}: the ${item.pos} door vertical covers the inner 20 mm, flush with the opening edge`);
          assert.ok(under.bbox.max[0]-under.bbox.min[0]===40,`${label}: leaving the outer 20 mm, and the R20 corner, uncovered`);
        }
      });
      members(placements).forEach(item=>assert.ok(!intersects(doorBox,item.bbox),`${label}: and nothing of it runs into the ${item.role} ${item.pos}`));
    }else{
      // Set INTO the opening, 2.5 mm off it all round, front face on the frame's.
      eq(doorBox.min[1],mount.y,`${label}: the flush door's front face is the frame's`);
      eq(doorBox.max[1],mount.y+must(door.depthMm,`${label}: the flush door's depth`),`${label}: and it sits its own depth into the opening`);
      eq([doorBox.min[0],doorBox.max[0]],[-(params.h_len_x/2-2.5),params.h_len_x/2-2.5],`${label}: with a 2.5 mm gap each side of the opening`);
      eq([doorBox.min[2],doorBox.max[2]],[params.z_bot_inner+2.5,params.z_top_inner-2.5],`${label}: and 2.5 mm top and bottom`);
    }
    // Every door panel reaches into the slots of its own frame - that is what
    // holds it - so it may only ever overlap the door, never the frame.
    const panel=at(ofRole(placements,'door-panel'),0);
    eq([panel.bbox.max[0]-panel.bbox.min[0],panel.bbox.max[2]-panel.bbox.min[2]],[door.panelWidthMm,door.panelHeightMm],
      `${label}: the door panel is the size the model computed`);
    assert.ok(placements.filter(item=>item.kind==='door-member').some(item=>intersects(panel.bbox,item.bbox)),
      `${label}: and it is held in the door's own slots`);
    members(placements).forEach(item=>assert.ok(!intersects(panel.bbox,item.bbox),`${label}: while clearing the ${item.role} ${item.pos}`));
  });
  // The three panel depths the dump states, reproduced by one centred-stack rule.
  const panelFaceY=(style:DoorStyle)=>{
    const model=build({door:style});
    return must(framePlacements(model).find(item=>item.role==='door-panel'),`the ${style} door panel`).bbox.min[1]-model.doorMount.y;
  };
  eq([panelFaceY('overlap'),panelFaceY('flush-1515'),panelFaceY('flush-2020')],[-15,6,7],
    'the door panel lands on the three offsets the dump states: -( door_gap + 13 ), 6 and 7');
});

test('a frame with no door places none',()=>{
  // ── a frame with no door places none ──
  const doorless=placed({door:'none'});
  eq(doorless.filter(item=>item.kind.startsWith('door')).length,0,'a frame built without a door places no door part');
  eq(doorless.length,base.length-5,'and is the whole frame less four extrusions and a panel');
  // Three walls and a roof: the front is the opening, so nothing reaches past the
  // verticals' own front face there.
  eq(boxOf(doorless),{min:[-208,-205,-360],max:[208,208,143]},'so its envelope is the frame and its panels alone');
});

test('the empty set has no box',()=>{
  // ── the empty set has no box ──
  eq(placementsBox([]),null,'an empty set of placements frames nothing');
});

test('the panel stack: face, gasket, panel, outward',()=>{
  // ── the panel stack: face, gasket, panel, outward ──
  // The extrusion face never moves. A gasket sits on it, the panel's inner face on
  // the gasket, and the panel's thickness grows outward from there - so the stack
  // only ever adds outward, and a default frame places exactly what it did.
  const outwardSpan=(item:FramePlacement):[number,number]=>{
    const w:Vec3=[at(item.matrix,8),at(item.matrix,9),at(item.matrix,10)], axis=must(AXES.find(k=>Math.abs(w[k])===1),`the ${item.role} normal`), sign=w[axis];
    const low=sign>0?item.bbox.min[axis]:-item.bbox.max[axis], high=sign>0?item.bbox.max[axis]:-item.bbox.min[axis];
    return [Math.round(low*1e4)/1e4,Math.round(high*1e4)/1e4];
  };
  const reference=framePlacements(build());
  eq(framePlacements(build({panelThickness:3,gasket:0,spacing:'standard'})),reference,'naming the default stack places exactly the default frame');
  eq(reference.filter(item=>item.kind==='gasket'),[],'and there is no gasket in it');
  ([[3,2],[5,0],[5,2]] satisfies [PanelThickness,GasketThickness][]).forEach(([panelThickness,gasket])=>{
    const label=`${panelThickness} mm panel on ${gasket} mm gasket`;
    const places=framePlacements(build({panelThickness,gasket}));
    reference.filter(item=>item.kind==='panel').forEach(home=>{
      const plate=must(places.find(item=>item.kind==='panel'&&item.role===home.role),`${label}: the ${home.role} panel`);
      const [faceLow]=outwardSpan(home);
      eq(outwardSpan(plate),[faceLow+gasket,faceLow+gasket+panelThickness],`${label}: the ${home.role} panel's inner face is the extrusion face + ${gasket}, ${panelThickness} thick outward`);
      const ring=places.find(item=>item.kind==='gasket'&&item.role===home.role);
      if(!gasket){ eq(ring,undefined,`${label}: no ${home.role} gasket`); return; }
      const gasketRing=must(ring,`${label}: the ${home.role} gasket`);
      const ringPanel=must(gasketRing.panel,`${label}: the ${home.role} gasket's ring`), platePanel=must(plate.panel,`${label}: the ${home.role} plate`);
      eq(outwardSpan(gasketRing),[faceLow,faceLow+gasket],`${label}: the ${home.role} gasket fills face .. face + ${gasket}`);
      eq([gasketRing.pos,ringPanel.widthMm,ringPanel.heightMm,ringPanel.ringWidthMm],[plate.pos,platePanel.widthMm,platePanel.heightMm,20],`${label}: the ${home.role} gasket has its panel's outline and a 20 mm ring`);
    });
    eq(places.filter(item=>item.kind==='member'||item.kind==='door-member'||item.kind==='door-panel'),reference.filter(item=>item.kind==='member'||item.kind==='door-member'||item.kind==='door-panel'),`${label}: no member and no door part moves`);
  });
  eq(framePlacements(build({family:'FL',gasket:2})).filter(item=>item.kind==='gasket').map(item=>item.role),['side-left','side-right','back','top'],'the flying-gantry walls take their gaskets too');

  // THE GASKET STRIP: in the
  // ring's plane, on the gantry member's face, butting the ring's two vertical
  // legs - no overlap, no gap over 0.01 mm.
  eq(reference.filter(item=>item.kind==='gasket-strip'),[],'no strip on the default frame');
  eq(framePlacements(build({family:'FL',gasket:2})).filter(item=>item.kind==='gasket-strip'),[],'and none on a flying gantry');
  // Where a box lies along one of `ref`'s own axes (0 = u, 1 = v), from its origin.
  const localSpan=(box:PlacementBox,ref:FramePlacement,axisIndex:number):[number,number]=>{
    const a=ref.matrix.slice(axisIndex*4,axisIndex*4+3), k=must(AXES.find(i=>Math.abs(at(a,i))===1),`the ${ref.role} axis ${axisIndex}`), o=at(ref.matrix,12+k);
    return at(a,k)>0?[box.min[k]-o,box.max[k]-o]:[o-box.max[k],o-box.min[k]];
  };
  ([['2020','standard'],['2020','tight'],['4040','standard'],['2040-4040','tight']] satisfies [FrameTier,ScrewSpacing][]).forEach(([tier,spacing])=>{
    const model=build({tier,gasket:2,spacing}), places=framePlacements(model);
    const strips=places.filter(item=>item.kind==='gasket-strip');
    eq(strips.map(item=>[item.role,item.pos]),[['side-left','left'],['side-right','right']],`${tier} ${spacing}: one strip per side panel`);
    strips.forEach(strip=>{
      const label=`${tier} ${spacing} ${strip.role} strip`;
      const ring=must(places.find(item=>item.kind==='gasket'&&item.role===strip.role),`${label}: its ring`);
      const ringPanel=must(ring.panel,`${label}: its ring's outline`);
      eq(outwardSpan(strip),outwardSpan(ring),`${label}: in the ring's plane, the ring's thickness`);
      eq(strip.matrix.slice(0,12),ring.matrix.slice(0,12),`${label}: the ring's own u, v and w`);
      const half=ringPanel.widthMm/2, inner=half-must(ringPanel.ringWidthMm,`${label}: its ring width`);
      const [u0,u1]=localSpan(strip.bbox,ring,0);
      const legs:[number,number][]=[[-half,-inner],[inner,half]];
      const overlap=legs.reduce((sum,[l0,l1])=>sum+Math.max(0,Math.min(u1,l1)-Math.max(u0,l0)),0);
      eq(overlap,0,`${label}: overlaps neither vertical leg`);
      assert.ok(Math.abs(u0+inner)<=0.01&&Math.abs(u1-inner)<=0.01,`${label}: butts both legs, no gap over 0.01 mm (${u0}..${u1} against +-${inner})`);
      // Along the panel's height it sits on the gantry member's face.
      const gantry=must(places.find(item=>item.kind==='member'&&item.role==='gantry-y'&&item.pos===strip.pos),`${label}: the gantry member behind it`);
      eq([strip.bbox.min[2],strip.bbox.max[2]],[gantry.bbox.min[2],gantry.bbox.max[2]],`${label}: exactly the gantry member's 20 mm face, z -10..10`);
      const [v0,v1]=localSpan(strip.bbox,ring,1), innerV=ringPanel.heightMm/2-must(ringPanel.ringWidthVMm,`${label}: its ring's v band`);
      assert.ok(v0>-innerV&&v1<innerV,`${label}: inside the opening, clear of the top and bottom bands`);
      // The strip's holes land where the panel's gantry-row holes do.
      const plate=must(places.find(item=>item.kind==='panel'&&item.role===strip.role),`${label}: its panel`);
      const rowV=model.params.gantry_row_v;
      const world=(item:FramePlacement,u:number,v:number)=>vec(i=>at(item.matrix,12+i)+at(item.matrix,i)*u+at(item.matrix,4+i)*v);
      const panelRow=must(plate.panel,`${label}: its panel's plate`).holes.filter(hole=>hole.v===rowV).map(hole=>world(plate,hole.u,hole.v).slice(1).map(x=>Math.round(x*1e4)/1e4));
      const stripHoles=must(strip.panel,`${label}: its own outline`).holes.map(hole=>world(strip,hole.u,hole.v).slice(1).map(x=>Math.round(x*1e4)/1e4));
      eq(stripHoles,panelRow,`${label}: its holes are the panel's gantry-row holes, in y and z`);
    });
  });
});

test('full cover: the plate reaches the member\'s outer face, and every screw lands on that member',()=>{
  // ── full cover: the plate reaches the member's outer face, and every screw
  //    lands on that member ──
  // Full cover covers the outside slots as well. This is the half
  // core/frame-model.ts cannot check on its own - it knows a panel's margins but
  // not where any member is - so it is checked HERE, against the boxes the same
  // module puts the members in, in the PANEL's own u and v. Nothing in Fusion
  // carries a full-cover panel, so these numbers have no CAD row behind them and
  // this is the closest thing to one there is.
  // band_w is the band section's own width, not a second opinion about it.
  FRAME_TIERS.forEach(tier=>{
    const rule=DEFAULT_FRAME_RULES.tiers[tier];
    eq(rule.band_w,PROFILE_SECTION_MM[rule.bandProfile][0],`${tier}: band_w is the ${rule.bandProfile} section's own width`);
    eq(rule.band_h,PROFILE_SECTION_MM[rule.bandProfile][1],`${tier}: and band_h is its height - which is why they differ on a 2040 band`);
    eq(rule.pv,PROFILE_SECTION_MM[rule.verticalProfile][0],`${tier}: pv is the ${rule.verticalProfile} vertical's own width`);
  });

  // Which members stand behind a panel's two pairs of edges. The verticals are
  // behind every CORNER - a wall's corner hole is on a vertical's side slot and
  // the top panel's on a vertical's tapped end - so they are candidates for
  // every panel, whichever edge the hole belongs to.
  const EDGE_MEMBERS:Partial<Record<PlacementRole,{u:PlacementRole[]; v:PlacementRole[]; extra:PlacementRole[]}>>={
    'side-left':{u:['vertical'],v:['bottom-y','top-y'],extra:['gantry-y']},
    'side-right':{u:['vertical'],v:['bottom-y','top-y'],extra:['gantry-y']},
    back:{u:['vertical'],v:['bottom-x','top-x'],extra:[]},
    top:{u:['top-y'],v:['top-x'],extra:['vertical']}
  };
  // A member's box in one panel's own u and v: the panel's axes are frame axes,
  // so this is a dot product with the plate's own matrix columns.
  const localBox=(plate:FramePlacement,box:PlacementBox):[[number,number],[number,number]]=>{
    const m=(index:number)=>at(plate.matrix,index);
    const origin:Vec3=[m(12),m(13),m(14)];
    const axes:[Vec3,Vec3]=[[m(0),m(1),m(2)],[m(4),m(5),m(6)]];
    const span=(axis:Vec3):[number,number]=>{
      const ends=[0,1].map(end=>AXES.reduce<number>((sum,i)=>sum+axis[i]*((end?box.max[i]:box.min[i])-origin[i]),0));
      return [Math.min(...ends),Math.max(...ends)];
    };
    return [span(axes[0]),span(axes[1])];
  };
  let checkedHoles=0;
  everyFrame.forEach(({label,model,placements})=>{
    const coverage=model.params.coverage, margin=DEFAULT_FRAME_RULES.panel.outer_margin;
    const members=placements.filter(item=>item.kind==='member');
    placements.filter(item=>item.kind==='panel').forEach(plate=>{
      const name=`${label} ${plate.role}`;
      const plan=must(EDGE_MEMBERS[plate.role],`${name}: the members behind its edges`);
      const item=must(model.panels.find(panel=>panel.role===plate.role),`${name}: its model panel`);
      const platePanel=must(plate.panel,`${name}: its plate`);
      // WHERE EACH EDGE STOPS. On its own side of the plate, the member behind
      // the edge has a near face and a far one. A full-cover edge ends on the
      // far one; a standard edge ends `outer_margin` past the near one.
      ([['u',0,plan.u,item.marginUMm,platePanel.widthMm],['v',1,plan.v,item.marginVMm,platePanel.heightMm]] satisfies [string,0|1,PlacementRole[],number,number][]).forEach(([axisName,axis,roles,marginMm,size])=>{
        const behind=members.filter(member=>roles.includes(member.role)).map(member=>localBox(plate,member.bbox)[axis]);
        assert.ok(behind.length>0,`${name}: something stands behind its ${axisName} edges`);
        const outer=Math.max(...behind.map(span=>Math.max(Math.abs(span[0]),Math.abs(span[1]))));
        const inner=Math.min(...behind.map(span=>Math.min(Math.abs(span[0]),Math.abs(span[1]))));
        const reach=size/2;
        if(marginMm>margin){
          assert.ok(Math.abs(reach-outer)<1e-6,`${name}: its ${axisName} edge runs to the member's OUTER face (${reach} against ${outer})`);
          assert.ok(coverage==='full',`${name}: which only full cover asks for`);
        }else{
          assert.ok(Math.abs(reach-(inner+margin))<1e-6,`${name}: its ${axisName} edge stops ${margin} mm past the member's inner face (${reach} against ${inner} + ${margin})`);
        }
        assert.ok(reach<=outer+1e-6,`${name}: and never overhangs the member it bolts to`);
      });
      // EVERY SCREW ON METAL. A hole has to land inside the footprint - in the
      // panel's own u and v - of one of the members behind it.
      const roles=[...new Set([...plan.u,...plan.v,...plan.extra])];
      const boxes=members.filter(member=>roles.includes(member.role)).map(member=>localBox(plate,member.bbox));
      const stray=item.holes.filter(hole=>{
        checkedHoles++;
        return !boxes.some(box=>hole.u>=box[0][0]-1e-6&&hole.u<=box[0][1]+1e-6&&hole.v>=box[1][0]-1e-6&&hole.v<=box[1][1]+1e-6);
      });
      eq(stray.length,0,`${name}: every hole stands over a member - none over air`);
    });
  });
  assert.ok(checkedHoles>4000,`every hole of every frame in the sweep was put on a member (${checkedHoles} holes)`);

  // ── one cache key per distinct plate ──
  // Two plates share a key only when they ARE the same geometry. Full cover is
  // what made an outline and a hole count too little to tell them apart: on the
  // 2040-4040 tier a wall and the top panel can come out the same size with the
  // same number of holes and still be two plates, one with its holes 10 mm from
  // its top edge and the other 30.
  {
    const keyed=new Map<string,{shape:string; label:string}>();
    everyFrame.forEach(({label,placements})=>placements.filter(item=>item.panel).forEach(item=>{
      const panel=must(item.panel,`${label}: the ${item.role} plate`);
      const shape=JSON.stringify([panel.widthMm,panel.heightMm,panel.thicknessMm,panel.cornerRadiusMm,
        panel.ringWidthMm,panel.ringWidthVMm,panel.holes.map(hole=>[hole.u,hole.v,hole.site])]);
      const seen=keyed.get(panel.key);
      if(seen===undefined) keyed.set(panel.key,{shape,label});
      else eq(shape,seen.shape,`${panel.key}: one key, one geometry (${label} against ${seen.label})`);
    }));
    assert.ok(keyed.size>30,`the sweep meets ${keyed.size} distinct plates, rings and strips, and no two of them collide on a key`);
  }
});

test('the rails',()=>{
  // ── the rails ────────────────────────────────────────────────────────────────
  // Against the boxes the rails export measured in the CAD, to the
  // 0.01 mm Fusion pads an occurrence box by: the Y pair on the gantry members'
  // inner faces, the four Z rails on the verticals', and the flying gantry's own Y
  // member under the Y rails. Then the properties no build may break - a rail
  // bedded on a real face, its holes over real slot, and no rail body inside a
  // member.
  const rails=(items:readonly FramePlacement[])=>ofKind(items,'rail');
  const CAD:Record<string,Record<string,[Vec3,Vec3]>>={
    'FI 2020':{'y-rail|left':[[-185.01,-150.01,-4.51],[-178.49,150.01,4.51]],'y-rail|right':[[178.49,-150.01,-4.51],[185.01,150.01,4.51]]},
    'FL 2020':{
      'y-rail|left':[[-185.01,-150.01,-4.51],[-178.49,150.01,4.51]],'y-rail|right':[[178.49,-150.01,-4.51],[185.01,150.01,4.51]],
      'z-rail|front-left':[[-199.51,-185.01,-75.01],[-190.49,-178.49,225.01]],
      'flying-gantry-y|left':[[-205.01,-175.01,-10.01],[-184.99,175.01,10.01]],
      'flying-gantry-y|right':[[184.99,-175.01,-10.01],[205.01,175.01,10.01]]
    }
  };
  // Fusion pads a box 0.01 outward; the placement box is exact.
  const PAD=0.01, BOX_TOLERANCE=0.011;
  Object.entries(CAD).forEach(([row,boxes])=>{
    const [family,...tier]=row.split(' ');
    const items=framePlacements(buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,family:familyOf(family),tier:tierOf(tier.join(' '))}));
    Object.entries(boxes).forEach(([key,[min,max]])=>{
      const parts=key.split('|'), role=at(parts,0), pos=at(parts,1);
      const found=items.find(item=>item.role===role&&item.pos===pos);
      assert.ok(found,`${row}: the CAD has a ${role} ${pos} and the rule places one`);
      if(!found) return;
      const off=Math.max(...AXES.map(axis=>Math.max(
        Math.abs(found.bbox.min[axis]-PAD-min[axis]),Math.abs(found.bbox.max[axis]+PAD-max[axis]))));
      assert.ok(off<=BOX_TOLERANCE,`${row} ${key}: ${off.toFixed(4)} mm from the CAD's box (${JSON.stringify(found.bbox.min)}..${JSON.stringify(found.bbox.max)})`);
    });
  });
  // The Z rails do NOT move with the tier: a vertical grows outboard from its
  // inner corner, so the slot they sit on stays at +-195 on every row.
  FRAME_TIERS.forEach(tier=>{
    const items=framePlacements(buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,family:'FL',tier}));
    const front=must(items.find(item=>item.role==='z-rail'&&item.pos==='front-left'),`FL ${tier}: the front-left Z rail`);
    eq([front.bbox.min[0],front.bbox.max[0]],[-199.5,-190.5],`FL ${tier}: the Z rail sits on the vertical's first slot, +-195, whatever pv is`);
    eq([front.bbox.min[1],front.bbox.max[1]],[-185,-178.5],`FL ${tier}: bedded on the vertical's inner Y-facing face`);
    eq(front.bbox.min[2],-75,`FL ${tier}: 5 mm above the bottom ring's inner face`);
  });

  everyFrame.forEach(({label,model,placements})=>{
    const list=rails(placements), items=members(placements);
    // A RAIL IS BEDDED, not floating: its mounting face lies exactly on the face
    // of the member behind it, and its body is clear of that member's inside.
    list.forEach(item=>{
      assert.ok(!items.some(other=>intersects(item.bbox,other.bbox)),
        `${label}: the ${item.role} ${item.pos} body runs into no member`);
      const touching=items.filter(other=>AXES.every(axis=>
        Math.min(item.bbox.max[axis],other.bbox.max[axis])-Math.max(item.bbox.min[axis],other.bbox.min[axis])>=-TOUCH));
      assert.ok(touching.length>0,`${label}: the ${item.role} ${item.pos} beds on a member rather than floating`);
      assert.ok(item.rail&&item.rail.holes.length>0,`${label}: the ${item.role} ${item.pos} carries holes`);
      assert.ok(item.rail.holes.every(z=>z>0&&z<item.lengthMm),`${label}: and every hole is on the rail`);
    });
    // The pair and the quad are each other's reflection, so a pattern that is
    // right on one side is right on the other.
    const yRails=list.filter(item=>item.role==='y-rail');
    eq(yRails.length,2,`${label}: two Y rails`);
    eq(at(yRails,0).bbox.min[0],-at(yRails,1).bbox.max[0],`${label}: and they are mirror images across x`);
    eq(list.filter(item=>item.role==='z-rail').length,model.params.family==='FL'?4:0,
      `${label}: ${model.params.family==='FL'?'four Z rails':'no Z rail - a fixed gantry carries its Z on the bed'}`);
    // Four Z rails, one per corner, all the same geometry.
    const zRails=list.filter(item=>item.role==='z-rail');
    if(zRails.length) eq(new Set(zRails.map(item=>must(item.rail,`${label}: the ${item.pos} Z rail`).key)).size,1,`${label}: the four Z rails are one part`);
  });
});
