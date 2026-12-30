// The views a person can make with the view gizmo (core/gizmo-views.ts): the set, its names, its
// quaternions against the Builder's own gizmo math done with three.js, and the level rule and grounds.
import { at, must } from './checked.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
globalThis.location=(({search:'',pathname:'/builder.html'} as unknown) as Location);
globalThis.window=(({} as unknown) as Window & typeof globalThis);

const THREE=await import('three');
const { ISO }=await import('./constants.js');
const g=await import('./gizmo-views.js');
type Quat=[number,number,number,number];

test('each side ground has a callable level above-work three-axis corner',()=>{
  for(const face of ['BACK','FRONT','LEFT','RIGHT'] as const){
    const names=g.groundViews(face).filter(name=>{
      const q=must(g.gizmoView(name), 'q');
      const eye=g.qrotate([-q[0],-q[1],-q[2],q[3]],g.GIZMO_CAMERA);
      return Math.min(...eye.map(Math.abs))>0.3&&eye.reduce((sum,v,i)=>sum+v*at(g.groundUp(face), i),0)>0.3;
    });
    assert.ok(names.length>0,`${face} needs an above-work corner`);
    for(const name of names){
      assert.ok(g.viewLevel(must(g.gizmoView(name), 'the answer of gizmoView'),face).level,name);
      assert.equal(g.gizmoViewName(must(g.gizmoView(name), 'the answer of gizmoView')),name);
    }
  }
});

test('every view the gizmo makes, once, by a name that makes it',()=>{
  const views=g.gizmoViews();
  assert.equal(views.filter(v=>!v.name.startsWith('GROUND(')).length,264,'all legacy recipes survive');
  assert.equal(crypto.createHash('sha256').update(JSON.stringify(views.filter(v=>!v.name.startsWith('GROUND(')))).digest('hex'),
    'c19d2070da3cddbba4c45ec05743759ad00d475f5e4857eba7028996068fbafe','legacy names and rotations are byte-identical');
  assert.ok(views.length>264,'ground-aware states extend the catalogue');
  assert.equal(new Set(views.map(v=>v.name)).size,views.length,'one name a view');
  for(const v of views){
    assert.ok(Math.abs(Math.hypot(...v.r)-1)<1e-5,v.name);
    const again=g.gizmoView(v.name);
    assert.ok(again&&g.qangle(again,v.r)<1e-6,`${v.name} makes its view`);
    assert.equal(g.gizmoViewName(v.r),v.name);
  }
  // Home, the 26 cells, their rolls: every one of them a single-token name.
  const single=views.filter(v=>!v.name.startsWith('GROUND(')&&!v.name.includes(' '));
  assert.equal(single.length,108);
  assert.deepEqual(g.gizmoView('HOME'),[0,0,0,1]);
  assert.equal(g.GIZMO_CELLS.length,26);
  assert.ok(views.every(v=>!v.name.includes(' then ')),'a cell clicked from any view makes a named view');
  // Names are read without regard to case, and nothing else is a view.
  assert.deepEqual(g.gizmoView('front+right+top'),g.gizmoView('FRONT+RIGHT+TOP'));
  for(const bad of ['','FRONT+FRONT','front-top','TOP@R45','TOP twist',[0,0,0,1] as unknown as string]) assert.equal(g.gizmoView(bad),null,String(bad));
  // A free quaternion off every gizmo view is no view of the set.
  assert.equal(g.gizmoViewName([0.2798,0.3647,0.1159,0.8805]),null);
  assert.equal(g.gizmoViewName([0,0,0,0]),null);
  assert.equal(g.gizmoViewName({r:[Number.NaN,0,0,1]}),null);
  // A flipped view applies CAD FLIPY under the -90 deg X pivot, which equals a 180 deg Z turn in scene space.
  const pq=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),-Math.PI/2);
  const flipY=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI);
  for(const name of ['FRONT+TOP','FRONT+BOTTOM@R180','RIGHT+TOP']){
    const r=g.gizmoView(name) as Quat;
    const eff=new THREE.Quaternion(...r).multiply(pq).multiply(flipY).multiply(pq.clone().invert());
    assert.ok(g.qangle(g.viewTurn({r,f:1}),[eff.x,eff.y,eff.z,eff.w])<1e-5,name);
  }
  const rounded=[0,0,0,0.9994] as Quat;
  assert.ok(Math.abs(Math.hypot(...g.viewTurn(rounded))-1)<1e-6);
  assert.equal(g.gizmoViewName(rounded),'HOME');
});

