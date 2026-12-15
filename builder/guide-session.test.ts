import assert from 'node:assert/strict';
import {mock, test} from 'node:test';
import {createBuilderGuideSession, type GuideLoadOwnership} from './reader-surfaces.js';
import {at, must} from '../core/checked.js';

const tick=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
interface Sequence { steps:string[] }
interface Job { ownership:GuideLoadOwnership; reject:(reason:unknown)=>void; resolve:(value:Sequence)=>void }
function fixture(){
  let identity={project:'one'},sequence:Sequence|null=null;
  const jobs:Job[]=[],prepared:Sequence[]=[],loaded:(Sequence|null)[]=[];
  const session=createBuilderGuideSession({
    identity:()=>identity,sequence:()=>sequence,
    load:ownership=>new Promise<void>((resolve,reject)=>{
      jobs.push({ownership,reject,resolve:value=>{
        // The real document adapter uses the same check before adopting data.
        if(ownership.owns())sequence=value;
        resolve();
      }});
    }),
    prepare:value=>prepared.push(value),loaded:()=>loaded.push(sequence),
  });
  return {session,jobs,prepared,loaded,
    get sequence(){return sequence;},
    set sequence(value:Sequence|null){sequence=value;},
    changeProject(){identity={project:'two'};sequence=null;},
  };
}

test('a complete guide session needs no global Builder state or renderer',async()=>{
  // A complete guide session needs neither global Builder state nor a renderer.
  const f=fixture(),a=f.session.ensure(),b=f.session.ensure();
  assert.equal(a,b,'concurrent guide consumers share their actual promise');
  await tick();assert.equal(f.jobs.length,1);
  const sequence={steps:['first']};at(f.jobs,0).resolve(sequence);
  await a;assert.deepEqual(f.prepared,[sequence]);assert.deepEqual(f.loaded,[sequence]);
  await f.session.ensure();f.session.prepare();
  assert.equal(f.jobs.length,1);assert.equal(f.prepared.length,1);assert.equal(f.loaded.length,1);
  f.sequence={steps:['replacement']};await f.session.ensure();
  assert.equal(f.prepared.length,2,'each adopted sequence prepares its own scene');
  f.changeProject();f.sequence=sequence;f.session.prepare();
  assert.equal(f.prepared.length,3,'project identity also scopes preparation');
  f.session.dispose();
});

test('a refused load can be retried',async()=>{
  // A refused load can be retried; old completion cannot clear a newer request.
  const f=fixture(),failed=f.session.ensure();
  const refused=assert.rejects(failed,/missing/);await tick();
  at(f.jobs,0).reject(new Error('missing'));await refused;
  const retry=f.session.ensure();await tick();assert.equal(f.jobs.length,2);
  at(f.jobs,1).resolve({steps:['retry']});await retry;
  assert.equal(f.prepared.length,1);assert.equal(f.loaded.length,1);f.session.dispose();
});

test('a project switch supersedes the old request',async()=>{
  // A project switch starts a new request, aborts the old read and rejects its
  // adoption even if the transport ignores AbortSignal and replies later.
  const f=fixture(),old=f.session.ensure();
  // A live read of the adopted sequence: the null check below would otherwise narrow f.sequence for good.
  const adopted=()=>f.sequence;
  const superseded=assert.rejects(old,/superseded/);await tick();
  f.changeProject();const next=f.session.ensure();await tick();await superseded;
  assert.equal(f.jobs.length,2);assert(at(f.jobs,0).ownership.signal.aborted);
  assert.equal(at(f.jobs,0).ownership.owns(),false);
  at(f.jobs,0).resolve({steps:['obsolete']});await tick();
  assert.equal(f.sequence,null);assert.equal(f.loaded.length,0);
  assert.equal(f.session.ensure(),next,'old cleanup cannot erase the new in-flight request');
  at(f.jobs,1).resolve({steps:['current']});await next;
  assert.deepEqual(must(adopted(),'the adopted sequence').steps,['current']);assert.equal(f.prepared.length,1);f.session.dispose();
});

test('ownership also changes without a second caller',async()=>{
  // Ownership also changes when no second caller has requested the new project.
  const f=fixture(),old=f.session.ensure();
  const superseded=assert.rejects(old,/superseded/);await tick();
  f.changeProject();at(f.jobs,0).resolve({steps:['obsolete']});await superseded;
  assert.equal(f.sequence,null);assert.equal(f.prepared.length,0);assert.equal(f.loaded.length,0);
  f.session.dispose();
});

