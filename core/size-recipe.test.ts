// The size recipe (core/size-recipe.ts) against the design it describes: the enclosure fixture's recipe
// (tests/fixtures/enclosure) played at the sizes of the seven stored CAD trees puts every part of its family's
// reference tree within 0.5 mm of where that tree has it, the box it stretches grows with the build size, and a held
// correction is linear between its sizes and held beyond.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { holdAt, recipeShapes, regionMove, sizeRecipeProblems, sizedBox, sizedScene, stretchCut } from './size-recipe.js';
import type { Box3, SizeRecipe, Vec3 } from './size-recipe.js';
import { at, must } from './checked.js';

const read=(file:string):unknown=>JSON.parse(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8'));
const recipe=read('tests/fixtures/enclosure/model/size_recipe.json') as SizeRecipe;
interface Placed { occId:string;name:string;path:string;geomId:string;m:number[] }
const manifest=read('tests/fixtures/enclosure/model/manifest.json') as Record<string,{parts:Placed[]}>;
const bbox=(read('tests/fixtures/enclosure/model/derived/bbox_index.json') as {geometries:Record<string,{bounds:number[][]}>}).geometries;
/** The seven CAD trees the fixture stores: a family and the build size its parts were drawn at. */
const trees=([['FL_250','FL',250,250],['FL_300','FL',300,300],['FL_350','FL',350,350],['FI_250','FI',250,250],['FI_300','FI',300,250],['FI_300_Cube','FI',300,300],['FI_350','FI',350,250]] as const)
  .map(([tree,family,across,tall])=>({tree,family,size:{build_x:across,build_y:across,build_z:tall}}));

interface Part { occId:string;name:string;tree:string;box:Box3 }
/** A manifest part's box in the design frame (mm): its geometry's bounds through its placement (cm translation). */
function boxOf(part:Placed):Box3{
  const {m}=part, b=must(bbox[part.geomId],part.geomId).bounds;
  const min:Vec3=[Infinity,Infinity,Infinity], max:Vec3=[-Infinity,-Infinity,-Infinity];
  for(const x of [at(at(b, 0), 0),at(at(b, 1), 0)]) for(const y of [at(at(b, 0), 1),at(at(b, 1), 1)]) for(const z of [at(at(b, 0), 2),at(at(b, 1), 2)]){
    for(let i=0;i<3;i++){
      const v=at(m, i*4)*x+at(m, i*4+1)*y+at(m, i*4+2)*z+at(m, i*4+3)*10;
      min[i]=Math.min(at(min, i),v); max[i]=Math.max(at(max, i),v);
    }
  }
  return {min,max};
}
const parts:Part[]=Object.values(manifest).flatMap(v=>v.parts).map(p=>({occId:p.occId,name:p.name,tree:String(p.path.split('+')[1]).replace(/:\d+$/,''),box:boxOf(p)}));
const byId=new Map(parts.map(p=>[p.occId,p]));
const referenceBox=(id:string)=>byId.get(id)?.box;
const centre=(b:Box3)=>[0,1,2].map(i=>(at(b.min, i)+at(b.max, i))/2);
const dist=(a:number[],b:number[])=>Math.hypot(...a.map((v,i)=>v-at(b, i)));
/** A name with its size taken out: the same part in another tree. */
const neutral=(name:string)=>name.replace(/_Cube/g,'').replace(/\d+/g,'#');

test('only a sole ALL family works without a build choice',()=>{
  const family=must(recipe.families['FL'],'FL');
  const one={...recipe,axis:'build',families:{ALL:family},parts:{ALL:must(recipe.parts['FL'],'parts')},
    stretch:{...recipe.stretch,box:{ALL:must(recipe.stretch.box['FL'],'box')}}};
  const size={build_x:350};
  for(const config of [{},null,{build:''},{build:'ALL'}]){
    const scene=must(sizedScene(one,config,size),'single build');
    assert.equal(scene.family,'ALL');
    assert.equal(scene.bounds.max[0]-scene.bounds.min[0],scene.referenceBounds.max[0]-scene.referenceBounds.min[0]+100);
  }
  assert.equal(sizedScene(one,{build:'WRONG'},size),null);
  assert.equal(sizedScene({...recipe,families:{FL:family}},{},size),null);
  assert.equal(sizedScene({...one,families:{ALL:family,FL:family}},{},size),null);
});

test('the fixture recipe is a size recipe',()=>{
  assert.deepEqual(sizeRecipeProblems(recipe),[]);
  assert.deepEqual(sizeRecipeProblems({...recipe,format:'x'}),['format must be monolith-size-recipe-v1']);
});

test('the box grows with the build size from the reference tree\'s own, which plays as stored',()=>{
  for(const family of ['FL','FI']){
    const scene=must(sizedScene(recipe,{family},{build_x:250,build_y:250,build_z:250}),family);
    assert.ok(scene.reference);
    assert.deepEqual(scene.bounds,scene.referenceBounds);
    for(const id of scene.named){ const part=must(scene.part(id),id); assert.deepEqual([...part.lo,...part.hi],[0,0,0,0,0,0]); }
  }
  const scene=must(sizedScene(recipe,{family:'FI'},{build_x:450,build_y:300,build_z:600}),'FI');
  assert.deepEqual(scene.bounds,{min:[-305,-230,0],max:[305,230,850]});
});

test('at every stored size, every part is within 0.5 mm of where the stored tree has it',()=>{
  const report:string[]=[];
  for(const {tree,family,size} of trees){
    const scene=sizedScene(recipe,{family},size);
    assert.ok(scene,tree);
    const stored=parts.filter(p=>p.tree===tree);
    const free=new Set(stored.map(p=>p.occId));
    let seat=0, corner=0, matched=0;
    const predicted=scene.named.map(id=>[id,sizedBox(must(scene.part(id),id),must(referenceBox(id),id))] as const);
    for(const [id,box] of predicted){
      const name=neutral(must(byId.get(id), 'the entry of byId').name);
      let best:Part|null=null, gap=Infinity;
      for(const p of stored){
        if(!free.has(p.occId)||neutral(p.name)!==name) continue;
        const d=dist(centre(p.box),centre(box));
        if(d<gap){ gap=d; best=p; }
      }
      assert.ok(best,`${tree}: ${must(byId.get(id), 'the entry of byId').name} has its part`);
      free.delete(best.occId);
      matched++;
      const faces=[0,1,2].flatMap(i=>[Math.abs(at(best.box.min, i)-at(box.min, i)),Math.abs(at(best.box.max, i)-at(box.max, i))]);
      seat=Math.max(seat,gap);
      corner=Math.max(corner,...faces);
    }
    assert.equal(free.size,0,`${tree}: every stored part is matched`);
    report.push(`${tree} ${matched} parts: seat ${seat.toFixed(3)} mm, box ${corner.toFixed(3)} mm`);
    assert.ok(seat<=0.5,`${tree}: worst seat ${seat} mm`);
    // The 300 mm trees' bottom ring stands 0.6 mm lower than its 20 mm section in the CAD: 0.3 mm at its seat.
    assert.ok(corner<=0.6,`${tree}: worst box face ${corner} mm`);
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

test('multi-region rules move each region of a part by its own anchor',()=>{
  const family=at(Object.keys(recipe.families),0);
  const occ=at(Object.keys(must(recipe.parts[family],'the first family')),0);
  const rail:SizeRecipe={...recipe,parts:{...recipe.parts,[family]:{[occ]:{x:{cuts:[-75,-45,45,75],at:['min',0.25,'mid',0.75,'max']},y:'mid',z:'min'}}}};
  assert.deepEqual(sizeRecipeProblems(rail),[]);
  const ref=must(referenceBox(occ),'the reference box');
  const base=must(recipe.families[family],'the family').size;
  const wider=must(sizedScene(rail,{[recipe.axis]:family},{...base,build_x:Number(base['build_x'])+100}),'the wider scene');
  const part=must(wider.part(occ),'the sized rail'), box=sizedBox(part,ref);
  const region=must(part.regions[0],'the first region');
  assert.deepEqual(region.moves,[-50,-25,0,25,50]);
  for(const [x,move] of [[-80,-50],[-60,-25],[0,0],[60,25],[80,50]] as const) assert.equal(regionMove(region,x),move);
  assert.ok(Math.abs(at(box.min,0)-(at(ref.min,0)-50))<1e-6&&Math.abs(at(box.max,0)-(at(ref.max,0)+50))<1e-6);
  assert.equal(part.stretch[0],true);
  const badCuts={...rail,parts:{[family]:{[occ]:{x:{cuts:[10,5],at:['min','mid','max']},y:'mid',z:'min'}}}};
  assert.ok(sizeRecipeProblems(badCuts).some(p=>p.includes('ascending cuts')));

});

test('a part can name its own shape for each size, and stays itself at the reference',()=>{
  const family=at(Object.keys(recipe.families),0), rules=must(recipe.parts[family],'the first family'), occ=at(Object.keys(rules),0), base=must(recipe.families[family],'the family').size;
  const named=(shape:unknown)=>({...recipe,parts:{[family]:{[occ]:{...rules[occ],shape}}}}) as SizeRecipe, doc=named({dim:'build_x',at:[300,350],of:['long','longer']});
  assert.deepEqual([sizeRecipeProblems(doc),[...recipeShapes(doc)],recipeShapes(recipe).size],[[],['long','longer'],0]);
  const shapes=[Number(base['build_x']),300,350,400].map(build_x=>sizedScene(doc,{[recipe.axis]:family},{...base,build_x})?.part(occ)?.shape);
  assert.deepEqual(shapes,[null,'long','longer',null],'a size without a shape has none');
  for(const wrong of [{dim:'build_x',at:[300,350],of:['long']},{at:[300],of:['long']},{dim:'build_x',at:[],of:[]},{dim:'build_x',at:[300],of:['']}]) assert.ok(sizeRecipeProblems(named(wrong)).some(p=>p.endsWith('shape must be a dim with matching at and of')));
});

test('a box held on one face per axis grows by mm per mm of each size axis it names',()=>{
  const family=at(Object.keys(recipe.families),0), occ='plate';
  const plate:Box3={min:[-50,-20,0],max:[50,20,4]};
  const one:SizeRecipe={format:'monolith-size-recipe-v1',axis:'family',families:{[family]:{tree:'T',size:{build_x:300,build_y:300}}},
    stretch:{box:{[family]:{min:[-100,-100,0],max:[100,100,50]}},hold:{x:'mid',y:'min',z:'min'},grow:{x:{build_x:1},y:{build_y:0.5,build_x:0.25}}},
    parts:{[family]:{[occ]:{x:['min','max'],y:'max',z:'min'}}}};
  assert.deepEqual(sizeRecipeProblems(one),[]);
  const scene=must(sizedScene(one,{family},{build_x:400,build_y:200}),'the scene');
  assert.deepEqual(scene.bounds,{min:[-150,-100,0],max:[150,75,50]});
  assert.deepEqual(scene.referenceBounds,{min:[-100,-100,0],max:[100,100,50]});
  assert.deepEqual(sizedBox(must(scene.part(occ),'the plate'),plate),{min:[-100,-45,0],max:[100,-5,4]});
  assert.equal(sizedScene(one,{family},{build_x:100,build_y:0}),null,'a box grown to nothing places nothing');
});

test('validation names what a stretch lacks',()=>{
  const {stretch,...none}=recipe;
  assert.deepEqual(sizeRecipeProblems(none),['stretch must give box, hold and grow']);
  assert.deepEqual(sizeRecipeProblems({...recipe,stretch:{...stretch,hold:{...stretch.hold,y:'side'},box:{},grow:{x:{build_w:1},w:{build_x:1}}}}),[
    'stretch.hold.y must be min, mid or max',
    ...Object.keys(recipe.families).map(id=>`stretch.box.${id} must be {min: [x, y, z], max: [x, y, z]} with min below max`),
    ...Object.keys(recipe.families).map(id=>`stretch.grow.x names build_w, which families.${id}.size does not give`),
    'stretch.grow.w must map size axes to mm per mm on x, y or z',
  ]);
  assert.deepEqual(sizeRecipeProblems({...recipe,stretch:{...stretch,grow:{}}}),['stretch.grow must grow at least one axis by a size axis']);
});
