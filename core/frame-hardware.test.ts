import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOOR_STYLES, FRAME_FAMILIES, FRAME_TIERS, buildFrameModel, frameFastenerCounts, panelHoleLines,
} from './frame-model.js';
import { framePlacements, placementsBox } from './frame-placement.js';
import {
  HARDWARE_APPEARANCE, HARDWARE_CONTAINERS, HARDWARE_PARTS, HARDWARE_PART_BOX_MM, PANEL_FASTENER, PANEL_SCREW_SEAT_MM,
  frameHardware, frameHardwareContainers, hardwareBodyCentre, hardwareCounts, panelColumnsMm, panelFastenersLocal, panelScrewMatrix,
  panelScrewTipMm,
} from './frame-hardware.js';
import type { DoorStyle, FrameInput, FrameModel, PanelScrew } from './frame-model.js';
import type { FramePlacement, PlacementBox } from './frame-placement.js';
import type { HardwareContainer, HardwareContainerPlacement, HardwareInstance, HardwarePart } from './frame-hardware.js';
import { at, must } from './checked.js';

const eq=(actual:unknown, expected:unknown, msg:string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);
const ok:(value:unknown,label:string)=>asserts value=(value,label)=>assert.ok(value,label);
type Axis=0|1|2;
type Vec3=[number,number,number];
const AXES:readonly Axis[]=[0,1,2];
const vec=(f:(axis:Axis)=>number):Vec3=>[f(0),f(1),f(2)];
const lookup=<V,>(table:Readonly<Record<string,V>>,key:string):V|undefined=>table[key];
const partOf=(container:HardwareContainerPlacement['container'])=>must(HARDWARE_PARTS.find(part=>part===container),`a hardware part named ${container}`);

const TOLERANCE_MM=1e-3;
const build=(extra:Partial<FrameInput>={})=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',family:'FI',door:'overlap',...extra});
const apart=(a:readonly number[],b:readonly number[])=>Math.max(...a.map((value,index)=>Math.abs(value-at(b,index))));
const round3=(value:number)=>{ const rounded=Math.round(value*1e3)/1e3; return rounded===0?0:rounded; };
const determinant=(m:readonly number[])=>{
  const c=(index:number)=>at(m,index);
  return c(0)*(c(5)*c(10)-c(9)*c(6))-c(4)*(c(1)*c(10)-c(9)*c(2))+c(8)*(c(1)*c(6)-c(5)*c(2));
};
const rigid=(m:readonly number[])=>{
  const c=(index:number)=>at(m,index);
  const columns:Vec3[]=[[c(0),c(1),c(2)],[c(4),c(5),c(6)],[c(8),c(9),c(10)]];
  const dot=(a:Vec3,b:Vec3)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  return columns.every((a,i)=>columns.every((b,j)=>Math.abs(dot(a,b)-(i===j?1:0))<1e-9))
    &&Math.abs(determinant(m)-1)<1e-9&&c(3)===0&&c(7)===0&&c(11)===0&&c(15)===1;
};

test('the top panel end sites carry a screw and no T-nut',()=>{
  const top=must(build().panels.find(item=>item.role==='top'),'the top panel');
  const local=panelFastenersLocal(top.holes);
  const ends=top.holes.map((hole,index)=>hole.site==='end'?index+1:0).filter(Boolean);
  eq(ends.length,4,'four end sites on the top panel');
  ends.forEach(hole=>eq(local.filter(item=>item.hole===hole).map(item=>item.part),['M5x8 BHCS'],`top hole ${hole}: a screw and no T-nut`));
  const screwHeights=new Set(local.filter(item=>item.part==='M5x8 BHCS').map(item=>at(item.matrix,14)));
  eq([...screwHeights],[at(PANEL_FASTENER.screw,14)],'an end screw seats exactly where a slot screw does');
});

