import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import ts from 'typescript';
import { readBuilderRoute, legacyAddressToHash } from '../core/builder-route.js';
import { configurableMatrix } from '../core/build-lanes.js';
import { allLeases } from '../core/state-lease.js';

// Execute the shipped bootstrap function with its I/O boundaries controlled.
// Importing app.js itself would also start WebGL and the live dataset loader.
const source=readFileSync(new URL('./app.js',import.meta.url),'utf8');
const parsed=ts.createSourceFile('app.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const declaration=parsed.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='applyInitialRoute');
assert.ok(declaration,'the deployed entry owns initial routing');
const bootstrap=declaration.getText(parsed);
const code='M-FI-A-9-0-P-S-NP-NP-N-N';
function deferred(){let resolve=(_value?:unknown):void=>{},reject=(_reason?:unknown):void=>{};const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function fixture(hash:string,{project='example',matrixReady=false,target,ds={},matrixDoc}: {project?:string; matrixReady?:boolean; target?:string; ds?:Record<string,unknown>; matrixDoc?:object}={}){
  const location=new URL('https://builder.invalid/builder.html'+hash);
  const ST:{projKey:string;MAT:object|null;configured:boolean;treeCfg:Record<string,string>;_navTok:number;_baseView?:string;DS:Record<string,unknown>}={projKey:project,MAT:matrixReady?(matrixDoc||{}):null,configured:false,treeCfg:{},_navTok:0,DS:ds};
  const calls:string[]=[],matrix=deferred(),intro=deferred();
  // The route and project leases read the fixture record, like the owners they stand for.
  const routeLease=()=>{const token=ST._navTok;return {current:()=>token===ST._navTok};};
  const projectLease=()=>{const ds=ST.DS;return {current:()=>ds===ST.DS};};
  const setSurfaces=(key:'_baseView',value:string)=>(ST[key]=value);
  const setConfiguration=(key:'configured'|'treeCfg',value:boolean|Record<string,string>)=>{ if(key==='configured') ST.configured=value as boolean; else ST.treeCfg=value as Record<string,string>; };
  const run=runInNewContext('('+bootstrap+')',{
    ST,PROJECT_STATE:ST,MATRIX_STATE:ST,SURFACES_STATE:ST,setSurfaces,CONFIGURATION_STATE:ST,setConfiguration,configurableMatrix,routeLease,projectLease,allLeases,location,URLSearchParams,readBuilderRoute,legacyAddressToHash,
    history:{state:{},replaceState(_state:unknown,_title:unknown,url:string){location.href=new URL(url,location).href;}},
    loadMatrix(){calls.push('matrix');return matrix.promise.then(value=>{ if(matrixDoc) ST.MAT=matrixDoc; return value; });},
    applyMatrixBuild(){calls.push('resolve-build');},
    initialRouteView(_query:unknown,fallback:string,route:{view?:string}){return target||route.view||fallback;},
    introduction:{load(){calls.push('introduction');return intro.promise;}},
    enterBuilder(){calls.push('stage-picker');},
    enterConfig(){calls.push('configure');},
    finishInitialRoute(view:string){calls.push('finish:'+view);}
  }) as ()=>Promise<unknown>;
  return {run,ST,calls,matrix,intro,location};
}

for(const [suffix,view] of [['/deliverables','deliv'],['/front-idlers/3','preview'],['/about','about'],['/guide','guide'],['','builder']] as const){
  test('cold configured '+view+' enters only its destination after build resolution',async()=>{
    const f=fixture('#example/'+code+suffix);
    const pending=f.run();
    assert.deepEqual(f.calls,['matrix'],'no stage tiles or thumbnails before the build resolves');
    f.matrix.resolve({});await pending;
    assert.deepEqual(f.calls,['matrix','resolve-build',...(view==='builder'?['stage-picker']:[]),'finish:'+view]);
    assert.equal(f.ST.configured,true);
  });
}
test('already loaded matrix is reused and the picker is constructed once',async()=>{
  const f=fixture('#example/'+code,{matrixReady:true});await f.run();
  assert.deepEqual(f.calls,['resolve-build','stage-picker','finish:builder']);
});
test('withheld or unavailable destination still opens the resolved picker',async()=>{
  const f=fixture('#example/'+code+'/front-idlers/3',{matrixReady:true,target:'builder'});await f.run();
  assert.deepEqual(f.calls,['resolve-build','stage-picker','finish:builder']);
});
test('failed matrix rejects boot without opening any surface',async()=>{
  const f=fixture('#example/'+code+'/deliverables');const pending=f.run();
  f.matrix.reject(new Error('matrix unavailable'));
  await assert.rejects(pending,/matrix unavailable/);
  assert.deepEqual(f.calls,['matrix']);
});
test('Configure retains direct entry and its configured flag',async()=>{
  for(const hash of ['#example/configure','#example/'+code+'/configure']){
    const f=fixture(hash);const pending=f.run();
    assert.deepEqual(f.calls,['matrix']);f.matrix.resolve({});await pending;
    assert.deepEqual(f.calls,['matrix','configure','finish:config']);
    assert.equal(f.ST.configured,hash.includes(code));
  }
});
test('Introduction loads before entry without rewriting its page or picks',async()=>{
  const hash='#example/introduction/4/'+code;
  const f=fixture(hash);const pending=f.run();
  assert.deepEqual(f.calls,['introduction']);assert.equal(f.location.hash,hash);
  f.intro.resolve();await pending;
  assert.deepEqual(f.calls,['introduction','finish:intro']);assert.equal(f.ST.configured,false);
});
test('unconfigured About opens directly and a project landing still constructs its tile',async()=>{
  for(const [hash,expected] of [['#example/about',['finish:about']],['#example',['stage-picker','finish:builder']]] as const){
    const f=fixture(hash);await f.run();assert.deepEqual(f.calls,expected);assert.equal(f.ST.configured,false);
  }
});
test('legacy configured addresses are translated before destination selection',async()=>{
  const f=fixture('?project=example&c='+code+'&view=deliv',{matrixReady:true});await f.run();
  assert.equal(f.location.hash,'#example/'+code+'/deliverables');
  assert.deepEqual(f.calls,['resolve-build','finish:deliv']);
});
// A navigation while the initial entry waits owns the surfaces: the deferred entry stands down (the
// route lease), and so does an entry for a project that is no longer the loaded one (the project lease).
test('a navigation during the matrix wait keeps the initial entry out',async()=>{
  for(const [hash,before] of [['#example/'+code+'/deliverables',['matrix','resolve-build']],['#example/'+code,['matrix','resolve-build']],['#example/configure',['matrix']]] as const){
    const f=fixture(hash);const pending=f.run();
    f.ST._navTok++;   // the reader went somewhere else (supersedeRoute)
    f.matrix.resolve({});await pending;
    assert.deepEqual(f.calls,before,hash+': the build still resolves, no surface is entered and the route is not finished');
  }
});
test('a navigation during the introduction wait keeps the introduction out',async()=>{
  const f=fixture('#example/introduction/4/'+code);const pending=f.run();
  f.ST._navTok++;
  f.intro.resolve();await pending;
  assert.deepEqual(f.calls,['introduction']);
});
test('an entry for a replaced project stands down',async()=>{
  const f=fixture('#example/'+code+'/deliverables');const pending=f.run();
  f.ST.DS={};   // another project loaded in place
  f.matrix.resolve({});await pending;
  assert.deepEqual(f.calls,['matrix','resolve-build']);
});
test('zero-axis projects auto-configure on entry and skip empty Configure routes',async()=>{
  const single={axes:[],rows:[]};
  const landing=fixture('#example',{ds:{matrix:'variants/projects/example/decision_matrix.json'},matrixDoc:single});
  const pending=landing.run();
  landing.matrix.resolve(single);await pending;
  assert.deepEqual(landing.calls,['matrix','resolve-build','stage-picker','finish:builder']);
  assert.equal(landing.ST.configured,true);
  assert.deepEqual({...landing.ST.treeCfg},{});

  const directConfig=fixture('#example/configure',{ds:{matrix:'variants/projects/example/decision_matrix.json'},matrixDoc:single});
  const pendingConfig=directConfig.run();
  directConfig.matrix.resolve(single);await pendingConfig;
  assert.deepEqual(directConfig.calls,['matrix','resolve-build','stage-picker','finish:builder']);
  assert.equal(directConfig.ST.configured,true);

  const dimensional={axes:[],dimensions:[{id:'x',min:200,max:400,step:10,default:300}],rows:[]};
  const sized=fixture('#example',{ds:{matrix:'variants/projects/example/decision_matrix.json'},matrixDoc:dimensional});
  const pendingSized=sized.run();
  sized.matrix.resolve(dimensional);await pendingSized;
  assert.deepEqual(sized.calls,['matrix','stage-picker','finish:builder']);
  assert.equal(sized.ST.configured,false);
});
