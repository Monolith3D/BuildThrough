import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { slotM5Bhcs } from './slot-fastener.js';
import {
  CORNER_BRACKET_CHOICES,
  DEFAULT_CORNER_BRACKETS,
  DEFAULT_FRAME_CATALOG,
  DEFAULT_FRAME_RULES,
  DEFAULT_PANEL_COVERAGE,
  DOOR_STYLES,
  FRAME_CATALOG_FORMAT,
  FRAME_FAMILIES,
  FRAME_TIERS,
  GASKET_THICKNESSES,
  PANEL_COVERAGES,
  PANEL_THICKNESSES,
  SCREW_SPACINGS,
  buildFrameModel,
  doorRowName,
  extrusionPartName,
  frameBottomAlongYBrackets,
  frameCornerBracketCount,
  frameFastenerCounts,
  frameParams,
  frameRowName,
  isFrameCatalog,
  railHoles,
  railPartName,
  railProfiles,
  panelHoleGrid,
  panelHoleLines,
  panelMargin,
  setFrameCatalog,
  zigzagLine,
} from './frame-model.js';
import type {
  CornerBracketChoice, DoorStyle, ExtrusionProfile, FrameFamily, FrameFasteners, FrameInput, FrameMember, FrameModel, FramePanel, FrameTier,
  GasketThickness, MemberRole, PanelCoverage, PanelHole, PanelRole, PanelScrew, PanelThickness, ScrewSpacing,
} from './frame-model.js';
import { sectionLoops } from './frame-geometry.js';
import type { LoopPoint, SectionLoop, SectionProfile } from './frame-geometry.js';
import { at, must } from './checked.js';

function eq(actual:unknown,expected:unknown,label?: string){
  assert.equal(JSON.stringify(actual),JSON.stringify(expected),label);
}
function ok(value:unknown,label:string){ eq(!!value,true,label); }
function near(actual:number,expected:number,tolerance:number,label:string){
  assert.ok(Math.abs(actual-expected)<=tolerance,label);
}
const round4=(value:number)=>Math.round(value*1e4)/1e4;

const at250=(tier:FrameTier)=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier});
const panelOf=(model:FrameModel,role:PanelRole)=>must(model.panels.find(item=>item.role===role),`the ${role} panel`);
const memberOf=(model:FrameModel,role:MemberRole)=>must(model.members.find(item=>item.role===role),`the ${role} member`);
const doorOf=(model:FrameModel)=>must(model.door,`the ${model.params.rowName} door`);
const screws=(item:FramePanel)=>item.holes.length;
const nuts=(item:FramePanel)=>item.holes.filter(hole=>hole.site==='slot').length;

test('frame catalog validation and custom catalog switching',()=>{
  assert.equal(isFrameCatalog(DEFAULT_FRAME_CATALOG),true);
  assert.equal(isFrameCatalog(null),false);
  assert.equal(isFrameCatalog({format:'wrong'}),false);
  const custom={
    ...DEFAULT_FRAME_CATALOG,
    format:FRAME_CATALOG_FORMAT,
    extrusions:{
      ...DEFAULT_FRAME_CATALOG.extrusions,
      series:{black:'ACME-B',natural:'ACME-N'},
      smallSeries:'ACME-S',
      smallFinishNote:' (natural only)',
    },
    rails:{
      ...DEFAULT_FRAME_CATALOG.rails,
      yProfile:'R9',zProfile:'R9',xProfile:'R12',
      profileFiles:{R9:'R9',R12:'R12'},
      sections:{
        R9:must(DEFAULT_FRAME_CATALOG.rails.sections['rail-9'],'rail-9'),
        R12:must(DEFAULT_FRAME_CATALOG.rails.sections['rail-12'],'rail-12'),
      },
    },
    hardware:{'corner-single':'BRK-1','corner-double':'BRK-2','corner-cube':'CUBE-90'},
  };
  assert.equal(isFrameCatalog(custom),true);
  setFrameCatalog(custom);
  try{
    const m=at250('2020');
    eq(memberOf(m,'vertical').partName,'ACME-B-2020-500','custom black series');
    eq(extrusionPartName('1515',335,'black'),'ACME-S-1515-335 (natural only)','custom small series note');
    eq(extrusionPartName('1515',335,'natural'),'ACME-S-1515-335','custom small series natural');
    eq(m.bom.filter(r=>r.kind==='bracket').map(r=>[r.name,r.quantity]),[['BRK-1',18]],'custom bracket label');
    eq(m.bom.filter(r=>r.kind==='rail').map(r=>[r.name,r.quantity]),[['R9 rail - 300mm',2]],'custom rail profile');
  }finally{
    setFrameCatalog(null);
  }
  eq(extrusionPartName('2020',500),'EXT-B-2020-500','restored neutral catalog');
});

const params250=frameParams({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020'});
test('derived parameters at the reference 250 size',()=>{
  eq(params250.h_len_x,370,'h_len_x = build_x + 120');
  eq(params250.h_len_y,370,'h_len_y = build_y + 120');
  eq(params250.clear_under,330,'clear_under = build_z + z_offset');
  eq(params250.top_hat,110,'top_hat = top_hat_stock + top_hat_extra');
  eq(params250.frame_h,500,'frame_h = 20 + top_hat + clear_under + 2 * band_h');
  eq(params250.z_bot_inner,-340,'z_bot_inner = -10 - clear_under');
  eq(params250.z_top_inner,120,'z_top_inner = 10 + top_hat');
  eq(params250.vert_zc,-110,'vert_zc = ( z_bot_inner + z_top_inner ) / 2');
  eq(params250.gantry_row_v,110,'gantry_row_v = -vert_zc');
});

const base=at250('2020');
test('fixture: the reference FI 250',()=>{
eq(memberOf(base,'vertical').lengthMm,500,'verticals are 500 long');
eq(memberOf(base,'vertical').partName,'EXT-B-2020-500','verticals carry the neutral designation');
(['bottom-x','bottom-y','top-x','top-y','gantry-y'] satisfies MemberRole[]).forEach(role=>{
  eq(memberOf(base,role).lengthMm,370,`${role} horizontals are 370 long`);
});
eq(base.members.filter(item=>!item.role.startsWith('door-')&&item.role!=='rear'&&item.role!=='rear-middle-vertical')
  .reduce((sum,item)=>sum+item.count,0),14,'the frame proper is 14 members');
eq(memberOf(base,'rear').partName,'EXT-B-2020-240','the FI rear extrusion is the 240');
eq(memberOf(base,'rear-middle-vertical').partName,'EXT-B-2020-330','the rear middle vertical is the 330 (= clear_under)');
eq([memberOf(base,'door-vertical').partName,memberOf(base,'door-horizontal').partName],
  ['EXT-B-2020-500','EXT-B-2020-370'],'the 2020 door mirrors the frame front face');

const side=panelOf(base,'side-left'), back=panelOf(base,'back'), top=panelOf(base,'top');
eq([side.widthMm,side.heightMm],[410,500],'side panel is 410 x 500');
eq([back.widthMm,back.heightMm],[410,500],'back panel is 410 x 500');
eq([top.widthMm,top.heightMm],[410,410],'top panel is 410 x 410');
eq([side.thicknessMm,side.cornerRadiusMm,side.holeDiaMm],[3,3,5.5],'panels are 3 mm, 3 mm fillet, 5.5 mm holes');
eq([screws(back),nuts(back)],[18,18],'back panel: 18 holes, 18 screws, 18 T-nuts');
eq([screws(side),nuts(side)],[21,21],'side panel: 21 screws, 21 T-nuts (18 perimeter + 5 gantry row - 2 dropped)');
eq([screws(top),nuts(top)],[16,12],'top panel: 16 screws, 12 T-nuts');
eq(top.holes.filter(hole=>hole.site==='end').length,4,'the top panel end sites are its four corners');
eq([side,back].every(item=>item.holes.every(hole=>hole.site==='slot')),true,'wall panels are all slot sites');
// The exact hole ordinates the session measured off the model.
eq(back.holes.filter(hole=>hole.v===-240).map(hole=>hole.u),[-195,-97.5,0,97.5,195],'bottom edge holes sit at +-195 / +-97.5 / 0');
eq([...new Set<number>(back.holes.map(hole=>hole.v))].sort((a,b)=>a-b),[-240,-144,-48,48,144,240],'edge columns run +-240 / +-144 / +-48');
eq(side.holes.filter(hole=>hole.v===110).map(hole=>hole.u),[-97.5,0,97.5],'the gantry row keeps only its three middle holes');
});

// ── fixture: whole-frame totals, four panels and sixteen corner brackets ──
test('fixture: whole-frame totals, four panels and sixteen corner brackets',()=>{
eq(frameFastenerCounts(base,'core'),{'M5x8 BHCS':76,'M5x10 BHCS':32,'T-nut M5':104},'2020 tier core totals');
eq(frameFastenerCounts(at250('2040-4040'),'core'),{'M5x8 BHCS':76,'M5x10 BHCS':64,'T-nut M5':136},'2040-4040 tier core totals');
eq(frameFastenerCounts(at250('4040'),'core'),{'M5x8 BHCS':76,'M5x10 BHCS':64,'T-nut M5':136},'4040 tier core totals');
// Later additions are counted separately so the fixture above stays exact.
eq(frameFastenerCounts(base,'added'),{'M5x8 BHCS':0,'M5x10 BHCS':4,'T-nut M5':4},'the two rear braces are the only addition (the door has no fasteners yet)');
eq(base.fasteners,{'M5x8 BHCS':76,'M5x10 BHCS':36,'T-nut M5':108},'the model total is core plus additions');
eq(must(base.bom.find(row=>row.name==='EXT-B-2020-370'),'the EXT-B-2020-370 BOM row').quantity,12,'door and frame 370s merge into one BOM row');
eq(must(base.bom.find(row=>row.name==='Side panel'),'the Side panel BOM row').quantity,2,'two side panels, one row');
eq(base.brackets.map(item=>[item.role,item.type,item.count,item.screwsEach]),[['corner','corner-single',16,2],['rear-brace','corner-single',2,2]],'brackets stay separated by role');
eq(base.bom.filter(row=>row.kind==='bracket').map(row=>[row.name,row.quantity]),[['corner-single',18]],'but the BOM buys one line of 18 on the 2020 tier');
eq(at250('4040').bom.filter(row=>row.kind==='bracket').map(row=>[row.name,row.quantity]),[['corner-double',16],['corner-single',2]],'the 40 mm tiers swap the corner bracket only');
});

test('the corner brackets are a choice',()=>{
const bare=(tier:FrameTier)=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier,brackets:'none'});
const bare2020=bare('2020');
eq(bare2020.brackets.map(item=>[item.role,item.type,item.count]),[['rear-brace','corner-single',2]],'the rear braces are not corner brackets and stay');
eq(bare2020.fasteners,{'M5x8 BHCS':76,'M5x10 BHCS':4,'T-nut M5':76},'FI 2020 without them: the panels\' own 76 screws, the braces\' 4, and 72 + 4 T-nuts');
eq(frameFastenerCounts(bare2020,'core'),{'M5x8 BHCS':76,'M5x10 BHCS':0,'T-nut M5':72},'a scope is a filter over what the frame HAS: core is the four panels alone');
eq(frameFastenerCounts(bare2020,'added'),frameFastenerCounts(base,'added'),'and the braces are the addition they always were');
eq(bare2020.bom.filter(row=>row.kind==='bracket').map(row=>[row.name,row.quantity]),[['corner-single',2]],'the BOM buys the two braces and no more');
eq(bare('4040').bom.filter(row=>row.name==='corner-double'),[],'and a 40 mm tier buys no double corner bracket at all');
eq(bare2020.panels.map(item=>item.holes.length),base.panels.map(item=>item.holes.length),'no panel, member or hole moves for it');
eq(bare2020.members,base.members);
{
  const flying=(brackets:CornerBracketChoice)=>buildFrameModel({family:'FL',tier:'2020',build_x:250,build_y:250,build_z:250,top_hat_extra:0,brackets});
  const flBare=flying('none');
  eq(flBare.brackets,[],'an FL frame without corner brackets carries none of the corner kind...');
  eq(must(flBare.bedSupports,'the bare FL bed supports').fasteners,must(flying('corner').bedSupports,'the FL bed supports').fasteners,'...and its bed supports keep every piece of their own hardware');
  eq(flBare.bom.filter(row=>row.kind==='bracket').map(row=>[row.name,row.quantity]),[['corner-cube',4]],'which is the only bracket line left');
}
});
test('the extrusion finish changes the part numbers and nothing else',()=>{
FRAME_FAMILIES.forEach(family=>FRAME_TIERS.forEach(tier=>DOOR_STYLES.forEach(door=>{
  const input={build_x:300,build_y:400,build_z:350,top_hat_extra:0,family,tier,door};
  const black=buildFrameModel(input), natural=buildFrameModel({...input,finish:'natural'});
  const shape=(model:typeof black)=>model.members.map(({role,profile,lengthMm,count})=>[role,profile,lengthMm,count]);
  eq(shape(natural),shape(black),`${family} ${tier} ${door}: the same members`);
  eq([natural.panels,natural.door,natural.brackets,natural.fasteners,natural.rails],[black.panels,black.door,black.brackets,black.fasteners,black.rails],`${family} ${tier} ${door}: the same panels, door and hardware`);
  natural.members.forEach((item,index)=>{
    const name=must(black.members[index],'the black member').partName;
    if(item.profile==='1515') eq(name,item.partName,'small 1515 profile keeps its small-series designation');
    else eq([item.partName.startsWith('EXT-N-'),name.replace(/^EXT-B-/,'EXT-N-')],[true,item.partName],'natural series for black series, same section and length');
  });
})));
eq(buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020'}).members,base.members,'black is the default, so every earlier build keeps its part numbers');
});
test('a flush door splits the sixteen',()=>{
{
  const flush=(tier:FrameTier,door:DoorStyle,extra:Partial<FrameInput>={})=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier,door,...extra});
  const swapped=flush('4040','flush-2020');
  eq(swapped.brackets.map(item=>[item.role,item.type,item.count]),[['corner','corner-double',12],['corner','corner-single',4],['rear-brace','corner-single',2]],
    'twelve of the tier\'s own and four narrow ones, all still corner brackets');
  eq(swapped.bom.filter(row=>row.kind==='bracket').map(row=>[row.name,row.quantity]),[['corner-double',12],['corner-single',6]],
    'and the BOM buys four more singles than it did, on the line the braces are already on');
  const kept=flush('4040','overlap');
  eq(kept.fasteners['M5x10 BHCS']-swapped.fasteners['M5x10 BHCS'],8,'each swapped corner loses two M5x10...');
  eq(kept.fasteners['T-nut M5']-swapped.fasteners['T-nut M5'],8,'...and the two T-nuts behind them');
  eq(swapped.fasteners,{'M5x8 BHCS':76,'M5x10 BHCS':60,'T-nut M5':132},'FI 4040 with a 2020 flush door');
  eq(frameFastenerCounts(swapped,'core'),{'M5x8 BHCS':76,'M5x10 BHCS':56,'T-nut M5':128},'and its core is the panels and all sixteen corners');
  eq(flush('2040-4040 rounded','flush-1515').brackets.map(item=>[item.type,item.count]),[['corner-double',12],['corner-single',4],['corner-single',2]],
    'every 40 mm row swaps, rounded or not, on either flush door');
  eq(flush('2020','flush-1515').brackets.map(item=>[item.type,item.count]),[['corner-single',16],['corner-single',2]],
    'a 2020 row has nothing to swap - its corner bracket is already the single-width one');
  eq(flush('4040','none').brackets.map(item=>[item.type,item.count]),[['corner-double',16],['corner-single',2]],'no door, no swap');
  eq(flush('4040','flush-2020',{brackets:'none'}).brackets.map(item=>[item.role,item.count]),[['rear-brace',2]],'and no corner brackets at all, nothing to swap');
}
eq(base.params.brackets,'corner','a frame that names no choice carries corner brackets by default');
eq(frameFastenerCounts(buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',brackets:'corner'}),'core'),
  frameFastenerCounts(base,'core'),'and naming it explicitly is the same frame');
});