test('counts equal the model\'s, on every row and every door',()=>{
  // ── counts equal the model's, on every row and every door ────────────────────
  FRAME_FAMILIES.forEach(family=>FRAME_TIERS.forEach(tier=>DOOR_STYLES.forEach(door=>{
    const model=build({family,tier,door});
    const instances=frameHardware(model), counts=hardwareCounts(instances);
    const total=frameFastenerCounts(model,'total'), bed=model.bedSupports;
    const label=`${family} ${tier} / ${door}`;
    eq(counts['M5x8 BHCS'],total['M5x8 BHCS'],`${label}: M5x8`);
    eq(counts['M5x10 BHCS'],total['M5x10 BHCS']+(bed?bed.fasteners['M5x10 BHCS']:0),`${label}: M5x10`);
    eq(counts['T-nut M5'],total['T-nut M5']+(bed?bed.fasteners['T-nut M5']:0),`${label}: T-nuts`);
    eq(counts['M5x16 BHCS'],bed?bed.fasteners['M5x16 BHCS']:0,`${label}: M5x16`);
    eq(counts['M5 shim 1mm'],bed?bed.fasteners['M5 shim 1mm']:0,`${label}: shims`);
    eq(counts['corner-cube'],bed?bed.cornerCount:0,`${label}: bed-support corners`);
    model.brackets.forEach(item=>{
      const others=model.brackets.filter(other=>other.type===item.type).reduce((sum,other)=>sum+other.count,0);
      eq(counts[item.type],others,`${label}: ${item.type}`);
    });
    ok(instances.every(item=>rigid(item.matrix)),`${label}: every instance is a proper rotation, nothing mirrored`);
    eq(new Set(instances.map(item=>item.part+'@'+item.matrix.join(','))).size,instances.length,`${label}: no two instances coincide`);
    const box=must(placementsBox(framePlacements(model)),`${label}: the frame's outer box`);
    const outside=instances.filter(item=>hardwareBodyCentre(item.part,item.matrix).some((value,axis)=>value<at(box.min,axis)-10||value>at(box.max,axis)+10));
    eq(outside.map(item=>item.owner+' '+item.part),[],`${label}: no hardware body outside the frame's outer box + 10 mm`);
  })));
  {
    const counts=hardwareCounts(frameHardware(build()));
    eq([counts['M5x8 BHCS'],counts['M5x10 BHCS'],counts['T-nut M5'],counts['corner-single']],[76,36,108,18],'FI 2020 @250 with its rear braces: 76 M5x8, 36 M5x10, 108 T-nuts, 18 brackets');
    const fl=hardwareCounts(frameHardware(build({family:'FL'})));
    eq([fl['M5x10 BHCS'],fl['M5 shim 1mm'],fl['M5x16 BHCS'],fl['corner-cube']],[28,4,4,4],
      'FL adds the bed-support hardware: 4 M5x10 on 4 shims, 4 M5x16, 4 cubes - over the 24 that twelve corner brackets take, not the 32 of sixteen');
    eq(hardwareCounts(frameHardware(build({tier:'4040 rounded'})))['corner-double'],16,'a rounded 40 mm tier still takes the double bracket at its corners');
    eq(hardwareCounts(frameHardware(build({tier:'4040 rounded'})))['corner-single'],2,'and the single one only as its two rear braces');
  }
});

test('without the corner brackets, only the corner brackets are gone',()=>{
  {
    const bare=hardwareCounts(frameHardware(build({brackets:'none'})));
    eq([bare['M5x8 BHCS'],bare['M5x10 BHCS'],bare['T-nut M5'],bare['corner-single']],[76,4,76,2],
      'FI 2020 @250 without them: the panels\' 76 M5x8, the braces\' 4 M5x10, 72 panel + 4 brace T-nuts, 2 braces');
    eq(hardwareCounts(frameHardware(build({tier:'4040',brackets:'none'})))['corner-double'],0,'a 40 mm tier places no double corner bracket at all');
    eq(frameHardwareContainers(build({brackets:'none'})).filter(item=>item.role==='bracket-corner'),[],'and the law places no corner container');
    const flBare=hardwareCounts(frameHardware(build({family:'FL',brackets:'none'})));
    eq([flBare['M5x16 BHCS'],flBare['M5 shim 1mm'],flBare['corner-cube'],flBare['M5x10 BHCS']],[4,4,4,4],
      'an FL frame keeps every piece of its bed-support hardware');
  }
});

