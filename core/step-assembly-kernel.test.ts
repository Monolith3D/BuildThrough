// The STEP download's assembler on the real kernel (core/step-assembly/assembler.ts): a subassembly
// STEP read part by part with its names, matched to the build and placed at the chosen size, a part no
// file places drawn from a same-named file part, generated extrusions, rails and belts, one STEP out,
// and a fresh kernel instance per download so nothing accumulates.
//
// The kernel is 23 MB of WASM from jsDelivr. A test does not download it: this runs when the kernel's
// two files are in $STEP_ASSEMBLER_WORK/cache (default %LOCALAPPDATA%/monolith-step-assembler/cache),
// and skips if unavailable. --require-step-kernel makes absence a failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {kernelFixture} from '../scripts/cache-step-kernel.ts';
import type { TDF_Label, TopoDS_Shape } from './step-assembly/occt-types.js';
import type { BuildPart, Matrix16 } from './step-assembly/assembler.js';
import type { SectionProfile } from './frame-geometry.js';
import { at, must } from './checked.js';
const {glue,wasm,cache,missing}=kernelFixture();
const required=process.argv.includes('--require-step-kernel');
const absent='no complete STEP kernel at '+cache+'. Run node scripts/cache-step-kernel.ts first.';
if(missing.length) console.log((required?'FAILED':'SKIPPED')+': '+absent);
// Without the kernel this is the only test: skipped, or failed under --require-step-kernel.
test('the STEP kernel is cached',{skip:missing.length&&!required?absent:false},()=>{
  assert.deepEqual(missing,[],absent);
});

