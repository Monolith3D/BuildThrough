// A local frame context (core/frame-context.ts): the generated frame and panels around one corner or edge, resolved
// for a gantry build through the frame tree, cut to its region by the frame's own engine.
//
// The host build answers what it shares with the frame tree, the scene chooses only frame questions, and a combination
// the tree does not offer is refused (a flush door on 2020 verticals). The region reads the same at every corner and
// size, extrusions are swept only its length, plates are cut along it and never through a hole. The Printer's rear bar
// law holds (FT 4 mm out, NP flush), a comparison is a named other build, and a panel standoff is the scene's alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameTree, withHost } from './frame-tree.support.ts';
import { buildConfigAllowed } from './build-lanes.js';
import type { BuildMatrix } from './build-lanes.js';
import { frameContextConfig, frameContextInput, frameContextParts, frameContextRegionBox, frameContextSpecProblems } from './frame-context.js';
import type { FrameContextSpec } from './frame-context.js';
import { panelLoops, panelWindowLoops, panelWindowOutline } from './frame-geometry.js';
import { buildFrameModel } from './frame-model.js';
import { at, must } from './checked.js';
import { framePlacements } from './frame-placement.js';

// The frame questions and the host's (core/frame-tree.support.ts), with the rule-outs the frame's code tables imply.
const frames=withHost(frameTree()) as BuildMatrix;
const flAwd={type:'FL',drive:'A',material:'M',belt:'9',zmat:'H',ztype:'S',shortshaft:'0',protrusion:'AL',xend:'Y',yend:'Y',build_x:250,build_y:250};
const fiRearNp={...flAwd,type:'FI',zmat:'P',protrusion:'FR'};
const resolved=(host:Record<string,unknown>,choices:Record<string,string>={},compare:Record<string,string>={})=>{
  const r=frameContextConfig(frames,host,choices,compare);
  assert.ok(r.config,r.problems.join('; '));
  return r.config;
};
const partsAt=(host:Record<string,unknown>,spec:Omit<FrameContextSpec,'inputs'>,choices:Record<string,string>={},compare:Record<string,string>={},x=250,y=250)=>
  frameContextParts({...frameContextInput(frames,resolved(host,choices,compare)),build_x:x,build_y:y},spec);