test('tiers: everything grows outward from the invariant inner cell',()=>{
eq(at250('2040-4040').members.filter(item=>item.role==='vertical').map(item=>item.partName),['EXT-B-4040-500'],'2040-4040 keeps 500 verticals in 4040');
eq(memberOf(at250('4040'),'vertical').partName,'EXT-B-4040-540','the 4040 bands push the verticals to 540');
eq(memberOf(at250('4040'),'gantry-y').partName,'EXT-B-2040-370','the gantry pair stays 2040 on the 4040 row');
eq(at250('4040').members.filter(item=>item.role.startsWith('door-')).map(item=>item.partName),
  ['EXT-B-2040-540','EXT-B-2040-370'],'the door follows the front-face contour');
eq(memberOf(at250('2040-4040'),'door-horizontal').partName,'EXT-B-2020-370','a 20 mm band keeps a 2020 door horizontal');
// The panels are sized as if the frame were 2020 on every tier, so they never change.
FRAME_TIERS.forEach(tier=>{
  eq(at250(tier).panels.map(item=>[item.widthMm,item.heightMm,screws(item),nuts(item)]),
    base.panels.map(item=>[item.widthMm,item.heightMm,screws(item),nuts(item)]),
    `${tier} panels are identical to the 2020 tier`);
});
});

// ── fixture: the non-square 300 x 400 x 300 with a +40 top hat ──
test('fixture: the non-square 300 x 400 x 300 with a +40 top hat',()=>{
const wide=buildFrameModel({build_x:300,build_y:400,build_z:300,top_hat_extra:40,tier:'2020'});
const wideGrid=(role:PanelRole)=>{
  const item=panelOf(wide,role), grid=panelHoleGrid(item.widthMm,item.heightMm);
  return [item.widthMm,item.heightMm,grid.sx,grid.sy];
};
eq(wideGrid('side-left'),[560,590,108,95],'side panel 560 x 590, pitch 108.0 x 95.0');
eq(wideGrid('back'),[460,590,110,95],'back panel 460 x 590, pitch 110.0 x 95.0');
eq(wideGrid('top'),[460,560,110,108],'top panel 460 x 560, pitch 110.0 x 108.0');
eq(wide.params.gantry_row_v,115,'the gantry row tracks to +115');
// The height was proven separately, at the same build with a +50 top hat.
const tall=(extra:FrameTier)=>buildFrameModel({build_x:300,build_y:400,build_z:300,top_hat_extra:50,tier:extra}).params.frame_h;
eq(tall('2020'),600,'a +50 top hat on a 300 build Z makes a 600 mm frame');
eq(tall('4040'),640,'and 640 on the 4040 bands');
eq([doorOf(wide).openWidthMm,doorOf(wide).panelWidthMm],[420,431],'the door panel is the opening plus 5.5 into each slot');
eq([doorOf(base).openWidthMm,doorOf(base).openHeightMm,doorOf(base).panelWidthMm,doorOf(base).panelHeightMm],[370,460,381,471],'the 250 door panel is 381 x 471');
});

// ── the Fusion row names: ten Frame rows and ten door rows ──
// A later parity check matches configurations on these exact strings, so they
// are pinned here rather than rebuilt at every call site.
test('the Fusion row names: ten Frame rows and ten door rows',()=>{
eq(FRAME_FAMILIES.flatMap(family=>FRAME_TIERS.map(tier=>frameRowName(family,tier))),
  ['FI 2020','FI 2040-4040','FI 2040-4040 rounded','FI 4040','FI 4040 rounded',
    'FL 2020','FL 2040-4040','FL 2040-4040 rounded','FL 4040','FL 4040 rounded'],
  'the ten Frame rows read exactly as Fusion names them');
const doorRows:string[]=[];
FRAME_FAMILIES.forEach(family=>FRAME_TIERS.forEach(tier=>DOOR_STYLES.forEach(style=>{
  const name=doorRowName(family,tier,style);
  if(name&&!doorRows.includes(name)) doorRows.push(name);
})));
eq(doorRows.slice().sort(),
  ['Flush 1515 FI','Flush 1515 FL','Flush 2020 FI','Flush 2020 FL',
    'Overlap FI 2020','Overlap FI 2040-4040','Overlap FI 4040',
    'Overlap FL 2020','Overlap FL 2040-4040','Overlap FL 4040'],
  'ten door rows come out of five tiers, two families and three door styles');
eq(doorRowName('FI','2040-4040 rounded','overlap'),'Overlap FI 2040-4040','a rounded tier hangs its base tier door');
eq(doorRowName('FL','4040 rounded','flush-1515'),'Flush 1515 FL','a flush door row carries no tier at all');
eq(doorRowName('FI','2020','none'),null,'a frame built without a door has no door row');
});

// ── FL: the flying gantry, at the reference 250 ──
const flAt250=(tier:FrameTier)=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier,family:'FL'});
const fl=flAt250('2020');
test('FL: the flying gantry, at the reference 250',()=>{
eq([fl.params.z_bot_inner,fl.params.z_top_inner],[-80,310],'FL pins the bottom ring at -80 and tracks the top with build_z + 60');
eq(fl.params.frame_h,430,'FL verticals are build_z + 180 on the 20 mm bands');
eq([fl.params.clear_under,fl.params.top_hat,fl.params.gantry_row_v],[null,null,null],
  'the fixed-gantry values are absent on FL rather than reported as zero');
// vert_zc is NOT one of them: Fusion carries one family-neutral expression for
// it, and a flying-gantry frame's verticals have a centre height
// like any other - the height its Door mount sits at.
eq([fl.params.vert_zc,params250.vert_zc],[115,-110],'both families report a vertical centre height, each from its own z limits');
eq(memberOf(fl,'vertical').partName,'EXT-B-2020-430','FL verticals are the 430');
eq(fl.members.map(item=>item.role),
  ['vertical','bottom-x','bottom-y','top-x','top-y','flying-gantry-y','bed-support','door-vertical','door-horizontal'],
  'FL is four verticals, two rings, the flying gantry Y pair, two bed supports and the door');
eq([panelOf(fl,'side-left').widthMm,panelOf(fl,'side-left').heightMm],[410,430],'FL side panel is 410 x 430');
eq([panelOf(fl,'back').widthMm,panelOf(fl,'back').heightMm],[410,430],'FL back panel is 410 x 430');
eq([panelOf(fl,'top').widthMm,panelOf(fl,'top').heightMm],[410,410],'the top panel is the same part on both families');
eq(fl.panels.map(item=>[screws(item),nuts(item)]),[[16,16],[16,16],[16,16],[16,12]],'FL panels are perimeter only, and the top keeps its four end sites');
eq(panelOf(fl,'side-left').holes.every(hole=>hole.site==='slot'),true,'an FL side panel has no gantry row to cross it');
eq(frameFastenerCounts(fl,'core'),{'M5x8 BHCS':64,'M5x10 BHCS':24,'T-nut M5':84},'FL 2020 core totals: twelve corner brackets, not sixteen');
eq(frameFastenerCounts(fl,'added'),{'M5x8 BHCS':0,'M5x10 BHCS':0,'T-nut M5':0},'FL has no rear braces, so it has no additions');
eq(fl.brackets.map(item=>[item.role,item.type,item.count]),[['corner','corner-single',12]],
  'FL carries the corner brackets alone, and TWELVE of them: the four bottom along-y ones came out when the Z rails went in');
eq([frameCornerBracketCount('FI'),frameCornerBracketCount('FL')],[16,12],'sixteen on a fixed frame, twelve on a flying one');
eq([frameBottomAlongYBrackets('FI'),frameBottomAlongYBrackets('FL')],[true,false],'and the four that differ are named, not just counted');
eq(fl.doorMount,{x:0,y:-205,z:115},'the FL Door mount joint sits halfway up its own opening');
eq(base.doorMount,{x:0,y:-205,z:-110},'and the FI one halfway up its own');
eq(at250('4040').doorMount.y,-225,'the mount follows the front face out with pv');
});

