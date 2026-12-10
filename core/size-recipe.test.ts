// The size recipe (core/size-recipe.ts) against the design it describes: the enclosure fixture's recipe
// (tests/fixtures/enclosure) played at the sizes of the seven stored CAD trees puts every part of its family's
// reference tree within 0.5 mm of where that tree has it, the frame it sits on is the generated 2020 frame at
// that size, and a held correction is linear between its sizes and held beyond.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildFrameModel } from './frame-model.js';
import { framePlacements } from './frame-placement.js';
import { holdAt, regionMove, sizeRecipeProblems, sizedScene, stretchCut } from './size-recipe.js';
import type { Box3, SizeRecipe, Vec3 } from './size-recipe.js';
import { at, must } from './checked.js';

const read=(file:string):any=>JSON.parse(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8'));
const recipe=read('tests/fixtures/enclosure/projects/enclosure/size_recipe.json') as SizeRecipe;
const manifest=read('tests/fixtures/enclosure/projects/enclosure/manifest.json');
const bbox=read('tests/fixtures/enclosure/projects/enclosure/derived/bbox_index.json').geometries;
const configuration=read('tests/fixtures/enclosure/_joins/enclosure/configuration.json');

interface Part { occId:string;name:string;tree:string;box:Box3 }
/** A manifest part's box in the design frame (mm): its geometry's bounds through its placement (cm translation). */
function boxOf(part:any):Box3{
  const m=part.m as number[], b=bbox[part.geomId].bounds as number[][];
  const min:Vec3=[Infinity,Infinity,Infinity], max:Vec3=[-Infinity,-Infinity,-Infinity];
  for(const x of [b[0]![0]!,b[1]![0]!]) for(const y of [b[0]![1]!,b[1]![1]!]) for(const z of [b[0]![2]!,b[1]![2]!]){
    for(let i=0;i<3;i++){
      const v=m[i*4]!*x+m[i*4+1]!*y+m[i*4+2]!*z+m[i*4+3]!*10;
      min[i]=Math.min(min[i]!,v); max[i]=Math.max(max[i]!,v);
    }
  }
  return {min,max};
}
const parts:Part[]=(Object.values(manifest) as any[]).flatMap(v=>v.parts).map((p:any)=>({occId:p.occId,name:p.name,tree:String(p.path.split('+')[1]).replace(/:\d+$/,''),box:boxOf(p)}));
const byId=new Map(parts.map(p=>[p.occId,p]));
const referenceBox=(id:string)=>byId.get(id)?.box;
const centre=(b:Box3)=>[0,1,2].map(i=>(b.min[i]!+b.max[i]!)/2);
const dist=(a:number[],b:number[])=>Math.hypot(...a.map((v,i)=>v-b[i]!));
/** A name with its size taken out: the same part in another tree. */
const neutral=(name:string)=>name.replace(/_Cube/g,'').replace(/\d+/g,'#');

test('the fixture recipe is a size recipe',()=>{
  assert.deepEqual(sizeRecipeProblems(recipe),[]);
  assert.deepEqual(sizeRecipeProblems({...recipe,format:'x'}),['format must be monolith-size-recipe-v1']);
});

test('the frame the sheets sit on is the generated 2020 frame, exactly the reference tree\'s at its own size',()=>{
  for(const family of ['FL','FI']){
    const scene=sizedScene(recipe,{family},{build_x:250,build_y:250,build_z:250},referenceBox);
    assert.ok(scene&&scene.reference);
    assert.equal(scene.members.size,12);
    for(const [id,member] of scene.members){
      const ref=referenceBox(id) as Box3;
      for(let i=0;i<3;i++){
        assert.ok(Math.abs(member.box.min[i]!-ref.min[i]!)<0.005&&Math.abs(member.box.max[i]!-ref.max[i]!)<0.005,`${family} ${member.role} ${member.pos}: ${member.box.min} ${member.box.max} is ${ref.min} ${ref.max}`);
      }
    }
    for(const part of scene.parts.values()) assert.deepEqual([...part.lo,...part.hi],[0,0,0,0,0,0]);
  }
  // At another size the members are the frame model's own, moved only to stand where the tree stands.
  const scene=sizedScene(recipe,{family:'FI'},{build_x:450,build_y:300,build_z:600},referenceBox);
  assert.ok(scene);
  const model=framePlacements(buildFrameModel({tier:'2020',family:'FI',door:'none',brackets:'none',build_x:450,build_y:300,build_z:600,top_hat_extra:0}))
    .filter(p=>p.kind==='member');
  const zMin=Math.min(...model.filter(p=>['vertical','bottom-x','bottom-y','top-x','top-y'].includes(p.role)).map(p=>p.bbox.min[2]));
  for(const member of scene.members.values()){
    const m=model.find(p=>p.role===member.role&&p.pos===member.pos);
    assert.ok(m);
    assert.equal(member.lengthMm,m.lengthMm);
    assert.deepEqual(member.box.min.map(v=>Math.round(v*1e4)/1e4),[m.bbox.min[0],m.bbox.min[1],m.bbox.min[2]-zMin].map(v=>Math.round(v*1e4)/1e4));
  }
  // Render bounds are float32 and can be re-encoded by an asset refresh.
  const micron=(values:readonly number[])=>values.map(value=>Math.round(value*1e3)/1e3);
  assert.deepEqual(micron(scene.frame.min),[-305,-230,0]);
  assert.deepEqual(micron(scene.frame.max),[305,230,850]);
});

test('at every stored size, every part is within 0.5 mm of where the stored tree has it',()=>{
  const report:string[]=[];
  for(const sample of configuration.samples){
    const {family,...size}=sample.params;
    const scene=sizedScene(recipe,{family},size,referenceBox);
    assert.ok(scene,sample.tree);
    const stored=parts.filter(p=>p.tree===sample.tree);
    const free=new Set(stored.map(p=>p.occId));
    let seat=0, corner=0, matched=0;
    const predicted=[...scene.parts].map(([id,p])=>[id,p.box] as const).concat([...scene.members].map(([id,m])=>[id,m.box] as const));
    for(const [id,box] of predicted){
      const name=neutral(byId.get(id)!.name);
      let best:Part|null=null, gap=Infinity;
      for(const p of stored){
        if(!free.has(p.occId)||neutral(p.name)!==name) continue;
        const d=dist(centre(p.box),centre(box));
        if(d<gap){ gap=d; best=p; }
      }
      assert.ok(best,`${sample.tree}: ${byId.get(id)!.name} has its part`);
      free.delete(best.occId);
      matched++;
      const faces=[0,1,2].flatMap(i=>[Math.abs(best.box.min[i]!-box.min[i]!),Math.abs(best.box.max[i]!-box.max[i]!)]);
      seat=Math.max(seat,gap);
      corner=Math.max(corner,...faces);
    }
    assert.equal(free.size,0,`${sample.tree}: every stored part is matched`);
    report.push(`${sample.tree} ${matched} parts: seat ${seat.toFixed(3)} mm, box ${corner.toFixed(3)} mm`);
    assert.ok(seat<=0.5,`${sample.tree}: worst seat ${seat} mm`);
    // The 300 mm trees' bottom ring stands 0.6 mm lower than its 20 mm section in the CAD: 0.3 mm at its seat.
    assert.ok(corner<=0.6,`${sample.tree}: worst box face ${corner} mm`);
  }
  console.log(report.join(String.fromCharCode(10)));
});

test('a held correction is linear between its sizes and held beyond them',()=>{
  const hold={dim:'build_x',at:[250,300,350],add:[[0,0,0],[1,0,-2],[2,0,-4]]};
  assert.deepEqual(holdAt(hold,200),[0,0,0]);
  assert.deepEqual(holdAt(hold,275),[0.5,0,-1]);
  assert.deepEqual(holdAt(hold,350),[2,0,-4]);
  assert.deepEqual(holdAt(hold,600),[2,0,-4]);
});

test('a part stretches in the widest span that holds none of its vertices',()=>{
  // A straight 100 long: its features at both ends (vertices at 0, 2, 5 and 90, 95, 100).
  assert.equal(stretchCut([0,2,5,90,95,100,0,5]),47.5);
  assert.equal(stretchCut([3,3,3]),null);
});

test('multi-region rules and frameless referenceBox recipes place parts without embedded frame members',()=>{
  const family=at(Object.keys(recipe.families),0);
  const occ=at(Object.keys(must(recipe.parts[family],'the first family')),0);
  const rail:SizeRecipe={...recipe,parts:{...recipe.parts,[family]:{[occ]:{x:{cuts:[-75,-45,45,75],at:['min',0.25,'mid',0.75,'max']},y:'mid',z:'min'}}}};
  assert.deepEqual(sizeRecipeProblems(rail),[]);
  const ref=must(referenceBox(occ),'the reference box');
  const base=must(recipe.families[family],'the family').size;
  const wider=must(sizedScene(rail,{[recipe.axis]:family},{...base,build_x:Number(base['build_x'])+100},referenceBox),'the wider scene');
  const part=must(wider.parts.get(occ),'the sized rail');
  const region=must(at(must(part.regions,'the rail regions'),0),'the first region');
  assert.deepEqual(region.moves,[-50,-25,0,25,50]);
  for(const [x,move] of [[-80,-50],[-60,-25],[0,0],[60,25],[80,50]] as const) assert.equal(regionMove(region,x),move);
  assert.ok(Math.abs(at(part.box.min,0)-(at(ref.min,0)-50))<1e-6&&Math.abs(at(part.box.max,0)-(at(ref.max,0)+50))<1e-6);
  assert.equal(part.stretch[0],true);
  const badCuts={...rail,parts:{[family]:{[occ]:{x:{cuts:[10,5],at:['min','mid','max']},y:'mid',z:'min'}}}};
  assert.ok(sizeRecipeProblems(badCuts).some(p=>p.includes('ascending cuts')));

  const frameless:SizeRecipe={
    ...rail,
    frame:{...recipe.frame,members:{},referenceBox:{[family]:wider.referenceFrame}},
  };
  assert.deepEqual(sizeRecipeProblems(frameless),[]);
  const noMembers=must(sizedScene(frameless,{[recipe.axis]:family},{...base,build_x:Number(base['build_x'])+100},id=>id===occ?ref:null),'frameless sized scene');
  assert.deepEqual(noMembers.frame,wider.frame,'frameless recipe resolves the exact same frame box');
  assert.deepEqual(noMembers.parts.get(occ)?.box,part.box,'frameless recipe places parts identically');
  const badBox={...frameless,frame:{...frameless.frame,referenceBox:{[family]:{min:[10,0,0] as Vec3,max:[0,10,10] as Vec3}}}};
  assert.ok(sizeRecipeProblems(badBox).some(p=>p.includes('referenceBox')));
});