test('the interactive deadline',async()=>{
  // Keep the interactive deadline, without spending thirty seconds in the test.
  mock.timers.enable({apis:['setTimeout']});
  try{
    // Initial boot has no new deadline or eager scene preparation. Configure can
    // therefore use a sequence fallback without creating its guide-only copies.
    const initial=fixture(),boot=initial.session.loadInitial();await tick();
    mock.timers.tick(60000);assert.equal(at(initial.jobs,0).ownership.signal.aborted,false);
    at(initial.jobs,0).resolve({steps:['boot']});await boot;
    assert.equal(initial.prepared.length,0);assert.equal(initial.loaded.length,0);
    await initial.session.ensure();assert.equal(initial.prepared.length,1);
    assert.equal(initial.jobs.length,1);initial.session.dispose();

    // Navigation that arrives during boot joins the same load and asks it to
    // prepare the scene. It cannot impose a new timeout on that initial request.
    const joined=fixture(),booting=joined.session.loadInitial(),navigating=joined.session.ensure();
    assert.equal(booting,navigating);await tick();mock.timers.tick(60000);
    assert.equal(joined.jobs.length,1);assert.equal(at(joined.jobs,0).ownership.signal.aborted,false);
    at(joined.jobs,0).resolve({steps:['shared boot']});await navigating;
    assert.equal(joined.prepared.length,1);assert.equal(joined.loaded.length,1);joined.session.dispose();

    const f=fixture(),old=f.session.ensure();
    const timedOut=assert.rejects(old,/timed out/);await tick();
    mock.timers.tick(29999);assert.equal(at(f.jobs,0).ownership.signal.aborted,false);
    mock.timers.tick(1);await timedOut;
    assert.equal(at(f.jobs,0).ownership.signal.aborted,true);
    assert.equal(at(f.jobs,0).ownership.owns(),false);
    const retry=f.session.ensure();await tick();
    at(f.jobs,0).resolve({steps:['too late']});await tick();
    assert.equal(f.sequence,null);assert.equal(f.session.ensure(),retry);
    at(f.jobs,1).resolve({steps:['retry']});await retry;
    assert.equal(f.loaded.length,1);f.session.dispose();
  }finally{mock.timers.reset();}
});

test('permanent exit settles waiters and prevents later effects',async()=>{
  // Permanent exit settles waiters immediately and prevents all later effects.
  for(const entry of ['ensure','loadInitial'] as const){
    const f=fixture(),pending=f.session[entry]();
    const disposed=assert.rejects(pending,/disposed/);await tick();f.session.dispose();await disposed;
    assert(at(f.jobs,0).ownership.signal.aborted);assert.equal(at(f.jobs,0).ownership.owns(),false);
    at(f.jobs,0).resolve({steps:['late']});await tick();f.session.prepare();f.session.dispose();
    assert.equal(f.sequence,null);assert.equal(f.prepared.length,0);assert.equal(f.loaded.length,0);
    await assert.rejects(f.session.ensure(),/disposed/);assert.equal(f.jobs.length,1);
  }
});

test('disposal before the loader microtask starts no request',async()=>{
  // Disposal before the loader's microtask does not start a network request.
  for(const entry of ['ensure','loadInitial'] as const){
    const f=fixture(),pending=f.session[entry]();
    const disposed=assert.rejects(pending,/disposed/);f.session.dispose();await disposed;
    assert.equal(f.jobs.length,0);
  }
});

test('failed scene preparation is retryable',async()=>{
  // Failed scene preparation is retryable, and synchronous adapter errors settle.
  const sequence={steps:[]};let attempts=0;
  const session=createBuilderGuideSession({identity:()=>undefined,sequence:()=>sequence,
    load:async()=>{throw new Error('unexpected read');},loaded:()=>{},
    prepare:()=>{if(++attempts===1)throw new Error('prepare failed');},
  });
  assert.throws(()=>session.prepare(),/prepare failed/);await session.ensure();
  assert.equal(attempts,2);session.dispose();
  const failing=createBuilderGuideSession({identity:()=>undefined,sequence:()=>null,
    load:()=>{throw new Error('synchronous adapter failure');},prepare:()=>{},loaded:()=>{},
  });
  await assert.rejects(failing.ensure(),/synchronous adapter/);
  await assert.rejects(failing.ensure(),/synchronous adapter/);failing.dispose();
});
