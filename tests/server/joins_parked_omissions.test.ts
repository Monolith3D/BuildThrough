import assert from 'node:assert/strict';
import {test} from 'node:test';
import {omittedOccurrences} from '../../server/joins/declarations.ts';

test('parked omissions cover their subtree without hiding identical fasteners elsewhere',()=>{
  const parts=[{occId:'heater-screw',name:'M3 screw',path:['Machine:1','Heater:1','M3 screw:1']},{occId:'frame-screw',name:'M3 screw',path:['Machine:1','Frame:1','M3 screw:1']}];
  const declaration={component:'*',duplicates:[],reason:'Heater is parked',kind:'parked' as const,in:['Heater:1']};
  assert.deepEqual([...omittedOccurrences([declaration],parts)],['heater-screw']);
});

test('duplicate omissions retain their existing whole-name matching',()=>{
  assert.deepEqual([...omittedOccurrences([{component:'Rigid belt',duplicates:['smart:belt'],reason:'Smart belt replaces it'}],[{occId:'belt',name:'Rigid belt'},{occId:'screw',name:'M3 screw'}])],['belt']);
});

test('parked declarations round-trip and refuse claimed parts or unbounded scope',async()=>{
  const fs=await import('node:fs');
  const os=await import('node:os');
  const path=await import('node:path');
  const {declareOmission,readOmissions}=await import('../../server/joins/declarations.ts');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'parked-omissions-'));
  const previous=process.env['JOINS_STORE_DIR'];
  process.env['JOINS_STORE_DIR']=root;
  try{
    const project={dataset:'parked-test',occ:new Map([['h',{occId:'h',name:'M3 screw',path:['Heater:1','M3 screw:1']}],['f',{occId:'f',name:'M3 screw',path:['Frame:1','M3 screw:1']}],['other',{occId:'other',name:'Other'}],['another',{occId:'another',name:'Another'}],['last',{occId:'last',name:'Last'}]])};
    const raw={component:'*',kind:'parked',in:['Heater:1'],reason:'Heater awaits its design',expectedRev:0};
    assert.throws(()=>declareOmission(project,{...raw,in:['*']},()=>null));
    assert.throws(()=>declareOmission(project,raw,id=>id==='h'?'install-heater':null));
    const result=declareOmission(project,raw,()=>null);
    assert.equal(result.omission.occurrences,1);
    const stored=readOmissions(path.join(root,'parked-test','omissions.json'));
    assert.equal(stored.rev,1);
    assert.deepEqual([...omittedOccurrences(stored.omissions,project.occ.values())],['h']);
    assert.throws(()=>declareOmission(project,raw,()=>null));
    declareOmission(project,{...raw,in:['Frame:1'],expectedRev:1},()=>null);
    assert.equal(readOmissions(path.join(root,'parked-test','omissions.json')).omissions.length,2);
  }finally{
    if(previous===undefined)delete process.env['JOINS_STORE_DIR'];else process.env['JOINS_STORE_DIR']=previous;
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test('a parked subtree does not clash with a duplicate it never covers',async()=>{
  const fs=await import('node:fs');
  const os=await import('node:os');
  const path=await import('node:path');
  const {declareOmission,readOmissions}=await import('../../server/joins/declarations.ts');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'parked-clash-'));
  const previous=process.env['JOINS_STORE_DIR'];
  process.env['JOINS_STORE_DIR']=root;
  try{
    const project={dataset:'parked-clash',occ:new Map([
      ['h',{occId:'h',name:'Fan',path:['Machine:1','Heater:1','Fan:1']}],
      ['x',{occId:'x',name:'Crown extrusion',path:['Machine:1','Frame:1','Crown extrusion:1']}],
      ['stub',{occId:'stub',name:'Context stub',path:['Machine:1','Clip:1','Context stub:1']}],
      ['a',{occId:'a',name:'A'}],['b',{occId:'b',name:'B'}],['c',{occId:'c',name:'C'}],['d',{occId:'d',name:'D'}]])};
    declareOmission(project,{component:'*',kind:'parked',in:['Heater:1'],reason:'Heater awaits its design',expectedRev:0},()=>null);
    // The parked heater leaves out only its own subtree, so the frame extrusion a context stub duplicates is kept.
    const result=declareOmission(project,{component:'Context stub',duplicates:['Crown extrusion'],reason:'A context stub of the crown extrusion',expectedRev:1},()=>null);
    assert.equal(result.omission.occurrences,1);
    assert.equal(readOmissions(path.join(root,'parked-clash','omissions.json')).omissions.length,2);
    // A parked subtree that does hold the duplicated part still clashes.
    assert.throws(()=>declareOmission(project,{component:'*',kind:'parked',in:['Frame:1'],reason:'Frame parked',expectedRev:2},()=>null),/would each leave out what the other keeps/);
  }finally{
    if(previous===undefined)delete process.env['JOINS_STORE_DIR'];else process.env['JOINS_STORE_DIR']=previous;
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test('declareOmission, listOmissions and removeOmission enforce shape, broad, smart, self-clash and trimmed scope rules',async()=>{
  const fs=await import('node:fs');
  const os=await import('node:os');
  const path=await import('node:path');
  const {declareOmission,listOmissions,omissionsFile,readOmissions,removeOmission}=await import('../../server/joins/declarations.ts');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'omissions-full-'));
  const previous=process.env['JOINS_STORE_DIR'];
  process.env['JOINS_STORE_DIR']=root;
  try{
    const project={dataset:'omissions-full',occ:new Map([
      ['b1',{occId:'b1',name:'Rigid belt',path:['Machine:1','Drive:1','Rigid belt:1']}],
      ['p1',{occId:'p1',name:'Heater fan',path:['Machine:1','Heater:1','Heater fan:1']}],
      ['p2',{occId:'p2',name:'Frame fan',path:['Machine:1','Frame:1','Frame fan:1']}],
      ['x1',{occId:'x1',name:'Bracket A'}],
      ['x2',{occId:'x2',name:'Bracket B'}],
      ['x3',{occId:'x3',name:'Spacer A'}],
      ['x4',{occId:'x4',name:'Spacer B'}],
      ['x5',{occId:'x5',name:'Washer'}],
      ['x6',{occId:'x6',name:'Nut'}],
      ['x7',{occId:'x7',name:'Rail'}]
    ])};

    assert.throws(()=>declareOmission(project,{component:'Rigid belt',kind:'bogus',duplicates:['Rail'],reason:'r',expectedRev:0},()=>null),/kind is parked/);
    assert.throws(()=>declareOmission(project,{component:'Rigid belt',in:['Drive:1'],duplicates:['Rail'],reason:'r',expectedRev:0},()=>null),/in scopes a parked/);
    assert.throws(()=>declareOmission(project,{component:'Rigid belt',reason:'r',expectedRev:0},()=>null),/duplicates lists/);
    assert.throws(()=>declareOmission(project,{component:'*',kind:'parked',in:['Heater:1'],duplicates:['Rail'],reason:'r',expectedRev:0},()=>null),/does not claim duplicate/);
    assert.throws(()=>declareOmission(project,{component:' ',duplicates:['Rail'],reason:'r',expectedRev:0},()=>null),/component is the CAD name/);
    assert.throws(()=>declareOmission(project,{component:'Rigid belt',duplicates:['Rail'],reason:' ',expectedRev:0},()=>null),/reason explains/);
    assert.throws(()=>declareOmission(project,{component:'NoSuchPart',duplicates:['Rail'],reason:'r',expectedRev:0},()=>null),/names no part/);
    assert.throws(()=>declareOmission(project,{component:'Rigid belt',duplicates:['NoSuchDup'],reason:'r',expectedRev:0},()=>null),/duplicates: NoSuchDup names no part/);
    assert.throws(()=>declareOmission(project,{component:'Rigid belt',duplicates:['Rigid belt'],reason:'r',expectedRev:0},()=>null),/which the omission itself leaves out/);
    assert.throws(()=>declareOmission(project,{component:'Rigid belt',duplicates:['smart:unknown'],reason:'r',expectedRev:0},()=>null,()=>[],['belt']),/names no smart object/);
    assert.throws(()=>declareOmission(project,{component:'*a*',duplicates:['Rail'],reason:'r',expectedRev:0},()=>null),/leaves parts out/);

    const smartRes=declareOmission(project,{component:'Rigid belt',duplicates:' smart:belt ',reason:'Smart belt draws it',expectedRev:0},()=>null,()=>[],['belt']);
    assert.equal(smartRes.rev,1);
    assert.deepEqual(smartRes.omission.components,['Rigid belt']);

    const broadRes=declareOmission(project,{component:'*a*',duplicates:['Nut'],reason:'Broad override',broad:true,count:8,expectedRev:1},()=>null);
    assert.equal(broadRes.rev,2);
    assert.equal(broadRes.omission.components.length,8);
    assert.deepEqual(broadRes.omission.duplicateComponents,['Nut']);

    // Replace existing omission by same identity without duplicating it.
    const replaced=declareOmission(project,{component:'Rigid belt',duplicates:['smart:belt'],reason:'Updated reason',expectedRev:2},()=>null,()=>[],['belt']);
    assert.equal(replaced.rev,3);
    assert.equal(listOmissions(project).omissions.length,2);

    // Two parked '*' omissions sort deterministically by identity regardless of insertion order.
    declareOmission(project,{component:'*',kind:'parked',in:[' Heater:1 '],reason:'Parked heater',expectedRev:3},()=>null);
    declareOmission(project,{component:'*',kind:'parked',in:['Frame:1'],reason:'Parked frame',expectedRev:4},()=>null);
    const listed=listOmissions(project);
    assert.equal(listed.rev,5);
    assert.deepEqual(listed.omissions.filter(o=>o.kind==='parked').map(o=>o.in),[['Frame:1'],['Heater:1']],'parked omissions sort deterministically by scope');

    // removeOmission validates shape, stale rev, unknown pattern, and trims scope entries.
    assert.throws(()=>removeOmission(project,{component:'',expectedRev:5}),/component is the pattern/);
    assert.throws(()=>removeOmission(project,{component:'*',expectedRev:4}),/expectedRev/);
    assert.throws(()=>removeOmission(project,{component:'Missing',expectedRev:5}),/no omission is declared/);
    const removedParked=removeOmission(project,{component:'*',in:[' Heater:1 '],expectedRev:5});
    assert.equal(removedParked.rev,6);
    assert.deepEqual(removedParked.removed,['Heater fan'],'removing a parked omission reports only its subtree components');
    assert.equal(listOmissions(project).omissions.filter(o=>o.kind==='parked').length,1);

    const removedByCovered=removeOmission(project,{component:'Rigid belt',expectedRev:6});
    assert.equal(removedByCovered.rev,7);
    assert.deepEqual(removedByCovered.removed,['Rigid belt'],'removing a duplicate omission never deletes an unrelated parked wildcard omission');
    assert.equal(listOmissions(project).omissions.filter(o=>o.kind==='parked').length,1,'unrelated parked Frame:1 omission survives');

    fs.writeFileSync(omissionsFile(project.dataset),JSON.stringify({format:'wrong',omissions:[]}));
    assert.throws(()=>readOmissions(omissionsFile(project.dataset)),/is not a/);
  }finally{
    if(previous===undefined)delete process.env['JOINS_STORE_DIR'];else process.env['JOINS_STORE_DIR']=previous;
    fs.rmSync(root,{recursive:true,force:true});
  }
});