test('the panel stack: 3 / 5 / 7 mm on M5x8 / M5x10 / M5x12',()=>{
  // ── the panel stack: 3 / 5 / 7 mm on M5x8 / M5x10 / M5x12 ────────────────────
  // The panel stack is 3, 5 or 7 mm in total thickness, and those take M5x8,
  // M5x10 and M5x12 screws respectively. The
  // panel's inner face sits on the extrusion face plus the gasket, the head seats
  // on the stack's outer face, and the T-nut - in the slot - never moves. So the
  // tip must reach the SAME depth on every stack: the screw grew by exactly what
  // the stack did.
  {
    const STACKS: [import('./frame-model.js').PanelThickness,import('./frame-model.js').GasketThickness,Parameters<typeof panelScrewTipMm>[0]][]=[[3,0,'M5x8 BHCS'],[3,2,'M5x10 BHCS'],[5,0,'M5x10 BHCS'],[5,2,'M5x12 BHCS']];
    eq(STACKS.map(([p,g,screw])=>panelScrewTipMm(screw,p+g)),[-5,-5,-5,-5],'the tip is 5 mm into the slot on every stack');
    eq(panelScrewMatrix('M5x8 BHCS',3),PANEL_FASTENER.screw,'the 3 mm stack\'s screw IS the CAD\'s one constant');
    eq(STACKS.map(([p,g,screw])=>round3(at(panelScrewMatrix(screw,p+g),14)+PANEL_SCREW_SEAT_MM[screw])),[3,5,5,7],'and every head seats on the stack\'s outer face');
    // The seat table is the meshes', not a catalogue's: head top minus 2.75.
    Object.entries(PANEL_SCREW_SEAT_MM).forEach(([screw,seat])=>eq(round3(must(lookup(HARDWARE_PART_BOX_MM,screw),`the ${screw} body box`)[1][2]-seat),2.75,`${screw}: the button head is 2.75 tall above its seat`));
    eq((['M5x8 BHCS','M5x10 BHCS','M5x12 BHCS'] satisfies PanelScrew[]).map(screw=>round3(PANEL_SCREW_SEAT_MM[screw]-HARDWARE_PART_BOX_MM[screw][0][2])),[8,10,12],'and 8, 10 and 12 below it');
    const reference=frameHardware(build());
    const nutsOf=(list:readonly HardwareInstance[])=>list.filter(item=>item.part==='T-nut M5').map(item=>item.owner+'@'+item.matrix.join(',')).sort();
    STACKS.forEach(([panelThickness,gasket,screw])=>{
      const label=`${panelThickness} + ${gasket} mm`;
      const model=build({panelThickness,gasket}), places=framePlacements(model), instances=frameHardware(model,places);
      eq(nutsOf(instances),nutsOf(reference),`${label}: every T-nut exactly where the 3 mm frame has it`);
      const panelScrews=instances.filter(item=>item.owner.startsWith('panel-')&&item.part!=='T-nut M5');
      eq([...new Set(panelScrews.map(item=>item.part))],[screw],`${label}: every panel screw is the ${screw}, the top panel's end sites included`);
      eq(panelScrews.length,76,`${label}: one per hole`);
      // Carried out into the frame: the tip lies 5 mm behind the extrusion face,
      // and the plate's outer face is where the head seats.
      model.panels.forEach(panel=>{
        const plate=must(places.find(item=>item.kind==='panel'&&item.role===panel.role),`${label}: the ${panel.role} plate`);
        const w:Vec3=[at(plate.matrix,8),at(plate.matrix,9),at(plate.matrix,10)];
        const outer=vec(axis=>at(plate.matrix,12+axis)+w[axis]*panel.thicknessMm);
        const face=vec(axis=>at(plate.matrix,12+axis)-w[axis]*gasket);
        panelScrews.filter(item=>item.owner.startsWith('panel-'+panel.role+'|')).forEach(item=>{
          const axisOf=(z:number)=>vec(row=>at(item.matrix,8+row)*z+at(item.matrix,12+row));
          const seat=axisOf(PANEL_SCREW_SEAT_MM[screw]), tip=axisOf(HARDWARE_PART_BOX_MM[screw][0][2]);
          const along=(point:Vec3,origin:Vec3)=>round3(AXES.reduce<number>((sum,axis)=>sum+(point[axis]-origin[axis])*w[axis],0));
          assert.ok(along(seat,outer)===0&&along(tip,face)===-5,`${label} ${item.owner}: seat ${along(seat,outer)} off the outer face, tip ${along(tip,face)} from the extrusion face`);
        });
      });
      // The panel's container stays on the extrusion face whatever the stack.
      frameHardwareContainers(model,places).filter(item=>item.container==='panel').forEach(item=>{
        const home=must(frameHardwareContainers(build()).find(other=>other.role===item.role),`the home ${item.role} container`);
        ok(apart(item.matrix,home.matrix)<=TOLERANCE_MM,`${label}: the ${item.role} container is still the extrusion face`);
      });
    });
    // The spacing moves sites, and every site keeps its screw and T-nut.
    const tight=build({spacing:'tight',panelThickness:5,gasket:2}), counts=hardwareCounts(frameHardware(tight));
    eq([counts['M5x8 BHCS'],counts['M5x10 BHCS'],counts['M5x12 BHCS'],counts['T-nut M5']],[0,36,112,144],'tight on a 7 mm stack: 112 M5x12, the brackets\' 36 M5x10, 108 + 36 T-nuts');
    eq(counts['M5x12 BHCS'],frameFastenerCounts(tight,'total')['M5x12 BHCS'],'and the model counts the same');
  }
});