if(!missing.length){
  const {compileKernel,instantiateKernel,kernelHeapBytes}=await import('./step-assembly/kernel.js');
  const {assembleStep,FINISH,srgbToLinear}=await import('./step-assembly/assembler.js');
  const {readStepStructure}=await import('./step-assembly/step-structure.js');
  /** sRGB, as the source file writes them. */
  const SOURCE_COLORS={plate:[0.392,0,0.784],screw:[0.627,0.627,0.627],screwFace:[0.153,0.153,0.153]} as const;
  const {partKey}=await import('./step-assembly/match.js');
  const read=(path:string): unknown=>JSON.parse(readFileSync(path,'utf8'));
  const compiled=await compileKernel({moduleUrl:pathToFileURL(glue).href,wasmBinary:new Uint8Array(readFileSync(wasm))});
  // Sixteen row-major values, so place() reads each one as a number.
  type Matrix=readonly [number,number,number,number, number,number,number,number, number,number,number,number, number,number,number,number];
  const T=(x:number,y:number,z:number): Matrix=>[1,0,0,x,0,1,0,y,0,0,1,z,0,0,0,1];

  // ── a subassembly file written by the kernel itself: a plate, and a screw placed twice in a nested assembly ──
  async function makeSource(){
    const {oc}=await instantiateKernel(compiled);
    const ext=(v:string)=>new oc.TCollection_ExtendedString(v,true);
    const doc=new oc.TDocStd_Document(ext('XmlXCAF'));
    const shapes=oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
    const colors=oc.XCAFDoc_DocumentTool.ColorTool(doc.Main());
    const name=(label:TDF_Label,value:string)=>oc.TDataStd_Name.Set(label,ext(value));
    const place=(m:Matrix)=>{ const t=new oc.gp_Trsf();t.SetValues(m[0],m[1],m[2],m[3],m[4],m[5],m[6],m[7],m[8],m[9],m[10],m[11]);return new oc.TopLoc_Location(t); };
    // Colours as a CAD file carries them: a whole solid, and one face of another in its own colour.
    const paint=(label:TDF_Label,rgb:readonly number[])=>colors.SetColor(label,new oc.Quantity_ColorRGBA(srgbToLinear(at(rgb,0)),srgbToLinear(at(rgb,1)),srgbToLinear(at(rgb,2)),1),oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
    const plate=shapes.AddShape(new oc.BRepPrimAPI_MakeBox(40,20,5).Shape(),false,false);name(plate,'Test plate');
    paint(plate,SOURCE_COLORS.plate);
    const screwShape=new oc.BRepPrimAPI_MakeCylinder(1.5,10).Shape();
    const screw=shapes.AddShape(screwShape,false,false);name(screw,'M3 test screw');
    paint(screw,SOURCE_COLORS.screw);
    paint(shapes.AddSubShape(screw,new oc.TopExp_Explorer(screwShape,oc.TopAbs_ShapeEnum.TopAbs_FACE).Current()),SOURCE_COLORS.screwFace);
    const extra=shapes.AddShape(new oc.BRepPrimAPI_MakeBox(5,5,5).Shape(),false,false);name(extra,'Old spacer');
    const screws=shapes.NewShape();name(screws,'_Test_screws');
    name(shapes.AddComponent(screws,screw,place(T(10,10,5))),'M3 test screw:1');
    name(shapes.AddComponent(screws,screw,place(T(30,10,5))),'M3 test screw:2');
    const root=shapes.NewShape();name(root,'_Test_subassembly');
    name(shapes.AddComponent(root,plate,place(T(0,0,0))),'Test plate:1');
    name(shapes.AddComponent(root,screws,place(T(0,0,0))),'_Test_screws:1');
    name(shapes.AddComponent(root,extra,place(T(200,0,0))),'Old spacer:1');
    shapes.UpdateAssemblies();
    const writer=new oc.STEPCAFControl_Writer();
    writer.SetNameMode(true);writer.SetColorMode(true);
    assert.ok(writer.Perform(doc,'/source.step',new oc.Message_ProgressRange()));
    const bytes=oc.FS.readFile('/source.step');
    return bytes.slice();
  }
  const files: Record<string,Uint8Array>={};
  const fetchFile=async (url:string)=>{ if(files[url]) return files[url];throw new Error('it is not published (HTTP 404)'); };

  test('a subassembly file written by the kernel itself reads back as its tree',async()=>{
    const source=await makeSource();
    const structure=readStepStructure(new TextDecoder('latin1').decode(source));
    assert.deepEqual(structure.leaves.map(l=>l.names.join(' > ')).sort(),
      ['Old spacer:1','Test plate:1','_Test_screws:1 > M3 test screw:1','_Test_screws:1 > M3 test screw:2'],'the file\'s tree, read from its text');
    files['mem://sub.step']=source;
  });

  // ── the build: the plate and both screws (one hidden by Configure), a part no file has, and a reused screw ──
  const stadium=[
    {type:'line',start:[0,0],end:[100,0]},
    {type:'arc',start:[100,0],end:[100,20],center:[100,10],radius:10,startAngle:-Math.PI/2,sweep:Math.PI},
    {type:'line',start:[100,20],end:[0,20]},
    {type:'arc',start:[0,20],end:[0,0],center:[0,10],radius:10,startAngle:Math.PI/2,sweep:Math.PI}
  ];
  const pathLength=200+2*Math.PI*10;
  // A part no file places has no baseline, so it carries no `at` key at all.
  const part=(name:string,base:Matrix16|undefined,placements:readonly Matrix16[],extra:Partial<BuildPart>={}): BuildPart=>({key:partKey(name),name,shown:true,...(base?{at:base}:{}),placements,group:['Elsewhere'],...extra});
  const input: import('./step-assembly/assembler.js').AssemblyInput={name:'Test build 250 x 250',
    sources:[{url:'mem://sub.step',folder:'Test folder',label:'Test subassembly'},{url:'mem://kit.step',folder:'Kit folder',label:'Kit subassembly'}],
    parts:[
      part('Test plate',T(0,0,0),[T(-100,0,0)],{file:'mem://sub.step'}),
      part('M3 test screw',T(10,10,5),[T(-90,10,5)],{file:'mem://sub.step'}),
      part('M3 test screw',T(30,10,5),[T(-70,10,5)],{shown:false,file:'mem://sub.step'}),
      part('Missing bracket',T(0,50,0),[T(0,50,0)]),
      part('Kit plate',T(0,-50,0),[T(0,-50,0)],{file:'mem://kit.step'}),
      part('M3 test screw',undefined,[T(0,0,100),T(0,0,120)],{group:['Frames','Rail screws']})
    ],
    extrusions:[{name:'X beam - 2020 x 330 mm',profile:read('tests/fixtures/frame/2020.profile.json') as SectionProfile,lengthMm:330,matrix:[0,0,1,-165,1,0,0,23.5,0,1,0,0,0,0,0,1]}],
    rails:[{name:'Left Y rail - rail-9 x 300 mm',profile:read('tests/fixtures/frame/rail-9.profile.json') as SectionProfile,lengthMm:300,matrix:T(0,0,0),
      holes:{zMm:[10,30,50,70,90,110,130,150,170,190,210,230,250,270,290],throughDiaMm:3.5,counterboreDiaMm:6,counterboreDepthMm:3.5,leadInChamferMm:0.2}}],
    belts:[
      {name:'GT2 9 mm belt (lower)',primitives:stadium,pathLengthMm:pathLength,widthMm:9,thicknessMm:1.38,matrix:T(0,0,-6.5)},
      {name:'GT2 9 mm Z belt (front right)',primitives:stadium,pathLengthMm:pathLength,widthMm:9,thicknessMm:1.38,offsetMm:[0,1.38],matrix:T(0,0,50)}],
    groups:{frame:'Frames',belts:'Belt paths'},
    // A project's own rename of a tree name (part_names.json groups): the file calls it _Test_screws.
    groupNames:{'Test screws':'Screw pair'}};


  test('three fresh kernel instances assemble the build into one STEP',async()=>{
    const runs: {ms:number;initMs:number;heap:number}[]=[];
    let last: Awaited<ReturnType<typeof assembleStep>>|undefined;
    for(let i=0;i<3;i++){
      const {oc,initMs}=await instantiateKernel(compiled);
      const t=performance.now();
      last=await assembleStep(oc,input,{fetchFile});
      runs.push({ms:Math.round(performance.now()-t),initMs,heap:kernelHeapBytes(oc)});
    }
    const {step,stats}=must(last,'the last run');
    const text=new TextDecoder().decode(step);
    const products=[...text.matchAll(/PRODUCT\('([^']*)'/g)].map(m=>must(m[1],'a product name'));
    for(const name of ['Test build 250 x 250','Test folder','Test subassembly','Screw pair','Test plate','M3 test screw','Frames','Rail screws','Belt paths',
      'X beam - 2020 x 330 mm','Left Y rail - rail-9 x 300 mm','GT2 9 mm belt (lower)','GT2 9 mm Z belt (front right)'])
      assert.ok(products.includes(name),'product '+name+' is in the STEP');
    assert.ok(!products.some(name=>/:\d+$|^_/.test(name)),'no instance suffixes and no leading underscores in the tree: '+products.join(', '));
    assert.ok(!products.includes('Old spacer'),'a file part the build does not have stays out');
    assert.ok(!products.includes('Kit folder'),'a file that could not be read makes no group');
    // Where everything went: read the written file back with the same structure reader.
    const out=readStepStructure(text).leaves.map(leaf=>({path:leaf.names.map(n=>n.replace(/:\d+$/,'')).join(' > '),at:[at(leaf.matrix,3),at(leaf.matrix,7),at(leaf.matrix,11)].map(v=>Math.round(v*1000)/1000)}));
    const find=(path:string)=>out.filter(leaf=>leaf.path===path).map(leaf=>leaf.at.join(','));
    assert.deepEqual(find('Test folder > Test subassembly > Test plate'),['-100,0,0'],'the plate, moved from the baseline to the chosen size');
    assert.deepEqual(find('Test folder > Test subassembly > Screw pair > M3 test screw'),['-90,10,5'],'the shown screw, in its file\'s own subassembly; the hidden one stays out');
    assert.deepEqual(find('Frames > Rail screws > M3 test screw').sort(),['0,0,100','0,0,120'],'a part no file places, drawn from the same-named file part where the Builder draws it');
    assert.equal(stats.placedFromFiles,2);assert.equal(stats.placedReused,2);
    assert.deepEqual(stats.unplaced,[3,4],'the part no file has, and the part of the file that could not be read');
    const sub=at(stats.sources,0),kit=at(stats.sources,1);
    assert.equal(sub.parts,4);assert.equal(sub.placed,2);assert.equal(sub.notInBuild,1);assert.equal(sub.hidden,1);assert.equal(sub.frameScore,3);
    assert.match(must(kit.error,'the kit file error'),/HTTP 404/);
    assert.ok(/COLOUR_RGB\(/.test(text),'surface colours are written');
    assert.ok(!/PCURVE\(/.test(text),'no p-curves by default');
    // The screw is one shape however many times it is placed: plate + screw + 4 generated solids.
    assert.equal((text.match(/MANIFOLD_SOLID_BREP\(/g)||[]).length,2+4,'each file part stored once');
    // Generated parts: the rail is one solid with every hole, the belts sweep the band's exact length.
    const rail=must(stats.generated.find(g=>g.kind==='rail'),'the generated rail');
    assert.equal(rail.holes,15);
    for(const belt of stats.generated.filter(g=>g.kind==='belt')){
      assert.ok(Math.abs(must(belt.spineLengthMm,belt.name+' spine length')-pathLength)<1e-6,'the spine is the path');
      const swept=must(belt.sweptLengthMm,belt.name+' swept length'),band=must(belt.bandLengthMm,belt.name+' band length');
      assert.ok(Math.abs(swept-band)<0.01,belt.name+' swept '+swept+' for '+band);
    }
    const z=must(stats.generated.find(g=>/Z belt/.test(g.name)),'the generated Z belt');
    assert.ok(Math.abs(must(z.bandLengthMm,'the Z belt band length')-(pathLength-0.69*2*Math.PI))<1e-9,'a band on the inside of its path is shorter by its mean offset times the turn');
    // A fresh instance per download: nothing one run leaves behind reaches the next.
    assert.equal(new Set(runs.map(r=>r.heap)).size,1,'the heap is the same size on every fresh instance '+JSON.stringify(runs));
    console.log('kernel runs',JSON.stringify(runs),'STEP',step.length,'bytes');
  });

  test('a source-file part keeps its source colours, on the same solids and faces; generated parts wear FINISH',async()=>{
    const {oc}=await instantiateKernel(compiled);
    const {step,stats}=await assembleStep(oc,input,{fetchFile});
    // Each part's colours, as a reader finds them: by the part's name, rounded to what a STEP file carries.
    const colours=(bytes:Uint8Array)=>{
      const structure=readStepStructure(new TextDecoder('latin1').decode(bytes));
      const out=new Map<string,string[]>();
      for(const leaf of structure.leaves){
        const name=must(leaf.names[leaf.names.length-1],'a part name').replace(/:\d+$/,'');
        out.set(name,(structure.colors.get(leaf.definition)||[]).map(c=>c.kind+' '+c.rgb.map(v=>v.toFixed(3)).join(',')).sort());
      }
      return out;
    };
    const source=colours(must(files['mem://sub.step'],'the source file')), written=colours(step);
    assert.deepEqual(source.get('Test plate'),['solid 0.392,0.000,0.784'],'the source file colours the plate');
    assert.deepEqual(source.get('M3 test screw'),['face 0.153,0.153,0.153','solid 0.627,0.627,0.627'],'and the screw, with one face its own');
    for(const name of ['Test plate','M3 test screw']) assert.deepEqual(written.get(name),source.get(name),name+' keeps its file colours');
    const finish=(rgb:readonly number[])=>['solid '+rgb.map(v=>v.toFixed(3)).join(',')];
    assert.deepEqual(written.get('X beam - 2020 x 330 mm'),finish(FINISH.beam));
    assert.deepEqual(written.get('Left Y rail - rail-9 x 300 mm'),finish(FINISH.rail));
    assert.deepEqual(written.get('GT2 9 mm belt (lower)'),finish(FINISH.belt));
    const sub=at(stats.sources,0);
    assert.equal(sub.colors,3,'the plate solid, the screw solid and its face');assert.equal(sub.colorsLost,0);
  });

  // ── a file exported again: other component origins, a pulley the build holds as one part, one file at two places ──
  // Box corners at a point (the replicad build resolves the overload by its arguments).
  type BoxAt=new(p:import('./step-assembly/occt-types.js').gp_Pnt,dx:number,dy:number,dz:number)=>{Shape():TopoDS_Shape};
  async function makeReexport(offsetPlate=false){
    const {oc}=await instantiateKernel(compiled);
    const BoxAt=oc.BRepPrimAPI_MakeBox as unknown as BoxAt;
    const ext=(v:string)=>new oc.TCollection_ExtendedString(v,true);
    const doc=new oc.TDocStd_Document(ext('XmlXCAF'));
    const shapes=oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
    const name=(label:TDF_Label,value:string)=>oc.TDataStd_Name.Set(label,ext(value));
    const place=(m:Matrix)=>{ const t=new oc.gp_Trsf();t.SetValues(m[0],m[1],m[2],m[3],m[4],m[5],m[6],m[7],m[8],m[9],m[10],m[11]);return new oc.TopLoc_Location(t); };
    const box=(x:number,y:number,z:number,dx:number,dy:number,dz:number,label:string)=>{
      const shape=shapes.AddShape(new BoxAt(new oc.gp_Pnt(x,y,z),dx,dy,dz).Shape(),false,false);name(shape,label);return shape;
    };
    // The plate keeps the build's origin (unless asked not to); the screw's origin is 4 mm below where the build has it.
    const plate=offsetPlate?box(-20,-10,0,40,20,5,'Corner plate'):shapes.AddShape(new oc.BRepPrimAPI_MakeBox(40,20,5).Shape(),false,false);
    if(!offsetPlate) name(plate,'Corner plate');
    const screw=box(-1.5,-1.5,-4,3,3,10,'M3 test screw');
    const core=box(-5,-5,0,10,10,8,'_core'), flange=box(-6,-6,8,12,12,1,'_flange');
    const pulley=shapes.NewShape();name(pulley,'Test pulley');
    name(shapes.AddComponent(pulley,core,place(T(0,0,0))),'_core:1');
    name(shapes.AddComponent(pulley,flange,place(T(0,0,0))),'_flange:1');
    const root=shapes.NewShape();name(root,'_Corner');
    name(shapes.AddComponent(root,plate,place(T(0,0,0))),'Corner plate:1');
    name(shapes.AddComponent(root,screw,place(T(10,10,9))),'M3 test screw:1');
    name(shapes.AddComponent(root,pulley,place(T(30,10,0))),'Test pulley:1');
    shapes.UpdateAssemblies();
    const writer=new oc.STEPCAFControl_Writer();
    writer.SetNameMode(true);
    assert.ok(writer.Perform(doc,'/corner.step',new oc.Message_ProgressRange()));
    return oc.FS.readFile('/corner.step').slice();
  }

  test('a file with other component origins is placed by where its geometry sits, at each place it fills',async()=>{
    const corner=await makeReexport();
    const fetches: string[]=[];
    const io={fetchFile:async(url:string)=>{ fetches.push(url);return corner; }};
    // Two corners the build holds the same file at, 100 mm apart; the second moves 50 mm at this size.
    const shift=(m:Matrix,dx:number): Matrix=>[m[0],m[1],m[2],m[3]+dx,m[4],m[5],m[6],m[7],m[8],m[9],m[10],m[11],0,0,0,1];
    const cornerParts=(dy:number,dx:number,file:string): BuildPart[]=>[
      part('Corner plate',T(0,dy,0),[shift(T(0,dy,0),dx)],{file,center:[20,dy+10,2.5]}),
      part('M3 test screw',T(10,10+dy,5),[shift(T(10,10+dy,5),dx)],{file,center:[10,10+dy,10]}),
      part('Test pulley',T(30,10+dy,2),[shift(T(30,10+dy,2),dx)],{file,center:[30,10+dy,4.5]})];
    const build: import('./step-assembly/assembler.js').AssemblyInput={name:'Corners',
      sources:[{url:'mem://corner.step',folder:'Corners',label:'Corner',place:'Corner A'},{url:'mem://corner.step',id:'mem://corner.step#B',folder:'Corners',label:'Corner',place:'Corner B'}],
      parts:[...cornerParts(0,0,'mem://corner.step'),...cornerParts(100,50,'mem://corner.step#B')],
      extrusions:[],rails:[],belts:[],groups:{frame:'Frames',belts:'Belt paths'}};
    const {oc}=await instantiateKernel(compiled);
    const {step,stats}=await assembleStep(oc,build,io);
    assert.deepEqual(fetches,['mem://corner.step'],'a file read for two places is fetched once');
    assert.deepEqual(stats.unplaced,[],'every part placed');assert.equal(stats.placedReused,0,'none drawn from the library');
    assert.deepEqual(stats.sources.map(s=>[s.id,s.placed,s.centred]),[['mem://corner.step',4,3],['mem://corner.step#B',4,3]],
      'each reading places its corner: the plate by its origin, the screw and the pulley (two parts) by their centres');
    const out=readStepStructure(new TextDecoder().decode(step)).leaves.map(leaf=>({path:leaf.names.map(n=>n.replace(/:\d+$/,'')).join(' > '),at:[at(leaf.matrix,3),at(leaf.matrix,7),at(leaf.matrix,11)].map(v=>Math.round(v*1000)/1000).join(',')}));
    const find=(path:string)=>out.filter(leaf=>leaf.path===path).map(leaf=>leaf.at);
    assert.deepEqual(find('Corners > Corner > Corner A > M3 test screw'),['10,10,9'],'the screw where its file puts it');
    assert.deepEqual(find('Corners > Corner > Corner B > M3 test screw'),['60,110,9'],'and at the second corner, moved with it');
    assert.deepEqual(find('Corners > Corner > Corner B > Test pulley > core'),['80,110,0'],'the pulley\'s parts keep their own names, under it');
    assert.equal((new TextDecoder().decode(step).match(/MANIFOLD_SOLID_BREP\(/g)||[]).length,4,'each file part stored once for both corners');
  });

  test('a file whose origins explain little is registered by its parts\' centres',async()=>{
    const corner=await makeReexport(true);
    // The build holds the file turned half a turn about Z and 300 mm along X, every origin elsewhere.
    const turned=(x:number,y:number,z:number): Matrix=>[-1,0,0,x,0,-1,0,y,0,0,1,z,0,0,0,1];
    const build: import('./step-assembly/assembler.js').AssemblyInput={name:'Turned',
      sources:[{url:'mem://corner.step',folder:'Corners',label:'Corner'}],
      parts:[part('Corner plate',T(280,10,1),[T(280,10,1)],{file:'mem://corner.step',center:[300,0,2.5]}),
        part('M3 test screw',T(290,-10,5),[T(290,-10,5)],{file:'mem://corner.step',center:[290,-10,10]}),
        part('Test pulley',T(270,-10,2),[T(270,-10,2)],{file:'mem://corner.step',center:[270,-10,4.5]})],
      extrusions:[],rails:[],belts:[],groups:{frame:'Frames',belts:'Belt paths'}};
    const {oc}=await instantiateKernel(compiled);
    const {step,stats}=await assembleStep(oc,build,{fetchFile:async()=>corner});
    assert.deepEqual(stats.unplaced,[]);assert.equal(at(stats.sources,0).placed,4);
    const leaves=readStepStructure(new TextDecoder().decode(step)).leaves;
    const plate=must(leaves.find(leaf=>/Corner plate/.test(leaf.names.join('>'))),'the plate');
    assert.deepEqual([...plate.matrix].map(v=>Math.round(v*1000)/1000),[...turned(300,0,0)],'turned and moved as the build holds it');
  });

  // A part that a whole station file carries (the rear extrusion T-nuts, in the printed and sheet-metal
  // rear mount files) is not in the frames file.
  // The build still holds it under the frames section, so it is drawn from a same-named file part, and a
  // shape drawn at the Builder's own matrix lands wherever that shape's frame puts it: 150 to 210 mm beside
  // the gantry. The seated file already holds it where the Builder's centre is, so it is that part.
  test('a part a seated station file holds at its centre is that file\'s part, never drawn again',async()=>{
    const source=await makeSource();
    const build: import('./step-assembly/assembler.js').AssemblyInput={name:'Moved',
      sources:[{url:'mem://station.step',folder:'Stations',label:'Station',seats:[[...T(0,0,0)]],seatAt:[...T(0,0,0)]}],
      parts:[part('M3 test screw',T(200,0,0),[T(200,0,0)],{center:[10,10,10]}),part('M3 test screw',T(300,0,0),[T(300,0,0)],{center:[50,10,10]})],
      extrusions:[],rails:[],belts:[],groups:{frame:'Frames',belts:'Belt paths'}};
    const {oc}=await instantiateKernel(compiled);
    const {step,stats}=await assembleStep(oc,build,{fetchFile:async()=>source});
    assert.equal(stats.placedReused,1,'only the screw the station file does not hold at its centre is drawn from the library');
    const screws=readStepStructure(new TextDecoder().decode(step)).leaves.filter(leaf=>/M3 test screw/.test(leaf.names.join('>')))
      .map(leaf=>[at(leaf.matrix,3),at(leaf.matrix,7)].map(v=>Math.round(v)).join(','));
    assert.deepEqual(screws.sort(),['10,10','30,10','300,0'],'the station file\'s two screws once each, and the one it does not hold');
  });

  // ── a part library: one unnamed part per file, placed whole at every occurrence, in its CAD assembly ──
  // A part STEP of a part library (core/step-assembly/adapters/part-library.ts) holds one solid whose
  // product carries no name. Each reading names its part and its assembly path: the shape is written once
  // and placed at every seat, under the assembly the occurrence has in the CAD.
  test('a one-part file read for two assemblies is written once and placed at every seat, under its own names',async()=>{
    const {oc:writerKernel}=await instantiateKernel(compiled);
    const ext=(v:string)=>new writerKernel.TCollection_ExtendedString(v,true);
    const doc=new writerKernel.TDocStd_Document(ext('XmlXCAF'));
    const shapes=writerKernel.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
    writerKernel.TDataStd_Name.Set(shapes.AddShape(new writerKernel.BRepPrimAPI_MakeBox(4,4,8).Shape(),false,false),ext(''));
    const writer=new writerKernel.STEPCAFControl_Writer();
    writer.SetNameMode(true);
    assert.ok(writer.Perform(doc,'/part.step',new writerKernel.Message_ProgressRange()));
    const partFile=writerKernel.FS.readFile('/part.step').slice();
    assert.deepEqual(readStepStructure(new TextDecoder('latin1').decode(partFile)).leaves.map(leaf=>leaf.names.join('')),[''],'one unnamed part');
    const library: import('./step-assembly/assembler.js').AssemblyInput={name:'A part-library build',
      sources:[
        {url:'mem://spacer.step',id:'a',folder:'',label:'Spacer',group:['Gantry','Front idler 1'],partName:'D6x3 spacer',seats:[[...T(10,0,0)],[...T(20,0,0)]]},
        {url:'mem://spacer.step',id:'b',folder:'',label:'Spacer',group:['Gantry','Front idler 2'],partName:'D6x3 spacer',seats:[[...T(-10,0,0)]]}],
      parts:[],extrusions:[],rails:[],belts:[]};
    const {oc}=await instantiateKernel(compiled);
    let fetched=0;
    const {step,stats}=await assembleStep(oc,library,{fetchFile:async()=>{ fetched++;return partFile; }});
    assert.equal(fetched,1,'the file is fetched once for both readings');
    assert.equal(stats.placedFromFiles,3);
    const text=new TextDecoder().decode(step);
    assert.equal([...text.matchAll(/MANIFOLD_SOLID_BREP\(/g)].length,1,'one shape, written once');
    const leaves=readStepStructure(text).leaves.map(leaf=>({path:leaf.names.map(n=>n.replace(/:\d+$/,'')).join(' > '),x:Math.round(at(leaf.matrix,3))}));
    assert.deepEqual(leaves.map(leaf=>leaf.path+' @'+leaf.x).sort(),
      ['Gantry > Front idler 1 > D6x3 spacer @10','Gantry > Front idler 1 > D6x3 spacer @20','Gantry > Front idler 2 > D6x3 spacer @-10'],
      'every seat under its own assembly, named as the reading names it');
  });

  // ── a file part that does not fit the mesh it stands for is left out and named, never drawn askew ──
  test('a file T-nut of another length fits no registration, is left out and is named unfitted',async()=>{
    const {oc}=await instantiateKernel(compiled);
    const ext=(v:string)=>new oc.TCollection_ExtendedString(v,true);
    // The file's T-nut is 16 mm long, the mesh Configure draws 12.5 mm: centred, each end misses by 1.75 mm.
    const block=(length:number)=>new oc.BRepPrimAPI_MakeBox(4.3,7.7,length).Shape();
    const doc=new oc.TDocStd_Document(ext('XmlXCAF'));
    const shapes=oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
    const label=shapes.AddShape(block(16),false,false);oc.TDataStd_Name.Set(label,ext('M3 2020 drop-in T-nut'));
    const root=shapes.NewShape();oc.TDataStd_Name.Set(root,ext('_Fasteners'));
    oc.TDataStd_Name.Set(shapes.AddComponent(root,label,new oc.TopLoc_Location(new oc.gp_Trsf())),ext('M3 2020 drop-in T-nut:1'));
    shapes.UpdateAssemblies();
    const writer=new oc.STEPCAFControl_Writer();writer.SetNameMode(true);
    assert.ok(writer.Perform(doc,'/long.step',new oc.Message_ProgressRange()));
    const file=oc.FS.readFile('/long.step').slice();
    const mesh=block(12.5);
    new oc.BRepMesh_IncrementalMesh(mesh,0.1,false,0.5,false).Perform(new oc.Message_ProgressRange());
    const points:number[]=[];
    const faces=new oc.TopExp_Explorer(mesh,oc.TopAbs_ShapeEnum.TopAbs_FACE);
    while(faces.More()){
      const where=new oc.TopLoc_Location(), tri=oc.BRep_Tool.Triangulation(oc.TopoDS.Face(faces.Current()),where,0);
      for(let n=1;tri&&n<=tri.NbNodes();n++){ const p=tri.Node(n);points.push(p.X(),p.Y(),p.Z()); }
      faces.Next();
    }
    const {oc:fresh}=await instantiateKernel(compiled);
    const {step,stats}=await assembleStep(fresh,{name:'Unfitted',sources:[{url:'mem://long.step',folder:'Fasteners',label:'Fasteners'}],
      parts:[part('M3 2020 drop-in T-nut',undefined,[T(0,0,0),T(0,20,0)],{group:['Frames','Left Y rail T-nuts'],meshPoints:points})],
      extrusions:[],rails:[],belts:[],groups:{frame:'Frames',belts:'Belt paths'}},{fetchFile:async()=>file});
    assert.deepEqual(stats.unfitted,[0],'the T-nut is named unfitted');
    assert.deepEqual(stats.unplaced,[],'not as a part no file carries');
    assert.equal(stats.placedReused,0,'and nothing is drawn for it');
    assert.ok(!readStepStructure(new TextDecoder('latin1').decode(step)).leaves.some(leaf=>leaf.names.some(name=>/T-nut/.test(name))),'no T-nut is in the file');
  });

  test('a file that is not STEP is named, never fatal',async()=>{
    const {oc}=await instantiateKernel(compiled);
    const broken=await assembleStep(oc,{...input,sources:[{url:'mem://sub.step',folder:'Test folder',label:'Test subassembly'}]},
      {fetchFile:async()=>new TextEncoder().encode('not a step file')});
    assert.match(must(at(broken.stats.sources,0).error,'the broken file error'),/not a readable STEP file/);
  });

  test('a frame build is written where the frame places it: members, rails and plates with their holes, rings and corners',async()=>{
    const {frameBuild}=await import('./frame-build.js');
    const {frameStepParts}=await import('./step-assembly/adapters/frame.js');
    const {frameProfileFiles,frameRailProfileFiles,gasketMesh,gasketStripMesh,meshVolumeMm3,panelMesh}=await import('./frame-geometry.js');
    const sections=Object.fromEntries(Object.entries({...frameProfileFiles(),...frameRailProfileFiles()}).map(([id,file])=>[id,read(`tests/fixtures/frame/${file}.profile.json`) as SectionProfile]));
    // Full cover on round verticals (the R20 top corners), gaskets and an overlap door; a flush door; a flying gantry's Z rails.
    for(const config of [{vertical:'44R',horizontal:'M',coverage:'F',gasket:'2'},{door:'F',gasket:'2'},{type:'FL',with_doors:'N'}]){
      const build=frameBuild(null,config,null,{ownGantry:false});
      const frame=frameStepParts(build,sections);
      const {oc}=await instantiateKernel(compiled);
      const {step,stats}=await assembleStep(oc,{name:'Frame',sources:[],parts:[],extrusions:frame.extrusions,rails:frame.rails,belts:[]},{fetchFile});
      const label=JSON.stringify(config);
      assert.equal(stats.generated.length,build.placements.length,label+': one solid per placed piece');
      assert.equal(frame.missing.filter(item=>item.what!=='Foam Tape (3mm)').reduce((sum,item)=>sum+(item.count||0),0),build.hardware.length,label+': the hardware is named, never drawn');
      // The generated solids come in the placements' order, extrusions and plates before rails.
      build.placements.filter(item=>!item.rail).forEach((item,i)=>{
        if(!item.panel) return;
        const want=meshVolumeMm3(item.kind==='gasket'?gasketMesh({...item.panel,ringWidthMm:must(item.panel.ringWidthMm,'a ring')}):item.kind==='gasket-strip'?gasketStripMesh(item.panel):panelMesh(item.panel));
        const got=at(stats.generated,i).volumeMm3;
        assert.ok(Math.abs(got-want)<want*2e-3,label+': '+at(stats.generated,i).name+' is the plate the scene draws, '+got+' against '+want);
      });
      // Read back: every solid's box is a placement's box.
      oc.FS.writeFile('/frame.step',step);
      const reader=new oc.STEPControl_Reader();
      reader.ReadFile('/frame.step');reader.TransferRoots(new oc.Message_ProgressRange());
      const boxes:number[][]=[];
      const solids=new oc.TopExp_Explorer(reader.Shape(1),oc.TopAbs_ShapeEnum.TopAbs_SOLID);
      while(solids.More()){ const box=new oc.Bnd_Box();oc.BRepBndLib.AddOptimal(solids.Current(),box,false,false);boxes.push([box.GetXMin(),box.GetYMin(),box.GetZMin(),box.GetXMax(),box.GetYMax(),box.GetZMax()]);solids.Next(); }
      assert.equal(boxes.length,build.placements.length,label+': the file holds every piece');
      const left=[...boxes];
      build.placements.forEach(item=>{
        const want=[...item.bbox.min,...item.bbox.max];
        const k=left.findIndex(box=>box.every((v,j)=>Math.abs(v-at(want,j))<0.02));
        assert.ok(k>=0,label+': '+item.kind+' '+item.role+' '+item.pos+' at '+want.join(','));
        left.splice(k,1);
      });
    }
  });

  test('every frame bracket, screw, T-nut and shim is the served standard component, where the scene draws it, as many as the BOM buys',async t=>{
    const {frameBuild,frameBuildLines}=await import('./frame-build.js');
    const {frameStepParts}=await import('./step-assembly/adapters/frame.js');
    const {HARDWARE_PART_BOX_MM}=await import('./frame-hardware.js');
    const {FRAME_CATALOG_FILE,hardwareLabel,isFrameCatalog,setFrameCatalog}=await import('./frame-model.js');
    const {frameHardwareIndex,frameHardwareSteps,partStepFile}=await import('../pipeline/frame_hardware_steps.ts');
    const {standardComponentsRoot}=await import('../server/project_files.ts');
    const fs=await import('node:fs');
    const path=await import('node:path');
    const steps=frameHardwareSteps(), index=frameHardwareIndex(steps);
    if(steps.unavailable){ t.skip(steps.unavailable);return; }
    const bytes=new Map(steps.parts.map(step=>[step.file,partStepFile('files/STEP-parts/'+step.file)]));
    if([...bytes.values()].some(file=>!file)){ t.skip('the standard component STEPs are not in this checkout');return; }
    const standardDir=standardComponentsRoot();
    const catalogFile=standardDir?path.join(standardDir,FRAME_CATALOG_FILE):null;
    if(catalogFile&&fs.existsSync(catalogFile)){
      const parsed:unknown=JSON.parse(fs.readFileSync(catalogFile,'utf8'));
      if(isFrameCatalog(parsed)) setFrameCatalog(parsed);
    }
    try{
    assert.equal(steps.parts.length,11,'every frame hardware part is cleared and served: '+JSON.stringify(steps.refused));
    const fetchPart=async(url:string)=>must(bytes.get(url.replace('mem://files/STEP-parts/','')),url);
    for(const config of [{type:'FL'},{vertical:'44',horizontal:'24',brackets:'M'},{panel:'5',gasket:'2'}]){
      const build=frameBuild(null,config,null,{ownGantry:true}), label=JSON.stringify(config);
      const frame=frameStepParts(build,{},index,link=>'mem://'+link);
      assert.ok(!frame.missing.some(item=>item.what in index.parts),label+': no hardware is left missing');
      const {oc}=await instantiateKernel(compiled);
      const {step}=await assembleStep(oc,{name:'Hardware',sources:frame.sources,parts:[],extrusions:[],rails:[],belts:[]},{fetchFile:fetchPart});
      oc.FS.writeFile('/hardware.step',step);
      const reader=new oc.STEPControl_Reader();reader.ReadFile('/hardware.step');reader.TransferRoots(new oc.Message_ProgressRange());
      const boxes:number[][]=[];
      const solids=new oc.TopExp_Explorer(reader.Shape(1),oc.TopAbs_ShapeEnum.TopAbs_SOLID);
      while(solids.More()){ const box=new oc.Bnd_Box();oc.BRepBndLib.AddOptimal(solids.Current(),box,false,false);boxes.push([box.GetXMin(),box.GetYMin(),box.GetZMin(),box.GetXMax(),box.GetYMax(),box.GetZMax()]);solids.Next(); }
      const names=readStepStructure(new TextDecoder('latin1').decode(step)).leaves.map(leaf=>at(leaf.names,leaf.names.length-1).replace(/:\d+$/,'').replace(/ \(model: .*\)$/,''));
      const lines=frameBuildLines(build);
      for(const part of new Set(build.hardware.map(item=>hardwareLabel(item.part))))
        assert.equal(names.filter(name=>name===part).length,lines.filter(line=>line.name===part).reduce((sum,line)=>sum+line.quantity,0),label+': '+part+' as many as the BOM buys');
      assert.equal(boxes.length,build.hardware.length,label+': one solid per piece of hardware');
      const left=[...boxes];
      build.hardware.forEach(item=>{
        const [lo,hi]=HARDWARE_PART_BOX_MM[item.part], m=item.matrix;
        const corners=[0,1,2,3,4,5,6,7].map(c=>[0,1,2].map(k=>c&(1<<k)?at(hi,k):at(lo,k))).map(p=>[0,1,2].map(r=>at(m,r)*at(p,0)+at(m,4+r)*at(p,1)+at(m,8+r)*at(p,2)+at(m,12+r)));
        const want=[0,1,2].map(k=>Math.min(...corners.map(p=>at(p,k)))).concat([0,1,2].map(k=>Math.max(...corners.map(p=>at(p,k)))));
        const k=left.findIndex(box=>box.every((v,j)=>Math.abs(v-at(want,j))<0.2));
        assert.ok(k>=0,label+': '+item.part+' '+item.owner+' at '+want.map(v=>v.toFixed(2)).join(','));
        left.splice(k,1);
      });
    }
    }finally{ setFrameCatalog(null); }
  });
}
