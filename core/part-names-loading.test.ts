import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadPartNames,partNamesDocument,partOrdering,readPartNames,setPartNames,tablePartName} from './part-names.js';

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
  assert.deepEqual(calls,[]);
  assert.equal(partNamesDocument(),null);
  assert.equal(tablePartName('Screw'),null);

  const prevDoc=globalThis.document;
  globalThis.document=({
    documentElement:{dataset:{}},
    getElementById:(id:string)=>id==='builder-absent-files'?{textContent:JSON.stringify({version:1,files:['variants/projects/dev-absent/part_names.json']})}:null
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
  assert.deepEqual(calls,['variants/projects/present/part_names.json','variants/projects/legacy/part_names.json']);
  globalThis.fetch=(async()=>Response.json({version:1,names:{Screw:42}}));
  await loadPartNames('variants/projects/invalid/',true);
  assert.equal(partNamesDocument(),null);
 }finally{globalThis.fetch=oldFetch;setPartNames(null);}
});