test('a flush door and the four front corners, measured',()=>{
  {
    const partBox=(part:HardwarePart,matrix:readonly number[]):PlacementBox=>{
      const [lo,hi]=HARDWARE_PART_BOX_MM[part];
      const min:Vec3=[Infinity,Infinity,Infinity], max:Vec3=[-Infinity,-Infinity,-Infinity];
      for(const x of [lo[0],hi[0]]) for(const y of [lo[1],hi[1]]) for(const z of [lo[2],hi[2]]) for(const row of AXES){
        const value=at(matrix,row)*x+at(matrix,4+row)*y+at(matrix,8+row)*z+at(matrix,12+row);
        if(value<min[row]) min[row]=value;
        if(value>max[row]) max[row]=value;
      }
      return {min,max};
    };
    const meets=(a:PlacementBox,b:PlacementBox)=>AXES.every(axis=>a.min[axis]<b.max[axis]-1e-6&&b.min[axis]<a.max[axis]-1e-6);
    const doorBoxes=(places:readonly FramePlacement[])=>places.filter(item=>item.kind==='door-member'||item.kind==='door-panel');
    const hitting=(type:HardwarePart,corners:readonly HardwareContainerPlacement[],parts:readonly FramePlacement[])=>corners.filter(corner=>parts.some(part=>meets(partBox(type,corner.matrix),part.bbox))).map(corner=>corner.pos).sort();
    const FRONT=['bottom-front-left-along-x','bottom-front-right-along-x','top-front-left-along-x','top-front-right-along-x'];
    const SIZES:Vec3[]=[[150,150,150],[250,250,250],[300,400,300],[600,600,600]];
    const FLUSH:DoorStyle[]=['flush-1515','flush-2020'];
    const wide=FRAME_TIERS.filter(tier=>at(buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier}).brackets,0).type==='corner-double');
    eq(wide,['2040-4040','2040-4040 rounded','4040','4040 rounded'],'the four rows that carry the double-width bracket');
    let gap=Infinity;
    FRAME_FAMILIES.forEach(family=>wide.forEach(tier=>FLUSH.forEach(door=>SIZES.forEach(([x,y,z])=>{
      const label=`${family} ${tier} ${door} ${x}x${y}x${z}`;
      const model=build({family,tier,door,build_x:x,build_y:y,build_z:z});
      const places=framePlacements(model), parts=doorBoxes(places);
      const corners=frameHardwareContainers(model,places).filter(item=>item.role==='bracket-corner');
      eq(hitting('corner-double',corners,parts),FRONT,`${label}: the double-width bracket meets the door at the four front along-x corners, and only there`);
      eq(corners.filter(item=>FRONT.includes(item.pos)).map(item=>item.container),['corner-single','corner-single','corner-single','corner-single'],`${label}: those four are placed as the single-width part`);
      eq(corners.filter(item=>!FRONT.includes(item.pos)).every(item=>item.container==='corner-double'),true,`${label}: the other twelve are untouched`);
      eq(corners.filter(corner=>parts.some(part=>meets(partBox(partOf(corner.container),corner.matrix),part.bbox))).map(corner=>corner.pos),[],
        `${label}: no corner bracket body meets a door member or the door panel`);
      corners.filter(item=>FRONT.includes(item.pos)).forEach(corner=>{
        const box=partBox('corner-single',corner.matrix);
        parts.forEach(part=>{ gap=Math.min(gap,box.min[1]-part.bbox.max[1]); });
      });
    }))));
    eq(Math.round(gap*1e3)/1e3,3,'and the tightest clearance a swapped bracket keeps - the 2020 flush door, which takes the band\'s outer 20 of 40 - is 3 mm');
    wide.forEach(tier=>{
      const model=build({tier,door:'overlap'});
      const places=framePlacements(model), parts=doorBoxes(places);
      const corners=frameHardwareContainers(model,places).filter(item=>item.role==='bracket-corner');
      eq(hitting('corner-double',corners,parts),[],`${tier} / overlap: the double-width bracket clears it`);
      eq(corners.every(item=>item.container==='corner-double'),true,`${tier} / overlap: so nothing is swapped`);
    });
    FLUSH.forEach(door=>{
      const model=build({tier:'2020',door});
      const places=framePlacements(model);
      const corners=frameHardwareContainers(model,places).filter(item=>item.role==='bracket-corner');
      eq(corners.every(item=>item.container==='corner-single'),true,`2020 / ${door}: nothing to swap`);
      eq(hitting('corner-single',corners,doorBoxes(places)),FRONT,`2020 / ${door}: and the single-width bracket meets the door there anyway - the build the tree does not offer`);
    });
  }
});