test('the host answers its shared questions, a scene only frame questions, and the tree decides what is offered',()=>{
  const config=resolved(flAwd,{vertical:'44',horizontal:'M',door:'E'});
  assert.equal(config['family'],'FL','the host gantry type is the frame family');
  assert.equal(config['protrusion'],'AL');
  assert.ok(buildConfigAllowed(frames,config));
  // 4040 verticals alone: the tree settles the horizontal the scene left open.
  assert.equal(resolved(flAwd,{vertical:'44'})['horizontal'],'24');
  const flush2020=frameContextConfig(frames,flAwd,{vertical:'20',door:'F'});
  assert.equal(flush2020.config,null,'a flush door on 2020 verticals is not a frame the tree offers');
  assert.match(flush2020.problems.join(),/does not offer/);
  assert.match(frameContextConfig(frames,flAwd,{protrusion:'NO'}).problems.join(),/host build's own answer/);
  assert.match(frameContextConfig(frames,flAwd,{door:'X'}).problems.join(),/not a value/);
  assert.match(frameContextConfig(frames,flAwd,{colour:'red'}).problems.join(),/not a question/);
  assert.match(frameContextConfig(frames,flAwd,{doorprofile:'15'}).problems.join(),/not a question with the other answers/);
});

test('a region reads the same at every corner and size, around the inner corner at the gantry plane',()=>{
  const params=buildFrameModel({tier:'2020',family:'FL',build_x:300,build_y:250,build_z:250,top_hat_extra:0}).params;
  const region={from:[-10,-20,-5] as [number,number,number],to:[30,40,5] as [number,number,number]};
  const right=frameContextRegionBox({at:'front-right',...region},params), left=frameContextRegionBox({at:'rear-left',...region},params);
  assert.deepEqual(right,{min:[params.h_len_x/2-10,-params.h_len_y/2-40,-5],max:[params.h_len_x/2+30,-params.h_len_y/2+20,5]});
  assert.deepEqual(left,{min:[-right.max[0],-right.max[1],-5],max:[-right.min[0],-right.min[1],5]},'the rear-left corner mirrors the front-right one');
  assert.deepEqual(frameContextRegionBox({at:'rear',...region},params),{min:[-10,params.h_len_y/2-20,-5],max:[30,params.h_len_y/2+40,5]});
});

test('the front FT corner: the 4040 vertical and external door swept and cut to the region, never the whole printer',()=>{
  const spec={region:{at:'front-right' as const,from:[-60,-60,-25] as [number,number,number],to:[60,60,25] as [number,number,number]},subjects:['door-vertical']};
  const {parts,unsupported,region}=partsAt(flAwd,spec,{vertical:'44',horizontal:'M',door:'E'});
  assert.deepEqual(unsupported,[]);
  const byKey=new Map(parts.map(p=>[p.key,p]));
  const vertical=byKey.get('member|vertical|front-right');
  assert.ok(vertical&&vertical.profile==='4040');
  assert.equal(vertical.lengthMm,50,'swept only the region\'s 50 mm');
  assert.deepEqual([vertical.bbox.min[2],vertical.bbox.max[2]],[-25,25]);
  assert.ok(byKey.get('door-member|door-vertical|right')?.subject,'the door vertical is the subject');
  // A section is never cut across, so a part reaching into the region keeps its whole section (at most a 40 mm
  // profile), and a rail's cut moves out past a hole by its counterbore and clearance: nothing else lies outside.
  for(const p of parts) for(let i=0;i<3;i++){
    assert.ok((p.bbox.min[i] as number)>=(region.min[i] as number)-40&&(p.bbox.max[i] as number)<=(region.max[i] as number)+40,p.key);
    assert.ok((p.bbox.max[i] as number)>(region.min[i] as number)&&(p.bbox.min[i] as number)<(region.max[i] as number),p.key+' reaches into the region');
  }
  assert.ok(!parts.some(p=>p.pos==='front-left'||p.pos==='left'),'nothing of the other side');
  const side=byKey.get('panel|side-right|right');
  assert.ok(side?.window&&side.panel,'the side panel is cut, not shown whole');
  // The cut never crosses a hole: every hole is wholly in or wholly out of the window, and the loops build.
  const r=side.panel.holeDiaMm/2, w=side.window;
  for(const h of side.panel.holes){
    const inside=h.u-r>=w.u[0]&&h.u+r<=w.u[1]&&h.v-r>=w.v[0]&&h.v+r<=w.v[1], outside=h.u+r<=w.u[0]||h.u-r>=w.u[1]||h.v+r<=w.v[0]||h.v-r>=w.v[1];
    assert.ok(inside||outside,`hole ${h.u},${h.v}`);
  }
  assert.ok(panelWindowLoops(side.panel,w).length>=1);
});

test('a plate window keeps the plate\'s own fillet where the region keeps its corner, and cuts straight elsewhere',()=>{
  const panel={widthMm:100,heightMm:80,thicknessMm:3,cornerRadiusMm:3,holeDiaMm:5.5,holes:[{u:40,v:30,site:'slot' as const},{u:-40,v:-30,site:'slot' as const}]};
  const loops=panelWindowLoops(panel,{u:[0,60],v:[0,50]});
  assert.equal(loops.filter(l=>l.kind==='hole').length,1,'the hole inside is kept, the one outside is not drawn');
  const outer=at(loops,0).points;
  assert.ok(outer.some(p=>p.smooth),'the kept corner is the plate\'s fillet');
  assert.ok(Math.abs(Math.min(...outer.map(p=>p.u)))<1e-9&&Math.abs(Math.min(...outer.map(p=>p.v)))<1e-9,'cut straight on the window edges');
  assert.ok(at(loops,0).areaMm2<at(panelLoops(panel),0).areaMm2/3);
  assert.throws(()=>panelWindowLoops(panel,{u:[38,60],v:[0,50]}),/cuts through the hole/);
});

test('the rear: the Printer holds the bar flush on NP and 4 mm out on FT, and a comparison is the other build by name',()=>{
  const spec={region:{at:'rear' as const,from:[-40,-30,-20] as [number,number,number],to:[40,50,20] as [number,number,number]}};
  const bar=(compare:Record<string,string>={})=>partsAt(fiRearNp,spec,{},compare).parts.find(p=>p.key==='member|rear|rear');
  const np=bar(), ft=bar({protrusion:'AL'});
  assert.ok(np&&ft);
  const plane=buildFrameModel({tier:'2020',family:'FI',build_x:250,build_y:250,build_z:250,top_hat_extra:0}).params.h_len_y/2;
  assert.equal(np.bbox.min[1],plane,'NP: the rear bar flush on the uprights');
  assert.equal(ft.bbox.min[1],plane+4,'FT: 4 mm out');
  assert.equal(frameContextInput(frames,resolved(fiRearNp)).rearShiftMm,0);
  assert.match(frameContextConfig(frames,fiRearNp,{},{vertical:'44'}).problems.join(),/answers a question the host build shares/);
});

test('the rear FT panel spaced out 6 mm is the scene\'s own, through the panel owner, and a gasketed panel cannot take it',()=>{
  const host={...flAwd,type:'FI',zmat:'P'};
  const spec={region:{at:'rear-right' as const,from:[-60,-60,-25] as [number,number,number],to:[60,60,25] as [number,number,number]}};
  const back=(standoff?:Record<string,number>)=>partsAt(host,{...spec,...(standoff?{standoff}:{})}).parts.find(p=>p.key==='panel|back|rear');
  const flat=back(), spaced=back({back:6});
  assert.ok(flat&&spaced);
  assert.equal(spaced.bbox.min[1]-flat.bbox.min[1],6);
  const model=buildFrameModel({tier:'2020',family:'FI',build_x:250,build_y:250,build_z:250,top_hat_extra:0,gasket:2});
  assert.throws(()=>framePlacements(model,{standoff:{back:6}}),/gasket/);
  assert.deepEqual(framePlacements(buildFrameModel({tier:'2020',family:'FI',build_x:250,build_y:250,build_z:250,top_hat_extra:0})),
    framePlacements(buildFrameModel({tier:'2020',family:'FI',build_x:250,build_y:250,build_z:250,top_hat_extra:0}),{}),'no standoff, the frame law as it was');
});

test('a sequence record is checked by the same law the Builder draws by',()=>{
  const input={...frameContextInput(frames,resolved(flAwd))};
  const good={region:{at:'front-right',from:[-1,-1,-1],to:[1,1,1]},inputs:[{when:{type:['FL']},input}]};
  assert.deepEqual(frameContextSpecProblems(good),[]);
  assert.ok(frameContextSpecProblems({...good,region:{at:'middle',from:[0,0,0],to:[1,1,1]}}).length);
  assert.ok(frameContextSpecProblems({...good,standoff:{door:6}}).length,'the door is not a panel a scene stands off');
  assert.ok(frameContextSpecProblems({...good,inputs:[]}).length);
});

test('a record whose frame inputs the frame law cannot draw is refused, every input of it, not only the one drawn first',()=>{
  const input=frameContextInput(frames,resolved(flAwd));
  const record=(second:Record<string,unknown>)=>({region:{at:'front-right',from:[-1,-1,-1],to:[1,1,1]},inputs:[{when:{type:['FL']},input},{when:{type:['FI']},input:{...input,family:'FI',...second}}]});
  assert.deepEqual(frameContextSpecProblems(record({})),[],'two sound inputs');
  for(const [change,why] of [
    [{tier:'unsupported'},/tier "unsupported" is not one of the frame's/],
    [{build_z:null},/build_z null must be a positive number/],
    [{build_z:-5},/build_z -5 must be a positive number/],
    [{door:'sliding'},/door "sliding" is not one of the frame's/],
    [{panelThickness:4},/panelThickness 4 is not one of the frame's/],
    [{top_hat_extra:-1},/top_hat_extra -1 must be a non-negative number/],
    [{rearShiftMm:'4'},/rearShiftMm "4" must be a finite number/],
    [{topPanel:'no'},/topPanel "no" must be true or false/],
  ] as const){
    const problems=frameContextSpecProblems(record(change));
    assert.ok(problems.some(p=>p.startsWith('context.inputs[1].input: ')&&why.test(p)),JSON.stringify(change)+': '+problems.join('; '));
  }
  assert.deepEqual(frameContextSpecProblems(record({topPanel:false})),[],'optional topPanel false is accepted by frame-context validation');
  // A standoff on a panel with a gasket under it is a frame the placement law refuses: refused before it is drawn.
  const gasketed={region:{at:'rear',from:[-1,-1,-1],to:[1,1,1]},standoff:{back:6},inputs:[{when:{type:['FI']},input:{...input,family:'FI',gasket:2}}]};
  assert.ok(frameContextSpecProblems(gasketed).some(p=>/frame law refuses it at .*gasket/.test(p)));
});

test('a window that crosses only a fillet the plate does not have is no piece, and what a cut keeps is its box',()=>{
  const panel={widthMm:100,heightMm:80,thicknessMm:3,cornerRadiusMm:3,holeDiaMm:5.5,holes:[]};
  // The plate's rectangle reaches (50, 40); its rounded corner leaves nothing in the last 0.7 mm square there.
  assert.deepEqual(panelWindowOutline(panel,{u:[49.3,50],v:[39.3,40]}),[],'nothing of the plate in the corner the fillet took');
  assert.throws(()=>panelWindowLoops(panel,{u:[49.3,50],v:[39.3,40]}),/leaves no plate/,'the mesh refuses it, so nothing may ask');
  assert.ok(panelWindowOutline(panel,{u:[40,50],v:[30,40]}).length>=3,'a larger window keeps part of the plate');
  // Fixed-gantry AWD rear FT build, 4040 verticals, external door, back panel 6 mm out: the
  // region's corner of the back panel is only fillet, so the back panel is left out and the rest of the region is drawn.
  const host={...flAwd,type:'FI',zmat:'P',protrusion:'AL'};
  const {parts}=partsAt(host,{region:{at:'rear-left',from:[19.3,-20,139.3],to:[80,60,200]},standoff:{back:6}},{vertical:'44',horizontal:'M',door:'E'});
  assert.ok(!parts.some(p=>p.key==='panel|back|rear'),'no back panel piece that holds no plate');
  assert.ok(parts.some(p=>p.key==='member|vertical|rear-left'),'the vertical is still drawn');
  for(const p of parts) if(p.panel&&p.window){
    const kept=panelWindowOutline(p.panel,p.window);
    assert.ok(kept.length>=3,p.key+' keeps part of its plate');
    assert.doesNotThrow(()=>panelWindowLoops(must(p.panel,'its plate'),must(p.window,'its window')),p.key);
  }
  const side=must(parts.find(p=>p.key==='panel|side-left|left'),'the side panel piece');
  assert.ok(side.bbox.max[1]<205,'its box is what the fillet leaves, not the window');
});