test('a cell clicked, and a quarter turn, are the Builder gizmo\'s own turns',()=>{
  // The Builder's orientToView and spinWorld with a three.js camera at the home direction (authoring/builder-app-runtime.ts).
  const camera=new THREE.PerspectiveCamera();
  camera.position.copy(ISO); camera.up.set(0,1,0); camera.lookAt(0,0,0); camera.updateMatrixWorld();
  const e=camera.matrixWorld.elements, sr=new THREE.Vector3(e[0],e[1],e[2]), su=new THREE.Vector3(e[4],e[5],e[6]), cd=ISO.clone().normalize();
  const dirFromTP=(th:number,ph:number)=>{ const t=th*Math.PI/180, p=Math.min(179.5,Math.max(0.5,ph))*Math.PI/180; return new THREE.Vector3(Math.sin(p)*Math.sin(t),Math.cos(p),Math.sin(p)*Math.cos(t)); };
  const orientToView=(from:InstanceType<typeof THREE.Quaternion>,th:number,ph:number)=>{
    const r=from.clone(), w=dirFromTP(th,ph).applyQuaternion(r);
    r.premultiply(new THREE.Quaternion().setFromUnitVectors(w,cd));
    let best:InstanceType<typeof THREE.Vector3>|null=null, bs=-1e9;
    for(const axes of [[[0,1,0]],[[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]]] as [number,number,number][][]){
      for(const ax of axes){ const v=new THREE.Vector3(...ax).applyQuaternion(r); const p=v.addScaledVector(cd,-v.dot(cd)); if(p.lengthSq()<0.05) continue; const s=p.dot(su)/p.length(); if(s>bs){ bs=s; best=p.clone(); } }
      if(best) break;
    }
    if(best) r.premultiply(new THREE.Quaternion().setFromAxisAngle(cd,Math.atan2(best.dot(sr),best.dot(su))));
    return r;
  };
  const starts:Quat[]=[[0,0,0,1],g.gizmoView('FRONT+LEFT tip-up') as Quat,g.gizmoView('RIGHT@R90') as Quat];
  for(const from of starts) for(const cell of g.GIZMO_CELLS){
    const theirs=orientToView(new THREE.Quaternion(...from),cell.th,cell.ph).toArray();
    // A top or bottom view squares up on whichever side is most upward: where two sides are equally so,
    // either is the gizmo's, and both are views of the set.
    if(cell.name==='TOP'||cell.name==='BOTTOM'){ assert.ok(g.gizmoViewName(theirs)&&g.gizmoViewName(g.clickCell(from,cell.th,cell.ph)),cell.name); continue; }
    assert.ok(g.qangle(g.clickCell(from,cell.th,cell.ph),theirs)<1e-3,`${cell.name} from ${from.join()}`);
  }
  const spin=new THREE.Quaternion().setFromAxisAngle(su,-Math.PI/2).multiply(new THREE.Quaternion(...(g.gizmoView('FRONT') as Quat)));
  assert.ok(g.qangle(g.gizmoView('FRONT spin-left') as Quat,spin.toArray())<1e-3);
});

test('every cell lands upright, and a ground leaves the views that keep its work standing',()=>{
  for(const cell of g.GIZMO_CELLS) assert.ok(g.viewLevel(g.gizmoView(cell.name) as Quat).level,cell.name);
  assert.ok(g.viewLevel([0,0,0,1]).level,'home');
  assert.equal(g.viewLevel(g.gizmoView('FRONT@R90') as Quat).level,false,'a rolled view lays the machine on its side');
  assert.equal(Math.round(g.viewLevel(g.gizmoView('FRONT@R90') as Quat).tiltDeg),90);
  // Work lying on its left face stands up with its right face up: the front view rolled a quarter.
  assert.ok(g.viewLevel(g.gizmoView('FRONT@R90') as Quat,'LEFT').level||g.viewLevel(g.gizmoView('FRONT@R270') as Quat,'LEFT').level);
  for(const face of ['TOP','BOTTOM','FRONT','BACK','LEFT','RIGHT'] as const){
    const names=g.groundViews(face);
    assert.ok(names.length>=50,`${face}: ${names.length}`);
    for(const name of names) assert.ok(g.viewLevel(g.gizmoView(name) as Quat,face).level,`${face} ${name}`);
  }
  // Straight down the up axis is exempt: the top view of work on the floor.
  assert.ok(g.viewLevel(g.gizmoView('TOP') as Quat).exempt);
});