test('growth: a bigger build adds sites, and every site has its fastener',()=>{
  // ── growth: a bigger build adds sites, and every site has its fastener ───────
  {
    const small=build(), big=build({build_x:400,build_y:300,build_z:350,tier:'2040-4040'});
    const sites=(model:FrameModel)=>model.panels.reduce((sum,panel)=>sum+panel.holes.length,0);
    ok(sites(big)>sites(small),'a bigger build has more hole sites');
    const instances=frameHardware(big);
    big.panels.forEach(panel=>{
      const plate=must(framePlacements(big).find(item=>item.kind==='panel'&&item.role===panel.role),`the ${panel.role} plate`);
      panel.holes.forEach((hole,index)=>{
        const owner=`panel-${panel.role}|hole ${index+1}`, mine=instances.filter(item=>item.owner===owner);
        eq(mine.map(item=>item.part),hole.site==='slot'?['M5x8 BHCS','T-nut M5']:['M5x8 BHCS'],`${owner}: its fastener${hole.site==='slot'?'s':''}`);
        // The screw stands ON its hole: the hole centre, carried out through the plate's placement.
        const m=plate.matrix, centre=vec(row=>at(m,row)*hole.u+at(m,4+row)*hole.v+at(m,8+row)*at(PANEL_FASTENER.screw,14)+at(m,12+row));
        ok(apart(at(mine,0).matrix.slice(12,15),centre)<=TOLERANCE_MM,`${owner}: the screw is on the hole`);
        // ...and the T-nut's threaded hole is under it: its body centre lies within
        // a T-nut's own length of the screw axis, in the slot behind the plate.
        const nut=mine[1];
        if(nut){
          const body=hardwareBodyCentre('T-nut M5',nut.matrix);
          ok(Math.hypot(body[0]-centre[0],body[1]-centre[1],body[2]-centre[2])<8,`${owner}: the T-nut is under its screw`);
        }
      });
    });
    // The bed-support cubes follow the constant 150 mm centres, not build_x.
    const flBig=build({family:'FL',build_x:400,build_y:300});
    const cubes=frameHardwareContainers(flBig).filter(item=>item.role==='bed-support-corner');
    eq(cubes.map(item=>[item.pos,at(item.matrix,12),at(item.matrix,13)]).sort(),
      [['front-left',-65,-210],['front-right',85,-210],['rear-left',-85,210],['rear-right',65,210]],
      'a wider FL build keeps its cubes on the +-75 supports and moves them only with h_len_y');
  }
});

test('the tables agree with each other',()=>{
  // ── the tables agree with each other ─────────────────────────────────────────
  eq(Object.keys(HARDWARE_PART_BOX_MM).sort(),[...HARDWARE_PARTS].sort(),'a body box for every part');
  eq(Object.keys(HARDWARE_APPEARANCE).sort(),[...HARDWARE_PARTS].sort(),'an appearance for every part');
  ok(rigid(PANEL_FASTENER.screw)&&rigid(PANEL_FASTENER.tNutAlongU)&&rigid(PANEL_FASTENER.tNutAlongV),'the three panel offsets are rigid');
  Object.values(HARDWARE_CONTAINERS).forEach(children=>children.forEach(child=>ok(rigid(child.matrix),`container child ${child.part} is rigid`)));
});

