import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LIBRARY_PART_NAMES,loadPartNames,partNamesDocument,partOrdering,readPartNames,setLibraryPartNames,setPartNames,tablePartName} from './part-names.js';

test('reading contributor files never replaces the active project table',async()=>{
 const oldFetch=globalThis.fetch;
 const owner={version:1,names:{},ordering:{Plate:{file:'owner.stl'}}};
 setPartNames(owner);
 try{
  globalThis.fetch=async()=>Response.json({version:1,names:{},ordering:{Plate:{file:'other.stl'}}});
  const other=await readPartNames('variants/projects/other/');
  assert.equal(partOrdering('Plate',other)?.file,'other.stl');
  assert.equal(partOrdering('Plate')?.file,'owner.stl');
  globalThis.fetch=async()=>Response.json({version:1,names:{},ordering:{Plate:{file:123}}});
  assert.equal(await readPartNames('variants/projects/invalid/'),null);
  assert.equal(partNamesDocument(),owner);
 }finally{globalThis.fetch=oldFetch;setPartNames(null);}
});

test('an explicitly absent optional names table makes no request and clears the prior project',async()=>{
 const oldFetch=globalThis.fetch;
 const calls:string[]=[];
 globalThis.fetch=(async(input:RequestInfo|URL)=>{calls.push(String(input));return new Response(null,{status:404});});
 try{
  setPartNames({version:1,names:{Screw:'Renamed screw'}});
  await loadPartNames('variants/projects/without-names/',false);
  assert.deepEqual(calls,[LIBRARY_PART_NAMES],'only the shared library is asked for');
  calls.length=0;
  assert.equal(partNamesDocument(),null);
  assert.equal(tablePartName('Screw'),null);

  const prevDoc=globalThis.document;
  globalThis.document=({
    documentElement:{dataset:{}},
    getElementById:(id:string)=>id==='builder-absent-files'?{textContent:JSON.stringify({version:1,files:['variants/projects/dev-absent/part_names.json',LIBRARY_PART_NAMES]})}:null
  }) as unknown as Document;
  try{
    await loadPartNames('variants/projects/dev-absent/',true);
    assert.deepEqual(calls,[]);
  }finally{globalThis.document=prevDoc;}
 }finally{globalThis.fetch=oldFetch;setPartNames(null);}
});

test('present and legacy projects still load and validate their names',async()=>{
 const oldFetch=globalThis.fetch;
 const calls:string[]=[];
 globalThis.fetch=(async(input:RequestInfo|URL)=>{calls.push(String(input));return Response.json({version:1,names:{Screw:'Mounting screw'}});});
 try{
  await loadPartNames('variants/projects/present/',true);
  assert.equal(tablePartName('Screw'),'Mounting screw');
  await loadPartNames('variants/projects/legacy/');
  assert.equal(tablePartName('Screw'),'Mounting screw');
  assert.deepEqual(calls.filter(c=>c!==LIBRARY_PART_NAMES),['variants/projects/present/part_names.json','variants/projects/legacy/part_names.json']);
  globalThis.fetch=(async()=>Response.json({version:1,names:{Screw:42}}));
  await loadPartNames('variants/projects/invalid/',true);
  assert.equal(partNamesDocument(),null);
 }finally{globalThis.fetch=oldFetch;setPartNames(null);}
});

test('library parts take the shared component library name, project-local parts keep the project name',async()=>{
 const oldFetch=globalThis.fetch;
 const calls:string[]=[];
 globalThis.fetch=(async(input:RequestInfo|URL)=>{calls.push(String(input));return Response.json(String(input)===LIBRARY_PART_NAMES?{version:1,names:{'Part A':'Library part A','Part C':'Library part C'}}:{version:1,names:{'Part A':'Project part A','Part B':'Project part B'}});});
 try{
  setPartNames({version:1,names:{'Part A':'Project part A','Part B':'Project part B'}});
  assert.equal(tablePartName('Part A:2'),'Project part A','before the library loads, nothing changes');
  await loadPartNames('variants/projects/project-a/');
  assert.deepEqual(calls,['variants/projects/project-a/part_names.json',LIBRARY_PART_NAMES]);
  assert.equal(tablePartName('Part A:2'),'Library part A','a library part shows its library name over the project table');
  assert.equal(tablePartName('Part B'),'Project part B','a project-local part keeps its project name');
  assert.equal(tablePartName('Part C'),'Library part C','a library part the project never named still takes the library name');
  assert.equal(tablePartName('constructor'),null);
  const mounted={version:1,names:{'Part B':'Mounted part B','Part D':'Mounted part D'}};
  assert.equal(tablePartName('Part B',mounted),'Mounted part B','a mounted project resolves through its own table');
  assert.equal(tablePartName('Part A',mounted),'Library part A','and then the library, through the same resolver');
  assert.equal(tablePartName('Part D'),null,'the host table never answers for the mounted table');
 }finally{globalThis.fetch=oldFetch;setPartNames(null);setLibraryPartNames(null);}
});

test('without a component library no request is made and names are unchanged',async()=>{
 const oldFetch=globalThis.fetch;
 const calls:string[]=[];
 globalThis.fetch=(async(input:RequestInfo|URL)=>{calls.push(String(input));return new Response(null,{status:404});});
 const prevDoc=globalThis.document;
 try{
  globalThis.document=({
   documentElement:{dataset:{}},
   getElementById:(id:string)=>id==='builder-absent-files'?{textContent:JSON.stringify({version:1,files:[LIBRARY_PART_NAMES]})}:null
  }) as unknown as Document;
  await loadPartNames('variants/projects/project-a/',false);
  assert.deepEqual(calls,[]);
  globalThis.document=prevDoc;
  await loadPartNames('variants/projects/project-a/',false);
  assert.deepEqual(calls,[LIBRARY_PART_NAMES],'a missing library answers 404 and is ignored');
  setPartNames({version:1,names:{'Part A':'Project part A'}});
  assert.equal(tablePartName('Part A'),'Project part A');
  globalThis.fetch=(async()=>Response.json({version:1,names:{'Part A':7}}));
  await loadPartNames('variants/projects/project-a/',false);
  setPartNames({version:1,names:{'Part A':'Project part A'}});
  assert.equal(tablePartName('Part A'),'Project part A','an invalid library is ignored');
 }finally{globalThis.fetch=oldFetch;globalThis.document=prevDoc;setPartNames(null);setLibraryPartNames(null);}
});