test('a write takes only a gizmo view: a quaternion that is one by its name, any other turn refused with the nearest views',()=>{
  // An expression is kept as written, single spaced.
  assert.deepEqual(g.authoredGizmoView('  TOP@R90   spin-left '),{view:'TOP@R90 spin-left'});
  assert.ok('refused' in g.authoredGizmoView('FRONT twist'));
  // A quaternion within the name tolerance of a gizmo view, either sign, is stored as that view's name.
  const corner=g.gizmoView('FRONT+RIGHT+TOP') as Quat;
  const nudged=g.qmul(g.qaxis([0,1,0],0.2*Math.PI/180),corner);
  assert.deepEqual(g.authoredGizmoView({r:nudged}),{view:'FRONT+RIGHT+TOP'});
  assert.deepEqual(g.authoredGizmoView({r:corner.map(v=>-v)}),{view:'FRONT+RIGHT+TOP'});
  // A free turn (a drag on the cube) is refused, naming the three nearest gizmo views closest first.
  const free=g.qmul(g.qaxis([0,1,0],20*Math.PI/180),g.gizmoView('FRONT') as Quat);
  const got=g.authoredGizmoView({r:free});
  assert.ok('refused' in got);
  if('refused' in got){ assert.equal(got.nearest.length,3); assert.match(got.refused,/not a view the gizmo makes/); }
  const near=g.nearestGizmoViews(free);
  assert.equal(near.length,3);
  assert.ok(near.every((v,i)=>i===0||v.deg>=(near[i-1]?.deg??0)),'closest first');
  assert.ok(near.every(v=>g.gizmoView(v.name)),'every one named is a gizmo view');
  assert.equal(g.isGizmoView({r:free}),false);
  assert.equal(g.isGizmoView({r:nudged}),true);
  assert.equal(g.isGizmoView('BACK+LEFT+TOP'),true);
  // A bare array or a non-unit quaternion is no view.
  for(const bad of [corner,{r:[0,0,0,2]},{r:[0,0,1]},{r:corner,f:1}]) assert.ok('refused' in g.authoredGizmoView(bad),JSON.stringify(bad));
});