test('full cover: every T-nut still lies ALONG its own slot',()=>{
  // ── full cover: every T-nut still lies ALONG its own slot ────────────────────
  // Full cover puts the screws in a zigzag pattern. A
  // zigzag puts half of a column's holes on the member's outer slot line and half
  // on its inner one, so "the outermost |u| is the column" stopped being true -
  // and a T-nut turned across its slot instead of along it cannot be fitted at
  // all. The panel's own margin says where the column lines are, and this checks
  // the result physically: a T-nut is 13 mm long in its own z, and that length
  // has to run the way the slot behind it runs.
  {
    const buildAt=(extra: Partial<import('./frame-model.js').FrameInput> & Pick<import('./frame-model.js').FrameInput,'tier'>)=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,...extra});
    const axis=(matrix:readonly number[],column:number)=>vec(row=>Math.round(at(matrix,column*4+row)*1e6)/1e6);
    const along=(matrix:readonly number[])=>{
      const [x,y]=axis(matrix,2);
      return Math.abs(x)>0.5?'u':Math.abs(y)>0.5?'v':'?';
    };
    // The T-nut's own longest dimension is the one that lies in the slot.
    {
      const [min,max]=HARDWARE_PART_BOX_MM['T-nut M5'];
      const spans=AXES.map(i=>max[i]-min[i]);
      eq(spans.indexOf(Math.max(...spans)),2,'a T-nut is longest in its own z - the length that lies in the slot');
      eq(along(PANEL_FASTENER.tNutAlongU),'u','so tNutAlongU lays that length along the panel\'s u');
      eq(along(PANEL_FASTENER.tNutAlongV),'v','and tNutAlongV along its v');
    }
    let turned=0;
    FRAME_FAMILIES.forEach(family=>FRAME_TIERS.forEach(tier=>(['standard','full'] as const).forEach(coverage=>(['standard','tight'] as const).forEach(spacing=>{
      const model=buildAt({family,tier,coverage,spacing});
      const label=`${family} ${tier} ${coverage} ${spacing}`;
      framePlacements(model).filter(item=>item.kind==='panel').forEach(plate=>{
        const item=must(model.panels.find(panel=>panel.role===plate.role),`${label}: the ${plate.role} panel`);
        const columns=panelColumnsMm(must(plate.panel,`${label}: the ${plate.role} plate`));
        eq(columns,panelHoleLines(item.marginUMm).map(line=>item.widthMm/2-line),
          `${label} ${plate.role}: the column lines are the panel's own, one per slot line on that edge`);
        const local=panelFastenersLocal(item.holes,model.params.panelScrew,model.params.stack,columns);
        const nuts=local.filter(entry=>entry.part==='T-nut M5');
        eq(nuts.length,item.holes.filter(hole=>hole.site==='slot').length,`${label} ${plate.role}: one T-nut per slot site`);
        nuts.forEach(entry=>{
          const hole=at(item.holes,entry.hole-1);
          // A hole within the panel's u margin of a u edge is a VERTICAL's, and a
          // vertical's slot runs up the panel; everything else is a ring's or the
          // gantry member's, and those run across it.
          const onColumn=item.widthMm/2-Math.abs(hole.u)<=item.marginUMm+1e-9;
          eq(along(entry.matrix),onColumn?'v':'u',
            `${label} ${plate.role}: the T-nut at (${hole.u}, ${hole.v}) lies along its own slot`);
          turned++;
        });
        // WITHOUT the panel's lines, the old single-column reading gets a
        // full-cover panel wrong - which is why they are passed in.
        const guessed=panelFastenersLocal(item.holes,model.params.panelScrew,model.params.stack);
        const differs=guessed.some((entry,index)=>entry.matrix.join(',')!==at(local,index).matrix.join(','));
        eq(differs,coverage==='full'&&columns.length>1,
          `${label} ${plate.role}: ${coverage==='full'&&columns.length>1?'the inner line needs the panel\'s own columns to be turned right':'one column is all there is, so the two readings agree'}`);
      });
    }))));
    ok(turned>3000,`every T-nut of every family, tier, coverage and spacing was checked against its slot (${turned})`);
    // And the whole frame's hardware, placed: counts, rigidity and no two in one place.
    (['standard','full'] as const).forEach(coverage=>FRAME_TIERS.forEach(tier=>{
      const model=buildAt({tier,coverage});
      const instances=frameHardware(model), counts=hardwareCounts(instances), total=frameFastenerCounts(model,'total');
      const label=`FI ${tier} ${coverage}`;
      eq([counts['M5x8 BHCS'],counts['T-nut M5']],[total['M5x8 BHCS'],total['T-nut M5']],`${label}: the placed hardware is the counted hardware`);
      eq(new Set(instances.map(entry=>entry.part+'@'+entry.matrix.join(','))).size,instances.length,`${label}: no two instances coincide`);
    }));
    eq(hardwareCounts(frameHardware(buildAt({tier:'4040',coverage:'full'}))),hardwareCounts(frameHardware(buildAt({tier:'4040'}))),
      'a full-cover 4040 frame carries exactly the hardware the standard one does - the zigzag moves screws, it does not add them');
  }
});