// ── FL: a non-square build splits the wall panel in two ──
const flWide=buildFrameModel({build_x:300,build_y:400,build_z:300,top_hat_extra:0,tier:'2020',family:'FL'});
test('FL: a non-square build splits the wall panel in two',()=>{
eq([flWide.params.z_bot_inner,flWide.params.z_top_inner,flWide.params.frame_h],[-80,360,480],'the FL z laws at a 300 build Z');
eq([panelOf(flWide,'side-left').widthMm,panelOf(flWide,'side-left').heightMm],[560,480],'a non-square FL side panel is 560 x 480');
eq([panelOf(flWide,'back').widthMm,panelOf(flWide,'back').heightMm],[460,480],'and its back panel 460 x 480 - two parts once the build is not square');
eq(panelOf(fl,'side-left').widthMm===panelOf(fl,'back').widthMm,true,'while at a square build one plate serves both sides and the back');
});

// ── FL bed supports: counted on their own so they cannot move a verified number ──
test('FL bed supports: counted on their own so they cannot move a verified number',()=>{
const flBed=must(fl.bedSupports,'the FL bed supports');
eq([flBed.partName,flBed.count],['EXT-B-2020-370',2],'two bed supports, h_len_y long');
eq(flBed.xPositionsMm,[-75,75],'at the constant +-75: 150 mm between centres');
eq([flBed.zBottomMm,flBed.zTopMm],[-80,-60],'sitting on the bottom ring');
eq([flBed.cornerName,flBed.cornerCount],['corner-cube',4],'two corner cubes per support');
eq(flBed.fasteners,{'M5x10 BHCS':4,'M5 shim 1mm':4,'T-nut M5':4,'M5x16 BHCS':4},
  'each corner takes one M5x10 on a 1 mm shim into a T-nut, and one M5x16 into the tapped end');
eq(base.bedSupports,null,'FI has no bed supports');
eq(frameFastenerCounts(fl,'total')['M5x10 BHCS'],24,'the bed support screws stay out of the frame fastener totals');
eq(must(fl.bom.find(row=>row.name==='M5x10 BHCS'),'the M5x10 BOM row').quantity,28,'but the BOM still buys the bracket and bed-support screws on one line');
eq(must(fl.bom.find(row=>row.name==='M5x16 BHCS'),'the M5x16 BOM row').quantity,4,'and the four end screws get a line of their own');
eq(must(fl.bom.find(row=>row.name==='EXT-B-2020-370'),'the EXT-B-2020-370 BOM row').quantity,12,'ring, bed supports and door horizontals are one 370 part');
eq(must(flWide.bedSupports,'the wide FL bed supports').xPositionsMm,[-75,75],'the bed supports do NOT follow build_x: 150 mm centres on every build');
eq(must(flWide.bedSupports,'the wide FL bed supports').partName,'EXT-B-2020-520','and the supports follow h_len_y');
});

test('the rails',()=>{
{
  const railRule=DEFAULT_FRAME_RULES.rail;
  eq(Object.keys(railRule.sections).sort(),[...railProfiles()].sort(),'one section rule per rail profile the model knows');

  ([[300,20,15,10],[300,25,12,12.5],[350,20,17,15],[400,20,20,10],[405,20,20,12.5],[41,20,2,10.5],[19,20,0,0]] satisfies [number,number,number,number][])
    .forEach(([length,pitch,count,edge])=>{
      const holes=railHoles(length,pitch);
      eq(holes.length,count,`a ${length} mm rail at a ${pitch} mm pitch has ${count} hole(s)`);
      if(!count) return;
      eq([holes[0],round4(length-at(holes,holes.length-1))],[edge,edge],`... ${edge} mm in from each end, so the pattern is symmetric at ${count % 2 ? 'an odd' : 'an even'} count`);
      holes.slice(1).forEach((z,index)=>near(z-at(holes,index),pitch,1e-9,`... and every step is one pitch`));
    });
  ok(railHoles(300,20).every(z=>z>=10&&z<=290),'no hole can reach an end: hole_e is never less than half a pitch');
  eq(railPartName('rail-9',300),'rail-9 rail - 300mm','a rail is bought by section and length');

  const railsAt=(input:Partial<FrameInput>)=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',...input}).rails;
  eq(railsAt({}).map(item=>[item.role,item.profile,item.count,item.lengthMm,item.holes.length]),
    [['y-rail','rail-9',2,300,15]],'FI at 250: two rail-9 Y rails, build_y + 50 long, fifteen holes each');
  eq(railsAt({family:'FL'}).map(item=>[item.role,item.profile,item.count,item.lengthMm,item.holes.length]),
    [['y-rail','rail-9',2,300,15],['z-rail','rail-9',4,300,15]],'FL at 250 adds four Z rails, build_z + 50 long');
  FRAME_TIERS.forEach(tier=>{
    FRAME_FAMILIES.forEach(family=>{
      const rails=railsAt({tier,family});
      eq(rails.map(item=>[item.role,item.count]),family==='FI'?[['y-rail',2]]:[['y-rail',2],['z-rail',4]],
        `${family} ${tier}: the rails follow the FAMILY, not the tier`);
    });
  });
  const odd=(family:FrameFamily)=>buildFrameModel({build_x:400,build_y:300,build_z:350,top_hat_extra:0,tier:'4040',family}).rails;
  eq(odd('FI').map(item=>[item.role,item.lengthMm,item.holes.length,item.count]),[['y-rail',350,17,2]],
    'FI 400 x 300 x 350: the Y rails follow build_y and nothing else');
  eq(odd('FL').map(item=>[item.role,item.lengthMm,item.holes.length,item.count]),[['y-rail',350,17,2],['z-rail',400,20,4]],
    'FL 400 x 300 x 350: Y follows build_y, Z follows build_z, and the Z rails land on an EVEN hole count');
  eq(at(odd('FL'),1).holes[0],10,'... whose first hole is still 10 mm in');

  const flRails=buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',family:'FL'});
  eq(base.railFasteners,{'M3x8 SHCS':30,'T-nut M3':30},'FI at 250: 2 rails x 15 holes');
  eq(flRails.railFasteners,{'M3x8 SHCS':90,'T-nut M3':90},'FL at 250: 6 rails x 15 holes');
  eq(base.rails.every(item=>item.screwsEach===item.holes.length&&item.tNutsEach===item.holes.length),true,
    'every hole takes both - a rail bolts into a slot on all of them, so it has no end site');
  eq(base.fasteners,{'M5x8 BHCS':76,'M5x10 BHCS':36,'T-nut M5':108},'and the verified M5 totals are exactly where they were');

  eq(base.bom.filter(row=>row.kind==='rail').map(row=>[row.name,row.quantity]),[['rail-9 rail - 300mm',2]],'FI buys two rails');
  eq(flRails.bom.filter(row=>row.kind==='rail').map(row=>[row.name,row.quantity]),[['rail-9 rail - 300mm',6]],
    'and at a square build FL buys six of one part, because Y and Z come out the same length');
  eq(odd('FL').length&&buildFrameModel({build_x:400,build_y:300,build_z:350,top_hat_extra:0,tier:'4040',family:'FL'})
    .bom.filter(row=>row.kind==='rail').map(row=>[row.name,row.quantity]),
    [['rail-9 rail - 350mm',2],['rail-9 rail - 400mm',4]],'while a build that is square in nothing buys two lines');
  eq([base.bom.find(row=>row.name==='M3x8 SHCS'),base.bom.find(row=>row.name==='T-nut M3')].map(row=>row&&row.quantity),[30,30],
    'the M3s get lines of their own');
  eq(must(base.bom.find(row=>row.name==='M5x8 BHCS'),'the M5x8 BOM row').quantity,76,'and no M5 line moved');
  eq(flRails.members.find(item=>item.role==='flying-gantry-y'),
    {role:'flying-gantry-y',profile:'2020',lengthMm:350,partName:'EXT-B-2020-350',count:2},'FL carries the 2020-350 pair');
  eq(base.members.some(item=>item.role==='flying-gantry-y'),false,'and FI does not');
  eq(must(buildFrameModel({build_x:250,build_y:400,build_z:250,top_hat_extra:0,tier:'2020',family:'FL'})
    .members.find(item=>item.role==='flying-gantry-y'),'the FL flying gantry Y member').partName,'EXT-B-2020-500','it follows build_y + 100, not h_len_y');
  // No frame draws an X rail, on any build the tree offers.
  FRAME_FAMILIES.forEach(family=>FRAME_TIERS.forEach(tier=>{
    eq(railsAt({family,tier}).some(item=>item.role==='x-rail'),false,`${family} ${tier} places no X rail: it rides the gantry, not the frame`);
  }));
}
});

// ── FL ignores a top hat rather than refusing one ──
test('FL ignores a top hat rather than refusing one',()=>{
const flTopHat=buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:40,tier:'2020',family:'FL'});
eq(flTopHat.params.top_hat_extra,0,'a top hat asked for on FL resolves to 0');
eq([flTopHat.params.frame_h,flTopHat.params.z_top_inner],[430,310],'and changes nothing about the frame');
eq(flTopHat.members.map(item=>item.partName),fl.members.map(item=>item.partName),'the FL member list is identical with and without one');
});