test('a stage cover is seen square: a face or a face with its top or bottom edge, rolled 0 or 180, no quarter turn',()=>{
  for(const name of ['FRONT','BACK','LEFT','RIGHT','TOP','BOTTOM','FRONT+TOP','BACK+TOP','LEFT+TOP','RIGHT+TOP','FRONT@R180','RIGHT+TOP@R0','GROUND(BOTTOM):FRONT+TOP','GROUND(LEFT):FRONT','GROUND(LEFT):FRONT+RIGHT','GROUND(FRONT):BACK+LEFT','GROUND(BACK):TOP@R180','GROUND(TOP):FRONT+BOTTOM','front+top'])
    assert.ok(g.coverViewName(name),name);
  // Corners, side-to-side vertical edges, quarter rolls and quarter turns turn the unit's level edges into diagonals.
  // On a side ground the work's vertical is another axis: GROUND(LEFT):FRONT+TOP looks down a vertical edge of the work.
  for(const name of ['HOME','FRONT+BOTTOM','RIGHT+BOTTOM','FRONT+RIGHT+TOP','BACK+LEFT+BOTTOM','FRONT+LEFT','BACK+RIGHT','FRONT@R90','TOP@R270','FRONT tip-up','GROUND(LEFT):FRONT+LEFT+TOP','GROUND(LEFT):FRONT+TOP','GROUND(FRONT):LEFT+TOP','FRONT twist'])
    assert.equal(g.coverViewName(name),null,name);
  // The cells, read on the declared ground: a face, or a face with the edge toward the work's up face, never toward the ground.
  const faces=['FRONT','BACK','LEFT','RIGHT','TOP','BOTTOM'];
  const sorted=(list:string[])=>[...list].sort();
  assert.deepEqual(sorted(g.coverCells('BOTTOM')),sorted([...faces,'FRONT+TOP','BACK+TOP','LEFT+TOP','RIGHT+TOP']));
  // Lying on its LEFT side, the work's top is RIGHT: FRONT+RIGHT is the square cover, FRONT+TOP shows diagonals.
  assert.deepEqual(sorted(g.coverCells('LEFT')),sorted([...faces,'FRONT+RIGHT','BACK+RIGHT','RIGHT+TOP','RIGHT+BOTTOM']));
  // Lying on its FRONT, the work's top is BACK.
  assert.deepEqual(sorted(g.coverCells('FRONT')),sorted([...faces,'BACK+LEFT','BACK+RIGHT','BACK+TOP','BACK+BOTTOM']));
  for(const [view,ok] of [['GROUND(BOTTOM):FRONT+TOP',true],['GROUND(BOTTOM):FRONT+LEFT',false],['GROUND(LEFT):FRONT+RIGHT',true],['GROUND(LEFT):FRONT+TOP',false],['GROUND(LEFT):BACK+BOTTOM',false],['GROUND(LEFT):RIGHT+TOP',true],['GROUND(FRONT):BACK+TOP',true],['GROUND(BOTTOM):FRONT+BOTTOM',false],['GROUND(LEFT):FRONT+LEFT',false],['GROUND(FRONT):FRONT+TOP',false],['GROUND(FRONT):LEFT+TOP',false],['GROUND(FRONT):FRONT+RIGHT+TOP',false]] as const)
    assert.equal(!!g.coverViewName(view),ok,view);
  // The reason, measured: a cover cell's direction is square to a horizontal axis of the work on its ground, so that
  // edge stays horizontal in the tile. Every other cell of that ground leaves every horizontal edge receding.
  for(const ground of ['BOTTOM','TOP','LEFT','RIGHT','FRONT','BACK'] as const){
    const up=g.groundUp(ground), horizontal=([[1,0,0],[0,1,0],[0,0,1]] as [number,number,number][]).filter(a=>Math.abs(a[0]*up[0]+a[1]*up[1]+a[2]*up[2])<1e-9);
    const square=(dir:readonly [number,number,number])=>horizontal.some(a=>Math.abs(a[0]*dir[0]+a[1]*dir[1]+a[2]*dir[2])<1e-9);
    const cells=g.coverCells(ground);
    // ... and an edge cell leans up, never down toward the ground (from below the desk).
    const above=(cell:{name:string;dir:readonly [number,number,number]})=>!cell.name.includes('+')||cell.dir[0]*up[0]+cell.dir[1]*up[1]+cell.dir[2]*up[2]>0;
    for(const cell of g.GIZMO_CELLS) assert.equal(cells.includes(cell.name),square(cell.dir)&&above(cell),`${ground} ${cell.name}`);
  }
  // A turn is judged by the picture it makes: a cover view's quaternion, either sign, a tenth of a degree off, is one.
  const square=g.gizmoView('BACK+TOP') as Quat, corner=g.gizmoView('FRONT+RIGHT+TOP') as Quat;
  assert.equal(g.coverViewName({r:g.qmul(g.qaxis([0,1,0],0.1*Math.PI/180),square)}),'BACK+TOP');
  assert.equal(g.coverViewName({r:square.map(v=>-v)}),'BACK+TOP');
  assert.equal(g.coverViewName({r:corner}),null);
  // Every cover view is a gizmo view that keeps a level unit level.
  for(const v of g.coverViews()) assert.ok(g.gizmoViewName(v.r),v.name);
  // A write: an expression kept as written, a quaternion stored by its cover name, anything else refused with the nearest cover views.
  assert.deepEqual(g.authoredCoverView(' GROUND(LEFT):FRONT+RIGHT  '),{view:'GROUND(LEFT):FRONT+RIGHT'});
  // A grounded view is offered covers on its own ground.
  const sideways=g.authoredCoverView('GROUND(LEFT):FRONT+TOP');
  assert.ok('refused' in sideways&&sideways.nearest.every(n=>n.startsWith('GROUND(LEFT):')),JSON.stringify(sideways));
  assert.deepEqual(g.authoredCoverView({r:square}),{view:'BACK+TOP'});
  const refused=g.authoredCoverView('FRONT+RIGHT+TOP');
  assert.ok('refused' in refused&&refused.gizmo&&refused.nearest.length===3,JSON.stringify(refused));
  if('refused' in refused) assert.ok(refused.nearest.every(n=>g.coverViewName(String(n.split(' (')[0]))),JSON.stringify(refused.nearest));
  const free=g.authoredCoverView({r:g.qmul(g.qaxis([0,1,0],20*Math.PI/180),square)});
  assert.ok('refused' in free&&!free.gizmo&&free.nearest[0]?.startsWith('BACK+TOP '),JSON.stringify(free));
  assert.equal(g.nearestCoverViews('FRONT+RIGHT+TOP').length,3);
});