test('the rails\' own M3s',()=>{
  // ── the rails' own M3s ───────────────────────────────────────────────────────
  // Every screw on a real hole, every nut in the slot behind it, and no rail body
  // standing where a bracket does. The hole test is run the LONG way round -
  // each fastener's world origin carried BACK into the rail's own frame through
  // the inverse of the rail's matrix - so it is not the placement code checked
  // against itself.
  {
    const railLocal=(rail:FramePlacement,world:Vec3)=>{
      const m=rail.matrix, d:Vec3=[world[0]-at(m,12),world[1]-at(m,13),world[2]-at(m,14)];
      // A rigid matrix's inverse rotation is its transpose: local = R^T (world - t).
      return vec(column=>round3(d[0]*at(m,column*4)+d[1]*at(m,column*4+1)+d[2]*at(m,column*4+2)));
    };
    // A part's own box carried through a matrix. Every matrix here turns an axis
    // onto an axis, so the eight corners' extremes ARE the axis-aligned box.
    const worldBox=(part:HardwarePart,matrix:readonly number[]):PlacementBox=>{
      const [min,max]=HARDWARE_PART_BOX_MM[part];
      const lows:Vec3=[Infinity,Infinity,Infinity], highs:Vec3=[-Infinity,-Infinity,-Infinity];
      for(const x of [min[0],max[0]]) for(const y of [min[1],max[1]]) for(const z of [min[2],max[2]]){
        for(const row of AXES){
          const value=at(matrix,row)*x+at(matrix,4+row)*y+at(matrix,8+row)*z+at(matrix,12+row);
          if(value<lows[row]) lows[row]=value;
          if(value>highs[row]) highs[row]=value;
        }
      }
      return {min:lows,max:highs};
    };
    const overlaps=(a:PlacementBox,b:PlacementBox)=>AXES.every(axis=>Math.min(a.max[axis],b.max[axis])-Math.max(a.min[axis],b.min[axis])>1e-6);

    let seated=0, checkedRails=0;
    FRAME_FAMILIES.forEach(family=>FRAME_TIERS.forEach(tier=>([[250,250,250],[400,300,350]] satisfies Vec3[]).forEach(([build_x,build_y,build_z])=>{
      const model=buildFrameModel({build_x,build_y,build_z,top_hat_extra:0,tier,family,door:'overlap'});
      const placements=framePlacements(model);
      const instances=frameHardware(model,placements);
      const label=`${family} ${tier} at ${build_x}x${build_y}x${build_z}`;
      const railPlacements=placements.filter(item=>item.kind==='rail');
      eq(railPlacements.length,family==='FI'?2:6,`${label}: ${family==='FI'?'two':'six'} rails placed`);

      // COUNTS: one M3x8 and one M3 T-nut per hole, on every rail, and the model's
      // own totals say the same.
      const holes=railPlacements.reduce((sum,item)=>sum+must(item.rail,`${label}: the ${item.role} ${item.pos} rail`).holes.length,0);
      const counts=hardwareCounts(instances);
      eq([counts['M3x8 SHCS'],counts['T-nut M3']],[holes,holes],`${label}: one screw and one nut per hole (${holes})`);
      eq([model.railFasteners['M3x8 SHCS'],model.railFasteners['T-nut M3']],[holes,holes],`${label}: and the model counts the same`);
      // The M5s are untouched by any of it.
      const total=frameFastenerCounts(model,'total');
      eq([counts['M5x8 BHCS'],counts['T-nut M5']-(model.bedSupports?model.bedSupports.fasteners['T-nut M5']:0)],
        [total['M5x8 BHCS'],total['T-nut M5']],`${label}: the M3s changed no M5 count`);

      railPlacements.forEach(rail=>{
        checkedRails++;
        const ref=must(rail.rail,`${label}: the ${rail.role} ${rail.pos} rail`);
        const seat=ref.heightMm/2-ref.counterboreDepthMm;
        const owner=`rail-${rail.role}|${rail.pos} hole `;
        const mine=instances.filter(item=>item.owner.startsWith(owner));
        eq(mine.length,ref.holes.length*2,`${label} ${rail.role} ${rail.pos}: a screw and a nut for every hole and nothing else`);
        mine.forEach(item=>{
          ok(rigid(item.matrix),`${label} ${rail.role} ${rail.pos}: the ${item.part} transform is a proper rotation`);
          const local=railLocal(rail,[at(item.matrix,12),at(item.matrix,13),at(item.matrix,14)]);
          const index=Number(item.owner.slice(owner.length))-1;
          const hole=ref.holes[index];
          ok(hole!==undefined,`${label} ${rail.role} ${rail.pos}: ${item.part} ${index+1} names a hole the rail has`);
          if(hole===undefined) return;
          if(item.part==='M3x8 SHCS'){
            eq(local,[0,round3(seat),round3(hole)],`${label} ${rail.role} ${rail.pos}: screw ${index+1} seats on the counterbore floor, on the hole's centreline`);
          }else{
            eq([local[0],local[2]],[2.517,round3(hole+8.5)],`${label} ${rail.role} ${rail.pos}: nut ${index+1} lies along the rail from its own hole`);
            // The shoulder rests on the slot lip, 2 mm under the mounting face.
            eq(round3(local[1]-2.05235),round3(-ref.heightMm/2-2),`${label} ${rail.role} ${rail.pos}: nut ${index+1} shoulders on the slot lip`);
          }
          seated++;
        });
        // PHYSICALLY: the head sinks under the running surface, the shank reaches
        // past the mounting face, and the nut's body is entirely on the far side
        // of that face - inside the extrusion, where the slot is.
        const screw=must(mine.find(item=>item.part==='M3x8 SHCS'),`${label} ${rail.role} ${rail.pos}: the M3x8`), nut=must(mine.find(item=>item.part==='T-nut M3'),`${label} ${rail.role} ${rail.pos}: the M3 T-nut`);
        const top=ref.heightMm/2, bottom=-top;
        const headTop=railLocal(rail,hardwareBodyCentre('M3x8 SHCS',screw.matrix))[1];
        ok(headTop<top,`${label} ${rail.role} ${rail.pos}: the screw's body sits under the running surface`);
        const nutCentre=railLocal(rail,hardwareBodyCentre('T-nut M3',nut.matrix))[1];
        ok(nutCentre<bottom,`${label} ${rail.role} ${rail.pos}: the nut's body is past the mounting face, in the slot`);

        // NO RAIL BODY IN A MEMBER OR A BRACKET. The bottom along-y brackets are
        // the four that were taken off the flying rows for exactly this
        // reason, and with them gone nothing is left standing in a rail.
        placements.filter(item=>item.kind==='member').forEach(member=>{
          ok(!overlaps(rail.bbox,member.bbox),`${label}: the ${rail.role} ${rail.pos} runs into no member (${member.role} ${member.pos})`);
        });
        // A panel and a rail are placed containers with no instanced body of their
        // own, so only the bracket containers have a part box to clash against.
        frameHardwareContainers(model,placements).filter((item):item is HardwareContainerPlacement&{container:HardwareContainer}=>item.container!=='panel'&&item.container!=='rail').forEach(item=>{
          ok(!overlaps(rail.bbox,worldBox(item.container,item.matrix)),
            `${label}: the ${rail.role} ${rail.pos} runs into no ${item.container} at ${item.role} ${item.pos}`);
        });
      });

      // TWELVE ON A FLYING FRAME, and it is the BOTTOM ALONG-Y four that are gone.
      const corners=frameHardwareContainers(model,placements).filter(item=>item.role==='bracket-corner');
      eq(corners.length,family==='FI'?16:12,`${label}: ${family==='FI'?'sixteen':'twelve'} corner brackets`);
      const bottomAlongY=corners.filter(item=>item.pos.startsWith('bottom-')&&item.pos.endsWith('-along-y'));
      eq(bottomAlongY.length,family==='FI'?4:0,`${label}: ${family==='FI'?'all four bottom along-y brackets are there':'and the four missing ones are the bottom along-y ones'}`);
      eq(corners.filter(item=>item.pos.startsWith('bottom-')&&item.pos.endsWith('-along-x')).length,4,`${label}: the four bottom along-x brackets stay either way`);
      eq(corners.filter(item=>item.pos.startsWith('top-')).length,8,`${label}: and all eight top ones`);
    })));
    ok(seated>1000,`every rail fastener of every family, tier and build was carried back into its rail's own frame (${seated} over ${checkedRails} rails)`);

    // PROOF THAT THE REMOVAL WAS NEEDED, not taken on trust: put the four back and
    // they land in the rails. This is the clash the CAD's own interference check
    // found, reproduced from the laws rather than quoted.
    {
      const model=buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',family:'FL',door:'overlap'});
      const placements=framePlacements(model);
      const hx=model.params.h_len_x/2, hy=model.params.h_len_y/2;
      // The law's own origin for a bottom along-y bracket at each corner, rebuilt
      // here: 3 mm out past the inner face plane, legs inward and upward.
      let hits=0;
      ([[-1,-1],[1,-1],[-1,1],[1,1]] satisfies [number,number][]).forEach(([sx,sy])=>{
        const x:Vec3=[sx,0,0], legA:Vec3=[0,-sy,0], legB:Vec3=[0,0,1];
        const w=[legA[1]*legB[2]-legA[2]*legB[1],legA[2]*legB[0]-legA[0]*legB[2],legA[0]*legB[1]-legA[1]*legB[0]];
        const same=w[0]===x[0]&&w[1]===x[1]&&w[2]===x[2];
        const [u,v]:[Vec3,Vec3]=same?[legA,legB]:[legB,legA];
        const matrix=[x[0],x[1],x[2],0,u[0],u[1],u[2],0,v[0],v[1],v[2],0,sx*(hx+3),sy*hy,model.params.z_bot_inner,1];
        const box=worldBox('corner-single',matrix);
        placements.filter(item=>item.kind==='rail'&&item.role==='z-rail').forEach(rail=>{ if(overlaps(rail.bbox,box)) hits++; });
      });
      eq(hits,4,'put the four bottom along-y brackets back on a flying frame and each one lands in a Z rail - which is why they came off');
    }
  }
});