// ── rounded tiers: a different vertical section, and 2020 door verticals ──
// The external door on a 4040R build has only 2020 verticals: on BOTH rounded tiers the External (overlap) door's
// verticals are 2020 at the same frame_h length, and its envelope reaches
// out 20 a side instead of pv. Everything else about the door - horizontals,
// panel, foam, row name - is the base tier's. No Fusion row carries this door
// yet (a rounded tier hangs its base row, "Overlap FI 4040", whose verticals are
// 2040), so a comparison against the CAD can hold each Overlap row only to its
// base tier's model.
test('rounded tiers: a different vertical section, and 2020 door verticals',()=>{
([['2040-4040 rounded','2040-4040'],['4040 rounded','4040']] satisfies [FrameTier,FrameTier][]).forEach(([rounded,plain])=>{
  const roundedModel=at250(rounded), plainModel=at250(plain);
  eq(roundedModel.params.baseTier,plain,`${rounded} reports ${plain} as its base tier`);
  eq(memberOf(roundedModel,'vertical').profile,'4040-rounded',`${rounded} verticals are the R20-trimmed section`);
  eq(memberOf(roundedModel,'vertical').partName,`${memberOf(plainModel,'vertical').partName} rounded`,`${rounded} keeps the base length and adds the suffix`);
  const notVertical=(item:FrameMember)=>item.role!=='vertical'&&item.role!=='door-vertical';
  eq(roundedModel.members.filter(notVertical),plainModel.members.filter(notVertical),`${rounded} members match ${plain} everywhere but the two verticals`);
  eq(memberOf(roundedModel,'door-vertical').profile,'2020',`${rounded} External door verticals are 2020`);
  eq(memberOf(roundedModel,'door-vertical').lengthMm,memberOf(plainModel,'door-vertical').lengthMm,`${rounded} door verticals keep the base length`);
  eq(roundedModel.panels,plainModel.panels,`${rounded} panels match ${plain}`);
  eq(roundedModel.brackets,plainModel.brackets,`${rounded} brackets match ${plain}`);
  eq(doorOf(roundedModel).outerWidthMm,doorOf(roundedModel).openWidthMm+40,`${rounded} door envelope is the opening plus 20 a side`);
  const {verticalProfile:_rv,outerWidthMm:_rw,...roundedDoorRest}=doorOf(roundedModel);
  const {verticalProfile:_pv,outerWidthMm:_pw,...plainDoorRest}=doorOf(plainModel);
  eq(roundedDoorRest,plainDoorRest,`${rounded} door matches the ${plain} door everywhere else - horizontals, panel, foam, row`);
  eq(frameFastenerCounts(roundedModel,'total'),frameFastenerCounts(plainModel,'total'),`${rounded} fastener totals match ${plain}`);
});
eq((['2040-4040','2040-4040 rounded','4040','4040 rounded'] satisfies FrameTier[]).map(tier=>at250(tier).members.filter(item=>item.role.startsWith('door-')).map(item=>item.partName)),
  [['EXT-B-2040-500','EXT-B-2020-370'],['EXT-B-2020-500','EXT-B-2020-370'],['EXT-B-2040-540','EXT-B-2040-370'],['EXT-B-2020-540','EXT-B-2040-370']],
  'External door part names per tier: 2040 verticals on the plain 40 mm tiers, 2020 on the rounded ones');
eq(at250('4040 rounded').bom.filter(row=>row.kind==='extrusion').map(row=>[row.name,row.quantity]),
  [['EXT-B-4040-540 rounded',4],['EXT-B-4040-370',8],['EXT-B-2040-370',4],['EXT-B-2020-240',1],['EXT-B-2020-330',1],['EXT-B-2020-540',2]],
  'the FI 4040 rounded BOM buys 2020-540 x2 for the door verticals and no 2040-540');
eq(at250('2040-4040 rounded').bom.filter(row=>row.kind==='extrusion').map(row=>[row.name,row.quantity]),
  [['EXT-B-4040-500 rounded',4],['EXT-B-2040-370',10],['EXT-B-2020-240',1],['EXT-B-2020-330',1],['EXT-B-2020-500',2],['EXT-B-2020-370',2]],
  'the FI 2040-4040 rounded BOM buys 2020-500 x2 for the door verticals and no 2040-500');
eq(flAt250('4040 rounded').members.filter(item=>item.role==='door-vertical').map(item=>item.partName),['EXT-B-2020-470'],'an FL rounded door vertical is 2020 at the FL frame_h');
(['flush-1515','flush-2020'] as const).forEach(style=>{
  const roundedFlush=buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'4040 rounded',door:style});
  const plainFlush=buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'4040',door:style});
  eq(roundedFlush.door,plainFlush.door,`the ${style} door is unchanged on a rounded tier`);
});
eq(extrusionPartName('4040-rounded',430),'EXT-B-4040-430 rounded','the rounded designation adds the suffix');
eq(extrusionPartName('4040-rounded',430,'natural'),'EXT-N-4040-430 rounded','and a clear build trims the clear 4040');
eq(flAt250('4040 rounded').members.filter(item=>item.role==='vertical').map(item=>item.partName),['EXT-B-4040-470 rounded'],'a rounded FL vertical still follows the FL height law');
});

test('flush doors: one section, into the opening, the same size on every tier',()=>{
const flushAt250=(family:FrameFamily,style:DoorStyle,tier:FrameTier)=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier,family,door:style});
eq([doorOf(flushAt250('FI','flush-1515','2020')).outerWidthMm,doorOf(flushAt250('FI','flush-1515','2020')).outerHeightMm],[365,455],'an FI flush door is 365 x 455 at a 250 build');
eq([doorOf(flushAt250('FL','flush-1515','2020')).outerWidthMm,doorOf(flushAt250('FL','flush-1515','2020')).outerHeightMm],[365,385],'and an FL one 365 x 385');
FRAME_FAMILIES.forEach(family=>(['flush-1515','flush-2020'] as const).forEach(style=>{
  const reference=doorOf(flushAt250(family,style,'2020'));
  FRAME_TIERS.forEach(tier=>{
    const here=doorOf(flushAt250(family,style,tier));
    eq([here.outerWidthMm,here.outerHeightMm,here.verticalLengthMm,here.horizontalLengthMm],
      [reference.outerWidthMm,reference.outerHeightMm,reference.verticalLengthMm,reference.horizontalLengthMm],
      `${style} on ${family} ${tier} is the same door as on the 2020 tier`);
  });
}));
const flush1515=flushAt250('FI','flush-1515','4040'), flush2020=flushAt250('FI','flush-2020','2020');
const doorNames=(model:ReturnType<typeof buildFrameModel>)=>model.members.filter(item=>item.role.startsWith('door-')).map(item=>[item.profile,item.partName]);
eq(doorNames(buildFrameModel({...flush1515.input,finish:'natural'})),
  [['1515','EXT-3-1515-455'],['1515','EXT-3-1515-335']],
  'a 1515 flush door is full-height verticals with horizontals between them');
eq(doorNames(flush1515).map(([,name])=>name),
  ['EXT-3-1515-455','EXT-3-1515-335'],
  'with no smallFinishNote in the default catalog, black 1515 uses the same small-series name');
eq(buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',family:'FL',door:'flush-1515',finish:'natural'}).members.filter(item=>item.role==='door-vertical').map(item=>item.partName),
  ['EXT-3-1515-385'],'and the FL row is the shorter vertical');
eq(flush2020.members.filter(item=>item.role.startsWith('door-')).map(item=>item.partName),
  ['EXT-B-2020-455','EXT-B-2020-325'],'a 2020 flush door loses 40 off its horizontals, not 30');
eq([doorOf(flush2020).depthMm,doorOf(flush1515).depthMm],[20,15],'a flush door sits as deep into the opening as its section is wide');
// The panel is the door's OWN inner opening plus what the slot holds on each
// side: 4 mm into a 1515's shallow neck, 5.5 mm into a 2020's.
([['flush-1515','FI',[343,433]],['flush-1515','FL',[343,363]],['flush-2020','FI',[336,426]],['flush-2020','FL',[336,356]]] satisfies [DoorStyle,FrameFamily,[number,number]][])
  .forEach(([style,family,size])=>{
    const door=doorOf(flushAt250(family,style,'2020'));
    eq([door.panelWidthMm,door.panelHeightMm],size,`a ${style} panel on ${family} is ${size[0]} x ${size[1]} at a 250 build`);
    eq(door.panelThicknessMm,3,`and 3 mm thick like every other panel on the ${style} door`);
  });
eq([doorOf(flush1515).foamStripCount,doorOf(flush2020).foamStripCount],[0,1],
  'the 1515 fills its slot neck with the panel alone; the 2020 has one strip left to fill behind it');
eq(flush2020.bom.filter(row=>row.kind==='door').map(row=>[row.name,row.quantity]),[['Door panel',1],['Foam Tape (3mm)',1]],
  'so a 2020 flush door buys a panel and one strip');
eq(flush1515.bom.filter(row=>row.kind==='door').map(row=>[row.name,row.quantity]),[['Door panel',1]],
  'and a 1515 one buys a panel and no foam row at all, rather than a row of zero');
eq(doorOf(base).depthMm,null,'the overlap door sits into nothing, so it has no depth');
eq(doorOf(base).standoffMm,2,'it stands door_gap clear of the front face instead');
eq(doorOf(flush2020).standoffMm,0,'while a flush door is flush with it');
// Its verticals lie OUTSIDE the opening, over the frame verticals - which is
// what makes it an overlap door and what puts pv on each side of its envelope.
eq([doorOf(base).outerWidthMm,doorOf(base).outerHeightMm],[410,500],'the 2020 overlap door envelope is the opening plus 20 a side, frame_h tall');
eq(doorOf(at250('4040')).outerWidthMm,450,'and 40 a side on a 40 mm tier');
eq(doorOf(flAt250('2020')).outerWidthMm,410,'the FL door overlaps the same way');
eq(doorOf(base).horizontalLengthMm,370,'while its horizontals still span the opening between them');
eq(doorOf(flush2020).rowName,'Flush 2020 FI','the door carries its own Fusion row name');
});

// ── a frame with no door ──
test('a frame with no door',()=>{
const doorless=buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',door:'none'});
eq(doorless.door,null,'a none door is no door object');
eq(doorless.params.doorRowName,null,'and no Fusion row');
eq(doorless.members.filter(item=>item.role.startsWith('door-')),[],'no door members');
eq(doorless.bom.filter(row=>row.kind==='door'),[],'no door panel and no foam tape');
eq(must(doorless.bom.find(row=>row.name==='EXT-B-2020-370'),'the EXT-B-2020-370 BOM row').quantity,10,'the ten frame 370s stand alone without the two door horizontals');
eq(doorless.fasteners,base.fasteners,'the fastener totals are untouched, because the door never carried any');
eq(doorless.doorMount,base.doorMount,'the Door mount joint is a frame feature and stays either way');
});

// ── properties that must hold at any size ──
test('properties that must hold at any size',()=>{
const sizes=[150,250,300,337,350,400,450,500,600];
let previous:number[]|null=null, minPitch=Infinity, maxPitch=-Infinity;
for(let build=150;build<=600;build++){
  const model=buildFrameModel({build_x:build,build_y:build,build_z:build,top_hat_extra:0,tier:'2020'});
  const counts=model.panels.map(item=>screws(item));
  const last=previous;
  if(last) ok(counts.every((count,index)=>count>=at(last,index)),`hole counts never fall going from ${build-1} to ${build}`);
  previous=counts;
  model.panels.forEach(item=>{
    const grid=panelHoleGrid(item.widthMm,item.heightMm);
    minPitch=Math.min(minPitch,grid.sx,grid.sy); maxPitch=Math.max(maxPitch,grid.sx,grid.sy);
    const halfU=item.widthMm/2-DEFAULT_FRAME_RULES.panel.edge_inset, halfV=item.heightMm/2-DEFAULT_FRAME_RULES.panel.edge_inset;
    ok(item.holes.every(hole=>Math.abs(hole.u)<=halfU+1e-9&&Math.abs(hole.v)<=halfV+1e-9),`every hole is inside the ${item.role} plate at build ${build}`);
    const keys=item.holes.map(hole=>`${hole.u}|${hole.v}`);
    eq(new Set(keys).size,keys.length,`no duplicate holes on the ${item.role} at build ${build}`);
    const mirrored=new Set(item.holes.map(hole=>`${-hole.u}|${hole.v}`));
    ok(keys.every(key=>mirrored.has(key)),`the ${item.role} pattern is symmetric across its centre at build ${build}`);
    // A gantry row landing ON an edge row would put two screws through one hole.
    if(!item.role.startsWith('side')) return;
    const gv=model.params.gantry_row_v;
    ok(gv!==grid.vs[0]&&gv!==grid.vs[grid.ny],`the gantry row misses the edge rows at build ${build}`);
    ok(item.holes.filter(hole=>hole.v===gv).length>=grid.nx-1,`the gantry row keeps its middle holes at build ${build}`);
  });
}
// Perimeter-only panels are symmetric top to bottom as well; the side is not, by design.
sizes.forEach(build=>{
  const model=buildFrameModel({build_x:build,build_y:build,build_z:build,top_hat_extra:0,tier:'4040'});
  (['back','top'] satisfies PanelRole[]).forEach(role=>{
    const item=panelOf(model,role);
    const keys=new Set<string>(item.holes.map(hole=>`${hole.u}|${hole.v}`));
    ok([...keys].every(key=>{ const parts=key.split('|').map(Number), u=at(parts,0), v=at(parts,1); return keys.has(`${u}|${-v===0?0:-v}`); }),`the ${role} panel is symmetric top to bottom at build ${build}`);
  });
  ok(panelOf(model,'side-left').holes.some(hole=>hole.v===model.params.gantry_row_v),`the side panel keeps its gantry row at build ${build}`);
});

ok(minPitch>75&&maxPitch<125,`pitch stays in a sane band around 100 mm (measured ${minPitch} .. ${maxPitch} over build 150..600)`);
console.log(`frame-model pitch band over build 150..600: ${minPitch} .. ${maxPitch} mm`);
});

// ── input handling ──
const defaults=frameParams({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020'});
test('input handling',()=>{
eq(extrusionPartName('2040',457.5),'EXT-B-2040-457.5','a fractional length still reads as a designation');
let threw=false; try{ buildFrameModel({build_x:0,build_y:250,build_z:250,top_hat_extra:0,tier:'2020'}); }catch{ threw=true; }
ok(threw,'a non-positive build variable is rejected rather than silently modelled');
const unchecked=(input: object)=>input as import('./frame-model.js').FrameInput;
threw=false; try{ buildFrameModel(unchecked({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'6060'})); }catch{ threw=true; }
ok(threw,'an unknown tier is rejected');
threw=false; try{ buildFrameModel(unchecked({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',family:'FX'})); }catch{ threw=true; }
ok(threw,'an unknown family is rejected');
threw=false; try{ buildFrameModel(unchecked({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',door:'sliding'})); }catch{ threw=true; }
ok(threw,'an unknown door style is rejected');
threw=false; try{ buildFrameModel(unchecked({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',brackets:'some'})); }catch{ threw=true; }
ok(threw,'and so is a corner bracket choice the rule does not have');
eq([defaults.family,defaults.door,defaults.brackets],['FI','overlap','corner'],'a frame that names none of them is the fixed-gantry one with the overlap door and its corner brackets');
eq([defaults.rowName,defaults.doorRowName],['FI 2020','Overlap FI 2020'],'and it lands on the rows the verified fixtures were counted on');
eq([...CORNER_BRACKET_CHOICES],['none','corner'],'corner bracket choices');
eq(DEFAULT_CORNER_BRACKETS,'corner','default corner brackets');
});

test('the panel stack: panel + gasket, and the screw read off it',()=>{
{
  const buildAt=(extra:Partial<FrameInput>={})=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',...extra});
  const reference=buildAt();
  eq([defaults.panelThickness,defaults.gasket,defaults.spacing,defaults.stack,defaults.panelScrew,defaults.pitch],[3,0,'standard',3,'M5x8 BHCS',100],
    'a frame that names none of them is the 3 mm panel, no gasket, standard spacing');
  eq(reference.fasteners,{'M5x8 BHCS':76,'M5x10 BHCS':36,'T-nut M5':108},'so its counts are the verified ones, under the same three keys');
  eq(reference.gaskets,[],'and it carries no gasket');
  eq(buildAt({panelThickness:3,gasket:0,spacing:'standard'}).bom,reference.bom,'naming the defaults changes nothing');
  eq([...PANEL_THICKNESSES],[3,5]);
  eq([...GASKET_THICKNESSES],[0,2]);
  eq([...SCREW_SPACINGS],['standard','tight']);
  eq(DEFAULT_FRAME_RULES.gasket.ring_width,20,'gasket ring width is 20 mm');
  eq([3,5,7].map(stack=>slotM5Bhcs(stack)),['M5x8 BHCS','M5x10 BHCS','M5x12 BHCS'],'slot rule screw by stack');
  ok(DEFAULT_FRAME_RULES.panel.tight_pitch_factor===2/3,'the tight factor is 2/3');

  ([[3,0,3,'M5x8 BHCS'],[3,2,5,'M5x10 BHCS'],[5,0,5,'M5x10 BHCS'],[5,2,7,'M5x12 BHCS']] satisfies [PanelThickness,GasketThickness,number,PanelScrew][]).forEach(([panelThickness,gasket,stack,screw])=>{
    const model=buildAt({panelThickness,gasket}), label=`${panelThickness} mm panel + ${gasket} mm gasket`;
    eq([model.params.stack,model.params.panelScrew],[stack,screw],`${label}: a ${stack} mm stack takes the ${screw}`);
    eq(model.panels.map(item=>item.thicknessMm),[panelThickness,panelThickness,panelThickness,panelThickness],`${label}: every panel is ${panelThickness} mm`);
    eq(model.panels.map(item=>item.holes.length),reference.panels.map(item=>item.holes.length),`${label}: the stack moves no hole`);
    const f=model.fasteners;
    eq(f['T-nut M5'],108,`${label}: T-nuts never change with the stack`);
    eq((f['M5x8 BHCS']||0)+(f['M5x10 BHCS']||0)+(f['M5x12 BHCS']||0),76+36,`${label}: one screw per hole and per bracket leg, as before`);
    eq(must(f[screw],`${label}: the ${screw} count`)-(screw==='M5x10 BHCS'?36:0),76,`${label}: all 76 panel screws are the ${screw}`);
    eq(model.gaskets.length,gasket?4:0,`${label}: ${gasket?'a gasket under each of the four panels':'no gasket'}`);
  });
  const seven=buildAt({panelThickness:5,gasket:2});
  eq(seven.bom.filter(row=>row.kind==='panel').map(row=>row.name),['Side panel (5mm)','Back panel (5mm)','Top panel (5mm)'],'a 5 mm panel is bought as one');
  eq(seven.bom.filter(row=>row.kind==='gasket'),[{name:'Gasket 410x500',kind:'gasket',quantity:3},{name:'Gasket 410x410',kind:'gasket',quantity:1},{name:'Gasket strip 370x20',kind:'gasket',quantity:2}],
    'one gasket row per SIZE: at a square build the two sides and the back are one part, and the two gantry-row strips another');
  eq(must(seven.bom.find(row=>row.name==='M5x12 BHCS'),'the M5x12 BOM row').quantity,76,'and the M5x12 is a BOM line of its own');
  eq(reference.bom.some(row=>row.kind==='gasket'||row.name==='M5x12 BHCS'),false,'none of which the default frame buys');
  // The ring carries the holes that land in it - every perimeter hole, on its
  // own centreline - and no more. The FI side panels' gantry row is mid-panel,
  // in the opening: counted there, and carried by the strip below.
  eq(seven.gaskets.map(item=>[item.role,item.widthMm,item.heightMm,item.holes.length,item.openHoles]),
    [['side-left',410,500,18,3],['side-right',410,500,18,3],['back',410,500,18,0],['top',410,410,16,0]],'the gaskets, their holes, and the three gantry-row screws in the opening');
  ok(seven.gaskets.every(item=>item.holes.every(hole=>Math.min(item.widthMm/2-Math.abs(hole.u),item.heightMm/2-Math.abs(hole.v))===10)),'every hole a gasket carries is on its 10 mm centreline');
  eq(buildAt({family:'FL',gasket:2}).gaskets.map(item=>item.openHoles),[0,0,0,0],'a flying-gantry wall has no gantry row, so nothing falls in the opening');
  eq(buildAt({door:'overlap',gasket:2}).gaskets.some(item=>item.role.startsWith('door')),false,'never the door');
  eq(reference.gasketStrips,[],'and the default frame carries no strip');
}
});

// ── the gasket strip along the gantry row ──
// On an FI build with a gasket the
// side panels' gantry row lies in the ring's opening, so a straight strip, the
// ring's thickness and the gantry member's 20 mm face wide, sits under it,
// between the ring's two vertical legs, carrying the row's kept middle holes.
test('the gasket strip along the gantry row',()=>{
{
  const buildAt=(extra:Partial<FrameInput>={})=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',...extra});
  eq([DEFAULT_FRAME_RULES.gasket.strip_width,DEFAULT_FRAME_RULES.gantry_h],[20,20],'strip width is the gantry member\'s 20 mm face');
  ([['standard',3],['tight',5]] satisfies [ScrewSpacing,number][]).forEach(([spacing,kept])=>{
    const model=buildAt({gasket:2,spacing}), label=`FI 2020 @250 ${spacing}`;
    const strips=model.gasketStrips;
    eq(strips.map(item=>[item.role,item.lengthMm,item.widthMm,item.thicknessMm,item.centreVMm,item.holes.length]),
      [['side-left',370,20,2,110,kept],['side-right',370,20,2,110,kept]],`${label}: two 370 x 20 x 2 strips on the gantry-row line, ${kept} holes each`);
    strips.forEach(strip=>{
      const panel=must(model.panels.find(item=>item.role===strip.role),`${label}: the ${strip.role} panel`), ring=must(model.gaskets.find(item=>item.role===strip.role),`${label}: the ${strip.role} gasket`);
      const row=panel.holes.filter(hole=>hole.v===model.params.gantry_row_v);
      eq(strip.holes.map(hole=>hole.u),row.map(hole=>hole.u),`${label} ${strip.role}: exactly the panel's kept gantry-row holes`);
      eq(strip.holes.length,ring.openHoles,`${label} ${strip.role}: every hole the ring left open, and no other`);
      ok(strip.holes.every(hole=>hole.v===0),`${label} ${strip.role}: on the strip's own centreline`);
      // Butts the ring's vertical legs: its ends ARE the ring's inner edges.
      const innerHalf=ring.widthMm/2-ring.ringWidthMm;
      ok(Math.abs(strip.lengthMm/2-innerHalf)<=0.01,`${label} ${strip.role}: the strip's ends are the ring's inner edges - no gap over 0.01 mm`);
      ok(strip.lengthMm/2<=innerHalf+1e-9,`${label} ${strip.role}: and it does not run into the legs`);
      ok(Math.abs(strip.centreVMm)+strip.widthMm/2<ring.heightMm/2-ring.ringWidthMm,`${label} ${strip.role}: clear of the ring's top and bottom bands`);
    });
    eq(model.bom.find(row=>row.name==='Gasket strip 370x20'),{name:'Gasket strip 370x20',kind:'gasket',quantity:2},`${label}: one BOM row, bought twice`);
    const screws=(f:FrameFasteners)=>(f['M5x8 BHCS']||0)+(f['M5x10 BHCS']||0)+(f['M5x12 BHCS']||0);
    eq([screws(model.fasteners),model.fasteners['T-nut M5']],[screws(buildAt({spacing}).fasteners),buildAt({spacing}).fasteners['T-nut M5']],`${label}: the strip adds no screw and no T-nut - the row's were there already`);
  });
  eq(buildAt({gasket:2,family:'FL'}).gasketStrips,[],'a flying gantry has no gantry row, so no strip');
  eq(buildAt({gasket:2,family:'FL'}).bom.some(row=>row.name.startsWith('Gasket strip')),false,'and buys none');
  eq(buildAt({gasket:0}).gasketStrips,[],'no gasket, no strip');
  eq(buildAt({gasket:2,door:'flush-2020',tier:'4040'}).gasketStrips.map(item=>item.role),['side-left','side-right'],'never the back, the top or the door');
  // A taller, wider frame moves the strip with its row and stretches it with the ring.
  const big=buildFrameModel({build_x:300,build_y:400,build_z:300,top_hat_extra:40,tier:'2040-4040',gasket:2,spacing:'tight'});
  eq(big.gasketStrips.map(item=>[item.lengthMm,item.centreVMm]),[[520,115],[520,115]],'at 400 deep with a 40 top hat: 520 long, on the row at 115');
  // Inputs outside the declared types, to prove the model refuses them at run time.
  const unchecked=(input: object)=>input as Partial<FrameInput>;
  ([['panelThickness',4],['gasket',1],['spacing','loose']] satisfies [keyof FrameInput,unknown][]).forEach(([key,value])=>{
    let threw=false; try{ buildAt(unchecked({[key]:value})); }catch{ threw=true; }
    ok(threw,`an unknown ${key} (${value}) is rejected`);
  });
}
});

// ── the tight spacing: the same law around 2/3 of the pitch ──
// A tighter screw spacing option reduces the panel screw spacing to 2/3.
test('the tight spacing: the same law around 2/3 of the pitch',()=>{
{
  const buildAt=(extra:Partial<FrameInput>={})=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,tier:'2020',...extra});
  const tight=buildAt({spacing:'tight'});
  ok(Math.abs(tight.params.pitch-200/3)<1e-9,'the target pitch is 66.67');
  eq(tight.panels.map(item=>item.holes.length),[31,31,26,24],'FI 2020 @250 tight: 31 on each side (26 perimeter + 5 gantry row), 26 back, 24 top');
  eq(at(tight.panels,0).holes.filter(hole=>hole.v===tight.params.gantry_row_v).length,5,'the gantry row keeps its middle holes - five of seven at the tighter pitch');
  eq(tight.fasteners,{'M5x8 BHCS':112,'M5x10 BHCS':36,'T-nut M5':144},'112 panel screws and 108 panel T-nuts, the brackets\' 36 and 36 untouched');
  eq(must(tight.panels.find(item=>item.role==='top'),'the tight top panel').holes.filter(hole=>hole.site==='end').length,4,'the top panel\'s four corner holes are still end sites');
  const pitch=DEFAULT_FRAME_RULES.panel.target_pitch*DEFAULT_FRAME_RULES.panel.tight_pitch_factor;
  let low=Infinity, high=-Infinity, previousTight:number[]|null=null;
  for(let build=150;build<=600;build++){
    const standard=buildAt({build_x:build,build_y:build,build_z:build});
    const model=buildAt({build_x:build,build_y:build,build_z:build,spacing:'tight'});
    const counts=model.panels.map(item=>screws(item));
    const last=previousTight;
    if(last) ok(counts.every((count,index)=>count>=at(last,index)),`tight hole counts never fall going from ${build-1} to ${build}`);
    previousTight=counts;
    ok(model.panels.every((item,index)=>item.holes.length>at(standard.panels,index).holes.length),`tight puts more holes on every panel at build ${build}`);
    model.panels.forEach(item=>{
      const grid=panelHoleGrid(item.widthMm,item.heightMm,DEFAULT_FRAME_RULES,pitch);
      low=Math.min(low,grid.sx,grid.sy); high=Math.max(high,grid.sx,grid.sy);
      const keys=item.holes.map(hole=>`${hole.u}|${hole.v}`);
      eq(new Set(keys).size,keys.length,`no duplicate tight holes on the ${item.role} at build ${build}`);
    });
  }
  ok(low>50&&high<84,`the tight pitch stays in the same band scaled by 2/3 (measured ${low} .. ${high} over build 150..600)`);
  console.log(`frame-model TIGHT pitch band over build 150..600: ${low} .. ${high} mm`);
}
});

// ── full cover: the panels reach the outer slots, the screws zigzag ──
// A full cover panel option for the 2040 and 4040 variants covers the outside
// slots as well, with the screws in a zigzag pattern. Two further rules: the zigzag
// ALTERNATES at today's spacing (the same screw and T-nut count per edge), and
// the gasket ring WIDENS to 40 mm on a covered edge.
//
// Checked against the frame's own geometry and synthetic profile fixtures.
test('full cover: the panels reach the outer slots, the screws zigzag',()=>{
{
  const buildAt=(extra: Partial<import('./frame-model.js').FrameInput> & Pick<import('./frame-model.js').FrameInput,'tier'>)=>buildFrameModel({build_x:250,build_y:250,build_z:250,top_hat_extra:0,...extra});
  const rules=DEFAULT_FRAME_RULES;
  const inset=rules.panel.edge_inset;
  const r4=(value:number)=>Math.round(value*1e4)/1e4;
  // A point inside one of a section's voids - a core bore, or the cavity a
  // bore opens into. Even-odd, on the traced loops themselves.
  const inLoop=(points:readonly LoopPoint[],u:number,v:number)=>{
    let hit=false;
    for(let i=0,j=points.length-1;i<points.length;j=i++){
      const a=at(points,i), b=at(points,j);
      if((a.v>v)!==(b.v>v)&&u<(b.u-a.u)*(v-a.v)/(b.v-a.v)+a.u) hit=!hit;
    }
    return hit;
  };
  const sections=new Map<ExtrusionProfile,SectionLoop[]>();
  const sectionOf=(profile:ExtrusionProfile)=>{
    if(!sections.has(profile)) sections.set(profile,sectionLoops(JSON.parse(readFileSync(new URL(`../tests/fixtures/frame/${profile}.profile.json`,import.meta.url),'utf8')) as SectionProfile));
    return must(sections.get(profile),`the ${profile} section`);
  };
  const inVoid=(loops:readonly SectionLoop[],u:number,v:number)=>loops.some(loop=>loop.kind==='hole'&&inLoop(loop.points,u,v));

  eq([rules.gasket.ring_width,rules.gasket.ring_width_full],[rules.panel.outer_margin,rules.panel.full_cover_margin],
    'a gasket ring is exactly the panel margin on that edge - 20 standard, 40 covered');

  // ── one hole-line law, both coverages ──
  eq(panelHoleLines(20),[10],'a 20 mm margin is one hole line, 10 mm in');
  eq(panelHoleLines(40),[10,30],'a 40 mm margin is two, 10 and 30 mm in');
  eq(panelMargin(40,'standard'),20,'standard coverage stops on the inner slot line whatever the member');
  eq([panelMargin(40,'full'),panelMargin(20,'full')],[40,20],'full cover reaches a 40 mm member\'s outer face, and leaves a 20 mm one where it was');
  eq([0,1,2,3,4].map(i=>zigzagLine(i,4,2)),[0,1,0,1,0],'four intervals alternate strictly, both corners on the outer line');
  eq([0,1,2,3].map(i=>zigzagLine(i,3,2)),[0,1,1,0],'three repeat a line once in the middle, and keep both corners outer');
  eq([0,1,2,3,4,5].map(i=>zigzagLine(i,5,2)),[0,1,0,0,1,0],'so do five');
  eq([0,1,2,3].map(i=>zigzagLine(i,3,1)),[0,0,0,0],'and an edge with one line has nothing to alternate between');

  // ── the panels, tier by tier, at the reference build ──
  const sizes=(model:FrameModel)=>model.panels.map(item=>[item.role,item.widthMm,item.heightMm,item.marginUMm,item.marginVMm,item.holes.length]);
  eq(sizes(buildAt({tier:'2020'})),sizes(buildAt({tier:'2020',coverage:'full'})),'a 2020 frame has no 40 mm member anywhere, so full cover changes nothing on it');
  eq(sizes(buildAt({tier:'2040-4040'})),
    [['side-left',410,500,20,20,21],['side-right',410,500,20,20,21],['back',410,500,20,20,18],['top',410,410,20,20,16]],
    'FI 2040-4040 @250 standard: the 2020-sized panels the CAD carries');
  eq(sizes(buildAt({tier:'2040-4040',coverage:'full'})),
    [['side-left',450,500,40,20,21],['side-right',450,500,40,20,21],['back',450,500,40,20,18],['top',450,450,40,40,16]],
    'FI 2040-4040 @250 full: the walls grow across only - their bands are 20 tall - and the TOP panel grows both ways, because a 2040 band lies 40 WIDE under it');
  eq(sizes(buildAt({tier:'4040',coverage:'full'})),
    [['side-left',450,540,40,40,21],['side-right',450,540,40,40,21],['back',450,540,40,40,18],['top',450,450,40,40,16]],
    'FI 4040 @250 full: every face behind an edge is 40, so every edge grows');
  // A round vertical keeps one 20 mm slot, so its edges keep their single line,
  // but its 40 mm bands are covered like any other, and the top panel's corners
  // follow the R20 round instead of overhanging it.
  eq(sizes(buildAt({tier:'2040-4040 rounded',coverage:'full'})),
    [['side-left',410,500,20,20,21],['side-right',410,500,20,20,21],['back',410,500,20,20,18],['top',450,450,40,40,16]],
    'FI 2040-4040 rounded @250 full: the walls keep their 2020 size, the top panel covers the 2040 bands it lies on');
  eq(sizes(buildAt({tier:'4040 rounded',coverage:'full'})),
    [['side-left',410,540,20,40,21],['side-right',410,540,20,40,21],['back',410,540,20,40,18],['top',450,450,40,40,16]],
    'FI 4040 rounded @250 full: the walls grow up and down over the 40 mm bands only');
  FRAME_TIERS.forEach(tier=>PANEL_COVERAGES.forEach(coverage=>{
    const model=buildAt({tier,coverage});
    const top=must(model.panels.find(item=>item.role==='top'),`${tier} ${coverage}: the top panel`);
    const round=rules.tiers[tier].verticalProfile==='4040-rounded'&&coverage==='full';
    eq(top.cornerRadiusMm,round?20:rules.panel.corner_radius,`${tier} ${coverage}: the top panel's corner radius`);
    model.panels.filter(item=>item.role!=='top').forEach(item=>eq(item.cornerRadiusMm,rules.panel.corner_radius,`${tier} ${coverage} ${item.role}: a wall keeps the sheet's corner`));
    // every hole clears the rounded corner: inside the arc by more than its own radius
    const r=top.cornerRadiusMm, cu=top.widthMm/2-r, cv=top.heightMm/2-r;
    top.holes.forEach(hole=>{
      const du=Math.abs(hole.u)-cu, dv=Math.abs(hole.v)-cv;
      if(du>0&&dv>0) ok(Math.hypot(du,dv)+top.holeDiaMm/2<r,`${tier} ${coverage}: a corner hole at (${r4(hole.u)}, ${r4(hole.v)}) clears the R${r} corner`);
    });
  }));
  eq(buildAt({tier:'4040',coverage:'full'}).panels.map(item=>item.holes.length),buildAt({tier:'4040'}).panels.map(item=>item.holes.length),
    'and the zigzag costs no screw: the same count per panel as the standard frame of the same build');

  // ── every hole on a real slot centre, the zigzag strict, the plate symmetric ──
  const lineOf=(item:FramePanel,hole:PanelHole)=>{
    const acrossU=item.widthMm/2-Math.abs(hole.u), acrossV=item.heightMm/2-Math.abs(hole.v);
    return {acrossU,acrossV,onU:acrossU<=item.marginUMm+1e-9,onV:acrossV<=item.marginVMm+1e-9};
  };
  let worstGap=Infinity;
  FRAME_FAMILIES.forEach(family=>FRAME_TIERS.forEach(tier=>PANEL_COVERAGES.forEach(coverage=>SCREW_SPACINGS.forEach(spacing=>{
    ([[250,250,250,0],[150,600,150,0],[337,300,400,100],[600,150,600,300]] satisfies [number,number,number,number][]).forEach(([build_x,build_y,build_z,top_hat_extra])=>{
      const model=buildAt({family,tier,coverage,spacing,build_x,build_y,build_z,top_hat_extra});
      const label=`${family} ${tier} ${coverage} ${spacing} @${build_x}x${build_y}x${build_z}+${top_hat_extra}`;
      const tierRule=rules.tiers[tier];
      model.panels.forEach(item=>{
        const radius=item.holeDiaMm/2;
        const grid=panelHoleGrid(item.widthMm,item.heightMm,rules,model.params.pitch);
        const uLines=panelHoleLines(item.marginUMm), vLines=panelHoleLines(item.marginVMm);
        const side:Record<'left'|'right'|'bottom'|'top',PanelHole[]>={left:[],right:[],bottom:[],top:[]};
        let loose=0, strayGrid=0, strayLine=0, outside=0;
        item.holes.forEach(hole=>{
          const where=lineOf(item,hole);
          if(where.onU) side[hole.u<0?'left':'right'].push(hole);
          if(where.onV) side[hole.v<0?'bottom':'top'].push(hole);
          if(!(Math.abs(hole.u)+radius<item.widthMm/2&&Math.abs(hole.v)+radius<item.heightMm/2)) outside++;
          if(where.onU&&!uLines.some(value=>Math.abs(where.acrossU-value)<1e-6)) strayLine++;
          if(where.onV&&!vLines.some(value=>Math.abs(where.acrossV-value)<1e-6)) strayLine++;
          if(where.onU&&!where.onV&&!grid.vs.some(value=>Math.abs(value-hole.v)<1e-6)) strayGrid++;
          if(where.onV&&!where.onU&&!grid.us.some(value=>Math.abs(value-hole.u)<1e-6)) strayGrid++;
          if(!where.onU&&!where.onV){
            const onRow=item.role.startsWith('side')&&model.params.gantry_row_v!==null&&Math.abs(hole.v-model.params.gantry_row_v)<1e-6
              &&grid.us.some(value=>Math.abs(value-hole.u)<1e-6);
            if(!onRow) loose++;
          }
        });
        side.left.sort((a,b)=>a.v-b.v); side.right.sort((a,b)=>a.v-b.v);
        side.bottom.sort((a,b)=>a.u-b.u); side.top.sort((a,b)=>a.u-b.u);
        eq([outside,strayLine,strayGrid,loose],[0,0,0,0],
          `${label} ${item.role}: every hole is inside the plate, on one of its edge's slot lines (${uLines.join('/')} across, ${vLines.join('/')} up) and on a lattice station - or it is the gantry row`);

        // the margins ARE the faces of the members behind the edges
        const face:[number,number]=item.role==='top'?[tierRule.band_w,tierRule.band_w]:[tierRule.verticalPanelFace,tierRule.band_h];
        eq([item.marginUMm,item.marginVMm],face.map(width=>panelMargin(width,model.params.coverage)),
          `${label} ${item.role}: the margins are the member faces the coverage law names`);

        // the count per edge is the interval law's, zigzag or not
        eq([side.left.length,side.right.length,side.bottom.length,side.top.length],[grid.ny+1,grid.ny+1,grid.nx+1,grid.nx+1],
          `${label} ${item.role}: ny + 1 holes down each column, nx + 1 along each row - the same count a single line would take`);

        // ALTERNATION, SYMMETRY and the CORNER RULE, edge by edge
        ([['left','u'],['right','u'],['bottom','v'],['top','v']] satisfies [keyof typeof side,'u'|'v'][]).forEach(([name,across])=>{
          const lines=across==='u'?uLines:vLines, intervals=across==='u'?grid.ny:grid.nx;
          const pattern=side[name].map(hole=>lines.findIndex(value=>Math.abs((across==='u'?item.widthMm/2-Math.abs(hole.u):item.heightMm/2-Math.abs(hole.v))-value)<1e-6));
          eq(pattern,Array.from({length:intervals+1},(_,i)=>zigzagLine(i,intervals,lines.length)),`${label} ${item.role} ${name}: the zigzag the law says`);
          eq(pattern,pattern.slice().reverse(),`${label} ${item.role} ${name}: and it reads the same from either corner`);
          eq([pattern[0],pattern[intervals]],[0,0],`${label} ${item.role} ${name}: both corners on the outer line`);
          eq(pattern.filter((value,i)=>i>0&&value===pattern[i-1]).length,lines.length<2?intervals:(intervals%2?1:0),
            `${label} ${item.role} ${name}: strict alternation but for the one central seam an odd interval count forces`);
        });

        // one hole per corner, on both outer lines
        const corners=item.holes.filter(hole=>{ const where=lineOf(item,hole); return where.onU&&where.onV; });
        eq(corners.length,4,`${label} ${item.role}: four corner holes, one per corner - never two crowding one`);
        eq(new Set(corners.map(hole=>`${r4(item.widthMm/2-Math.abs(hole.u))}|${r4(item.heightMm/2-Math.abs(hole.v))}`)).size,1,
          `${label} ${item.role}: the four are one point mirrored`);
        ok(corners.every(hole=>Math.abs(item.widthMm/2-Math.abs(hole.u)-inset)<1e-6&&Math.abs(item.heightMm/2-Math.abs(hole.v)-inset)<1e-6),
          `${label} ${item.role}: every corner hole is ${inset} mm in from both of its edges`);

        // nothing crowds anything: a corner, its two neighbours, the gantry row
        let closest=Infinity;
        for(let i=0;i<item.holes.length;i++) for(let j=i+1;j<item.holes.length;j++){
          const gap=Math.hypot(at(item.holes,i).u-at(item.holes,j).u,at(item.holes,i).v-at(item.holes,j).v);
          if(gap<closest) closest=gap;
        }
        ok(closest>item.holeDiaMm,`${label} ${item.role}: the closest two holes are ${r4(closest)} mm apart`);
        if(closest<worstGap) worstGap=closest;

        // the pattern is symmetric, which the SHARED side plate needs: the two
        // sides are one plate turned over, so a pattern not symmetric in u
        // would put the left frame's screws at different y from the right's
        const key=(list:readonly PanelHole[])=>list.map(hole=>`${r4(hole.u)}|${r4(hole.v)}|${hole.site}`).sort().join(' ');
        eq(key(item.holes.map(hole=>({...hole,u:-hole.u}))),key(item.holes),`${label} ${item.role}: mirrored left to right`);
        if(!item.role.startsWith('side')) eq(key(item.holes.map(hole=>({...hole,v:-hole.v}))),key(item.holes),`${label} ${item.role}: and top to bottom`);
      });
      eq(JSON.stringify(at(model.panels,0).holes),JSON.stringify(at(model.panels,1).holes),`${label}: the two side panels are still one plate`);
    });
  }))));
  console.log(`frame-model full-cover: closest two holes over every family, tier, coverage and spacing: ${r4(worstGap)} mm`);

  // ── the top panel's corners stay END sites, on a real core bore ──
  // A full-cover top panel moves its corner screw from the vertical's INNER
  // quadrant to its OUTER one. That is only an end site if the extrusion has a
  // core bore there, so it is read off the traced section rather than assumed.
  // The vertical is anchored at its inner corner with its section u and v
  // pointing INWARD (core/frame-placement.ts), so a panel hole that sits `d`
  // further out than the section centre sits at -d in section coordinates -
  // which is what puts a full-cover corner in the outer quadrant of the
  // square upright and the standard one in the inner quadrant.
  PANEL_COVERAGES.forEach(coverage=>FRAME_TIERS.forEach(tier=>{
    const model=buildAt({tier,coverage});
    const item=must(model.panels.find(panel=>panel.role==='top'),`FI ${tier} ${coverage}: the top panel`);
    const corners=item.holes.filter(hole=>hole.site==='end');
    eq(corners.length,4,`FI ${tier} ${coverage}: the top panel's four corner holes are end sites`);
    eq(item.holes.filter(hole=>hole.site!=='slot'&&hole.site!=='end').length,0,`FI ${tier} ${coverage}: and every other site is a slot`);
    eq(model.panels.filter(panel=>panel.role!=='top').every(panel=>panel.holes.every(hole=>hole.site==='slot')),true,
      `FI ${tier} ${coverage}: no wall panel has an end site - a wall bolts into slots all the way round`);
    const profile=rules.tiers[tier].verticalProfile, half=rules.tiers[tier].pv/2;
    const section=sectionOf(profile);
    corners.forEach(hole=>{
      const su=-(Math.abs(hole.u)-(model.params.h_len_x/2+half)), sv=-(Math.abs(hole.v)-(model.params.h_len_y/2+half));
      ok(inVoid(section,su,sv),`FI ${tier} ${coverage}: the top corner screw sits on a core bore of the ${profile} end, at section (${r4(su)}, ${r4(sv)})`);
      ok(!inVoid(section,su+2.6*(su<0?-1:1),sv+2.6*(sv<0?-1:1)),`FI ${tier} ${coverage}: and that bore is a bore - the metal is still there 2.6 mm further out`);
    });
  }));
  // The outside lip of the outer slot is present in the square section and
  // removed by the R20 trim. The inner slot still has its lip.
  const lip=(profile:ExtrusionProfile,v:number)=>inLoop(at(sectionOf(profile),0).points,-19.9,v);
  eq([lip('4040',-14),lip('4040-rounded',-14),lip('4040-rounded',14)],[true,false,true]);

  // ── the gaskets: mixed rings, and a strip that does not move ──
  {
    const ring=(extra:Partial<FrameInput>&Pick<FrameInput,'tier'>)=>buildAt({gasket:2,...extra}).gaskets.map(item=>[item.role,item.widthMm,item.heightMm,item.ringWidthMm,item.ringWidthVMm,item.holes.length,item.openHoles]);
    eq(ring({tier:'2040-4040',coverage:'full'}),
      [['side-left',450,500,40,20,18,3],['side-right',450,500,40,20,18,3],['back',450,500,40,20,18,0],['top',450,450,40,40,16,0]],
      'a 2040-4040 full-cover ring is 40 down its legs and 20 across its ends - and the top ring is 40 all round');
    eq(ring({tier:'4040',coverage:'full'}),
      [['side-left',450,540,40,40,18,3],['side-right',450,540,40,40,18,3],['back',450,540,40,40,18,0],['top',450,450,40,40,16,0]],
      'a 4040 full-cover ring is 40 all round on every panel');
    eq(ring({tier:'2020',coverage:'full'}),ring({tier:'2020'}),'and a 2020 ring is the 20 mm ring it always was');
    FRAME_FAMILIES.forEach(family=>FRAME_TIERS.forEach(tier=>PANEL_COVERAGES.forEach(coverage=>{
      const model=buildAt({family,tier,coverage,gasket:2});
      const label=`${family} ${tier} ${coverage}`;
      model.gaskets.forEach(item=>{
        const plate=must(model.panels.find(panel=>panel.role===item.role),`${label}: the ${item.role} panel`);
        eq([item.ringWidthMm,item.ringWidthVMm],[plate.marginUMm,plate.marginVMm],
          `${label} ${item.role}: the ring is the panel's own margin, so its inner edge stays on the member's inner face`);
        eq(item.holes.length+item.openHoles,plate.holes.length,`${label} ${item.role}: every panel hole is either cut in the ring or counted open`);
        const offRing=item.holes.filter(hole=>
          !(item.widthMm/2-Math.abs(hole.u)+item.holeDiaMm/2<=item.ringWidthMm+1e-9||item.heightMm/2-Math.abs(hole.v)+item.holeDiaMm/2<=item.ringWidthVMm+1e-9));
        eq(offRing.length,0,`${label} ${item.role}: every hole it carries is wholly on one of its two bands`);
        const perimeter=plate.holes.filter(hole=>{ const where=lineOf(plate,hole); return where.onU||where.onV; });
        eq(item.holes.length,perimeter.length,`${label} ${item.role}: which is every perimeter hole and no other`);
        eq(item.openHoles,plate.holes.length-perimeter.length,`${label} ${item.role}: and what is left open is the gantry row, nothing else`);
      });
    })));
    // THE GANTRY-ROW STRIP IS UNCHANGED. The gantry Y member is a 2040 on every
    // 40 mm tier and stands its 40 the way the frame is DEEP, so the face it
    // shows a side panel is its 20 mm side: one slot line, nothing further out.
    eq(rules.gasket.strip_width,rules.gantry_h,'the strip is the gantry member\'s 20 mm face, which full cover does not widen');
    (['2040-4040','2040-4040 rounded','4040','4040 rounded'] as const).forEach(tier=>{
      const strips=(coverage:PanelCoverage)=>buildAt({tier,coverage,gasket:2}).gasketStrips.map(item=>[item.role,item.lengthMm,item.widthMm,item.holes.length]);
      eq(strips('full'),strips('standard'),`${tier}: the same strip under a full-cover panel - 20 wide, one row of holes, the same length`);
      eq(strips('full'),[['side-left',370,20,3],['side-right',370,20,3]],`${tier}: 370 x 20 with three holes at the reference build`);
      eq(rules.tiers[tier].gantryProfile,'2040',`${tier}: which is a 2040 gantry member, standing its 20 against the panel`);
    });
    // the BOM tells two rings of one outline apart
    eq(buildAt({tier:'2040-4040',coverage:'full',gasket:2}).bom.filter(row=>row.kind==='gasket'),
      [{name:'Gasket 450x500 ring 40/20',kind:'gasket',quantity:3},{name:'Gasket 450x450 ring 40/40',kind:'gasket',quantity:1},{name:'Gasket strip 370x20',kind:'gasket',quantity:2}],
      'a ring that is not 20 all round says which it is, so a 450x450 wall ring and a 450x450 top ring stay two BOM lines');
    eq(buildAt({gasket:2,tier:'4040'}).bom.filter(row=>row.kind==='gasket').map(row=>row.name),['Gasket 410x500','Gasket 410x410','Gasket strip 370x20'],
      'and a standard ring keeps the plain name every fixture was counted on');
  }

  // ── what a full-cover frame buys, and what it does not ──
  eq(buildAt({tier:'4040',coverage:'full'}).fasteners,buildAt({tier:'4040'}).fasteners,'full cover buys not one extra screw or T-nut');
  eq(buildAt({tier:'2040-4040',coverage:'full'}).fasteners,{'M5x8 BHCS':76,'M5x10 BHCS':68,'T-nut M5':140},'FI 2040-4040 @250 full: 76 panel screws, 68 bracket screws, 140 T-nuts');
  eq(buildAt({tier:'4040',coverage:'full',spacing:'tight'}).panels.map(item=>item.holes.length),[33,33,28,24],
    'tight spacing and full cover together: the tighter pitch on the bigger panel, 33 / 33 / 28 / 24');
  eq(buildAt({tier:'4040',coverage:'full',spacing:'tight'}).panels.map(item=>[item.widthMm,item.heightMm]),[[450,540],[450,540],[450,540],[450,450]],
    'and the tighter spacing moves no edge');
  eq(buildAt({tier:'4040',coverage:'full',spacing:'tight'}).fasteners,{'M5x8 BHCS':118,'M5x10 BHCS':68,'T-nut M5':182},'its counts, screw for screw');
  eq(buildAt({tier:'4040',coverage:'full'}).bom.filter(row=>row.kind==='panel').map(row=>row.name),['Side panel','Back panel','Top panel'],
    'the panels are bought under the names they always were - one coverage per build, so no BOM is ambiguous');
  eq(buildAt({tier:'2020'}).params.coverage,DEFAULT_PANEL_COVERAGE,'a caller that names no coverage gets the standard panel');
  const bare=buildAt({tier:'4040'}), named=buildAt({tier:'4040',coverage:'standard'});
  eq(JSON.stringify({...named,input:null}),JSON.stringify({...bare,input:null}),'and naming the default changes nothing at all');
  { let threw=false; try{ buildAt({tier:'4040',coverage:'half' as unknown as import('./frame-model.js').PanelCoverage}); }catch{ threw=true; } ok(threw,'an unknown coverage is rejected'); }
}
});

test('a build buys and cuts exactly the frame pieces it draws, filed under the part each belongs to', async () => {
  const { frameBuild, frameBuildLines } = await import('./frame-build.js');
  const { frameCutFiles } = await import('./bom.js');
  const whole = frameBuild(null, {}, null, { ownGantry: false });
  const lines = frameBuildLines(whole);
  assert.deepEqual([...new Set(lines.map(line => line.include))].sort(), ['with_doors', 'with_frame', 'with_panels']);
  const panels = whole.placements.filter(item => item.kind === 'panel').length;
  assert.equal(lines.filter(line => / panel$/.test(line.name) && line.include === 'with_panels').reduce((sum, line) => sum + line.quantity, 0), panels, 'one panel line per drawn panel');
  const side = frameCutFiles(whole).find(file => file.name === 'Side panel.dxf');
  assert.ok(side, 'each plate has its cut file');
  const holes = whole.placements.find(item => item.kind === 'panel' && item.role === 'side-left')?.panel?.holes.length;
  assert.equal(side.text.match(/\nCIRCLE\n/g)?.length, holes, 'every hole of the plate is cut');
  assert.equal(side.quantity, 2, 'the two side panels are one file cut twice');
  assert.match(side.text, /^0\nSECTION\n[\s\S]*\nEOF\n$/);
  const bare = frameBuild(null, { with_panels: 'N', with_doors: 'N' }, null, { ownGantry: false });
  assert.deepEqual([...new Set(frameBuildLines(bare).map(line => line.include))], ['with_frame'], 'a part left out is neither bought');
  assert.deepEqual(frameCutFiles(bare), [], 'nor cut');
  const flushOff = frameBuild(null, { vertical: '44', horizontal: 'M', brackets: 'M', door: 'F', with_doors: 'N' }, null, { ownGantry: false });
  const extOff = frameBuild(null, { vertical: '44', horizontal: 'M', brackets: 'M', door: 'E', with_doors: 'N' }, null, { ownGantry: false });
  assert.deepEqual(frameBuildLines(flushOff), frameBuildLines(extOff), 'with Doors off, a lingering Flush door pick never swaps frame corner brackets');
  const rounded = frameBuild(null, { vertical:'44R', horizontal:'M', coverage:'F', gasket:'2' }, null, { ownGantry:true });
  assert.deepEqual(frameCutFiles(rounded).filter(file=>file.include==='with_panels').map(file=>file.name).sort(),
    ['Back panel.dxf','Gasket 410x540 ring 20/40.dxf','Gasket 450x450 ring 40/40.dxf','Gasket strip 370x20.dxf','Side panel.dxf','Top panel.dxf'],
    'full cover on round verticals covers the 40 mm bands: the walls grow up and down, the top both ways');
  assert.equal(frameBuildLines(rounded).find(line=>line.name==='EXT-B-2040-370'&&line.include==='with_frame')?.quantity,2);
});

test('omitting the top panel removes only the top plate, gasket, fasteners, BOM line, DXF and STEP piece while keeping side and back panels identical', async () => {
  const { frameBuild, frameBuildLines } = await import('./frame-build.js');
  const { frameCutFiles } = await import('./bom.js');
  const { frameHardware } = await import('./frame-hardware.js');
  const { framePlacements } = await import('./frame-placement.js');
  const { frameStepParts } = await import('./step-assembly/adapters/frame.js');
  const { applyMods } = await import('../pipeline/build_printer_projects.ts');
  const { resolveBuildConfig } = await import('./build-lanes.js');

  for (const family of ['FI', 'FL'] as const) {
    for (const coverage of ['standard', 'full'] as const) {
      const tier: FrameTier = coverage === 'full' ? '4040' : '2020';
      const input = { family, tier, build_x: 250, build_y: 250, build_z: 250, top_hat_extra: 0, coverage, gasket: 2 as const };
      const withTop = buildFrameModel(input);
      const explicitTop = buildFrameModel({ ...input, topPanel: true });
      assert.equal(JSON.stringify({ ...explicitTop, input: null }), JSON.stringify({ ...withTop, input: null }), `${family} ${coverage}: default matches explicit topPanel true`);
      const noTop = buildFrameModel({ ...input, topPanel: false });
      assert.deepEqual(noTop.panels.map(p => p.role), ['side-left', 'side-right', 'back']);
      assert.deepEqual(noTop.panels, withTop.panels.filter(p => p.role !== 'top'), `${family} ${coverage}: side and back panels stay identical`);
      assert.deepEqual(noTop.gaskets, withTop.gaskets.filter(g => g.role !== 'top'), `${family} ${coverage}: side and back gaskets stay identical`);
      assert.deepEqual(noTop.gasketStrips, withTop.gasketStrips, `${family} ${coverage}: gantry-row gasket strips stay identical`);
      const topPanel = must(withTop.panels.find(p => p.role === 'top'), 'top panel');
      const topSlotHoles = topPanel.holes.filter(h => h.site === 'slot').length;
      assert.equal(must(withTop.fasteners[withTop.params.panelScrew], 'with top screws') - must(noTop.fasteners[noTop.params.panelScrew], 'no top screws'), topPanel.holes.length, `${family} ${coverage}: drops top panel screws`);
      assert.equal(withTop.fasteners['T-nut M5'] - noTop.fasteners['T-nut M5'], topSlotHoles, `${family} ${coverage}: drops top panel slot T-nuts`);
      assert.equal(noTop.bom.some(row => row.name.startsWith('Top panel')), false);
      const places = framePlacements(noTop);
      assert.equal(places.some(p => p.role === 'top'), false);
      assert.equal(frameHardware(noTop, places).some(h => h.owner.startsWith('panel-top|')), false);
    }
  }
  assert.throws(() => buildFrameModel({ tier: '2020', build_x: 250, build_y: 250, build_z: 250, top_hat_extra: 0, topPanel: 'no' as unknown as boolean }), RangeError);

  const fullBuild = frameBuild(null, { vertical: '44R', horizontal: 'M', coverage: 'F', gasket: '2', top_panel: 'Y' }, null, { ownGantry: true });
  const defaultBuild = frameBuild(null, { vertical: '44R', horizontal: 'M', coverage: 'F', gasket: '2' }, null, { ownGantry: true });
  assert.deepEqual(frameBuildLines(fullBuild), frameBuildLines(defaultBuild), 'explicit top_panel Y stays identical to omitted');
  assert.deepEqual(frameCutFiles(fullBuild), frameCutFiles(defaultBuild));

  const openTop = frameBuild(null, { vertical: '44R', horizontal: 'M', coverage: 'F', gasket: '2', top_panel: 'N' }, null, { ownGantry: true });
  assert.equal(frameBuildLines(openTop).some(line => line.name.startsWith('Top panel')), false);
  assert.deepEqual(frameCutFiles(openTop).filter(file => file.include === 'with_panels').map(file => file.name).sort(),
    ['Back panel.dxf', 'Gasket 410x540 ring 20/40.dxf', 'Gasket strip 370x20.dxf', 'Side panel.dxf']);
  const stepParts = frameStepParts(openTop, {});
  assert.equal(stepParts.extrusions.some(item => item.role === 'top'), false, 'STEP export omits the top panel and its gasket');
  assert.deepEqual(stepParts.extrusions.filter(item => item.role === 'side-left' || item.role === 'side-right' || item.role === 'back').map(item => item.role).sort(),
    ['back', 'back', 'side-left', 'side-left', 'side-left', 'side-right', 'side-right', 'side-right']);

  const modTree = {
    tabs: [{ id: 'frame', label: 'Frame' }, { id: 'panels', label: 'Panels' }],
    axes: [
      { id: 'with_frame', tab: 'frame', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      { id: 'with_panels', tab: 'panels', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      { id: 'top_panel', tab: 'panels', values: [{ code: 'Y', default: true }, { code: 'N' }] },
    ],
    codeOrder: ['with_frame', 'with_panels', 'top_panel'],
    rows: [
      { id: 'opt_with_frame_N', kind: 'option', optAxis: 'with_frame', optCode: 'N', cells: { with_panels: { Y: 'out' } } },
      { id: 'opt_top_panel_Y', kind: 'option', optAxis: 'top_panel', optCode: 'Y', cells: {} },
      { id: 'opt_top_panel_N', kind: 'option', optAxis: 'top_panel', optCode: 'N', cells: {} },
    ],
  };
  applyMods(modTree, [{ project: 'top-lid', part: 'top_lid', label: 'Top lid', requires: ['frame'], pin: {}, allows: { top_panel: ['N'] } }]);
  const withLid = resolveBuildConfig(modTree, { with_frame: 'Y', with_panels: 'Y', top_panel: 'Y', with_top_lid: 'Y' });
  const withoutLid = resolveBuildConfig(modTree, { with_frame: 'Y', with_panels: 'Y', top_panel: 'Y', with_top_lid: 'N' });
  assert.equal(withLid['top_panel'], 'N', 'a mounted top add-on turns off the frame top panel through allows');
  assert.equal(withoutLid['top_panel'], 'Y', 'without the add-on the frame keeps its top panel');
  assert.deepEqual(frameBuild(modTree, withLid, null, { ownGantry: false }).model.panels.map(p => p.role), ['side-left', 'side-right', 'back']);
  assert.deepEqual(frameBuild(modTree, withoutLid, null, { ownGantry: false }).model.panels.map(p => p.role), ['side-left', 'side-right', 'back', 'top']);
});
