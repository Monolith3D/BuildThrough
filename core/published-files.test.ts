// A build's published files (core/published-files.ts): the document's door, the build a configuration and its typed
// sizes are, the BOM rows and package files the Download page takes from it (core/bom.ts), the package a project that
// publishes its builds withholds from every other size, and the pipeline that reads them from a clone at its pinned
// commit (pipeline/published_files.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setConfiguration } from './state-configuration.js';
import { setBuilderDocs } from './state-builder-docs.js';
import { setModel } from './state-model.js';
import { setMatrix } from './state-matrix.js';
import { allFileParts, bomCsv, bomIdentity, configuredBom, currentBomRows, currentPublishedBuild, downloadBom, downloadBomIssue, downloadBomRows, packageFolder, publishedPackageState } from './bom.js';
import { at, must } from './checked.js';
import { PUBLISHED_FILES_FORMAT, publishedBomItems, publishedBuild, publishedBuildFor, publishedBuildValues, publishedFileUrl, publishedFolder, publishedPackageFiles, validatePublishedFiles } from './published-files.js';
import type { PublishedFilesDocument } from './published-files.js';
import type { MatrixDocument } from './matrix-document.js';
import { authoredPath, gitRelease, parseCsv, publishedDocument } from '../pipeline/published_files.ts';
import type { PublishedAuthored } from '../pipeline/published_files.ts';

const sized=(id:string)=>({id,label:id,unit:'mm',min:150,max:600,step:50,default:250});
const matrix:MatrixDocument={version:1,sections:[],rows:[],
  axes:[{id:'family',values:[{code:'FL',default:true},{code:'FI'}]}],
  dimensions:[sized('build_x'),sized('build_y'),sized('build_z')]};
const when=(family:string,x:number,y:number,z:number)=>({family,build_x:String(x),build_y:String(y),build_z:String(z)});

const doc:PublishedFilesDocument={
  format:PUBLISHED_FILES_FORMAT,repository:'https://github.com/example/parts/blob/main/',everyBuild:['CAD/whole.step'],
  builds:[
    {when:when('FI',300,300,250),bom:'BOM/small.csv',sha256:'a',files:['BOM/small.csv','STLs/Short/[a]_rail_x2.stl','CAD/whole.step'],rows:[
      {category:'Printed parts',name:'[a]_rail_x2',quantity:2,file:'STLs/Short/[a]_rail_x2.stl'},
      {category:'Hardware',name:'M3 nut',quantity:4},
      {category:'Supplies',name:'Tape',quantity:1.5,unit:'m'},
      {category:'Notes',name:'Printed volume',note:'12 cm3'},
    ]},
    {when:when('FI',300,300,300),bom:'BOM/cube.csv',sha256:'b',files:['BOM/cube.csv','CAD/whole.step'],rows:[{category:'Hardware',name:'M3 nut',quantity:8}]},
  ],
};

test('the document door refuses what the Builder cannot use', ()=>{
  assert.deepEqual(validatePublishedFiles(doc),[]);
  const broken=structuredClone(doc);
  broken.repository='https://example.com/parts';
  const [first,second]=[at(broken.builds,0),at(broken.builds,1)];
  second.when=when('FI',300,300,250);
  at(first.rows,0).file='STLs/elsewhere.stl';
  first.files=first.files.filter(file=>file!=='BOM/small.csv');
  first.rows.push({category:'Hardware',name:'Bare line'});
  const problems=validatePublishedFiles(broken).join('\n');
  for(const expected of ['repository','names a build an earlier entry already names','must be one of the build\'s files','must carry the build\'s BOM','neither a quantity nor a note'])
    assert.ok(problems.includes(expected),expected+' in '+problems);
  assert.ok(validatePublishedFiles({...doc,everyBuild:['../outside.step']}).length,'a path out of the repository is refused');
});

test('a build is its printer and its typed sizes exactly: 300 x 300 x 250 is not 300 x 300 x 300, and nothing near a release is one', ()=>{
  assert.deepEqual(publishedBuildValues(matrix,{family:'FI',size:'300X300X250'},{build_x:300,build_y:300,build_z:250}),
    {family:'FI',size:'300X300X250',build_x:'300',build_y:'300',build_z:'250'});
  assert.equal(publishedBuildFor(doc,matrix,{family:'FI'},{build_x:300,build_y:300,build_z:250})?.bom,'BOM/small.csv');
  assert.equal(publishedBuildFor(doc,matrix,{family:'FI'},{build_x:300,build_y:300,build_z:300})?.bom,'BOM/cube.csv');
  for(const [family,size] of [['FL',{build_x:300,build_y:300,build_z:250}],['FI',{build_x:300,build_y:300,build_z:251}],['FI',{build_x:300,build_y:400,build_z:250}],['FI',{build_x:300,build_y:300,build_z:350}]] as const)
    assert.equal(publishedBuildFor(doc,matrix,{family},size),null,`${family} ${JSON.stringify(size)} is no release`);
  assert.equal(publishedBuildFor(doc,matrix,{family:'FI'},{build_x:300,build_y:300}),doc.builds[0]);
  assert.equal(publishedBuild(doc,{family:'FI'}),null,'a configuration without its sizes is no build');
  assert.equal(publishedFileUrl(doc,'STLs/Short/[a]_rail_x2.stl'),'https://github.com/example/parts/blob/main/STLs/Short/%5Ba%5D_rail_x2.stl');
  assert.equal(publishedFolder('STLs/Short/[a]_rail_x2.stl'),'STLs/Short');
  const small=must(doc.builds[0],'the 300 build');
  const items=publishedBomItems(doc,small);
  assert.deepEqual(items.map(item=>[item.category,item.name,item.quantity,item.unit,item.note]),[
    ['Printed parts','[a]_rail_x2',2,undefined,undefined],['Hardware','M3 nut',4,undefined,undefined],['Supplies','Tape',1.5,'m',undefined],['Notes','Printed volume',undefined,undefined,'12 cm3'],
  ]);
  assert.equal(items[0]?.folder,'STLs/Short');
  assert.deepEqual(publishedPackageFiles(doc,small).map(file=>[file.name,file.folder]),[['small.csv','BOM'],['whole.step','CAD']],'the BOM and the CAD, which no line stands for');
});

test('a released size lists and packages its release, any other size keeps its own BOM and offers no package', ()=>{
  setMatrix('MAT',{...matrix,rows:[{id:'scene',kind:'subassembly',occurrences:['occ_scene'],cells:{}}]});
  setModel('MANIFEST',{assembly:{parts:[{occId:'occ_scene',name:'Scene part',componentId:'cmp_scene',geomId:'geo_scene'}]}});
  setModel('BUILD',null);
  setBuilderDocs('_deliv',{bom:{data:[{name:'Scene part',category:'Parts',quantity:1,componentId:'cmp_scene'}]},published:doc});
  setConfiguration('treeCfg',{family:'FI'});
  setConfiguration('cfgSize',{build_x:300,build_y:300,build_z:250});
  assert.equal(currentPublishedBuild()?.bom,'BOM/small.csv');
  assert.equal(publishedPackageState(),'published');
  assert.deepEqual(downloadBomRows().map(row=>row.name),['[a]_rail_x2','M3 nut','Tape','Printed volume'],'Download lists the published BOM, not the parts the scene shows');
  assert.deepEqual(downloadBom().flatMap(([,items])=>items.map(item=>item.name)).sort(),['M3 nut','Printed volume','Tape','[a]_rail_x2'],'the page\'s list');
  assert.match(bomCsv(),/%5Ba%5D_rail_x2\.stl[\s\S]*Printed volume|Printed volume[\s\S]*%5Ba%5D_rail_x2\.stl/,'the CSV is the page\'s list');
  assert.doesNotMatch(bomCsv(),/Scene part/i);
  assert.deepEqual(currentBomRows().map(row=>[bomIdentity(row),row.quantity]),[['cmp_scene',1]],'the configured rows, not the release\'s names');
  assert.deepEqual(configuredBom().flatMap(([,items])=>items.map(bomIdentity)),['cmp_scene']);
  const files=allFileParts();
  assert.deepEqual(files.map(file=>[packageFolder(file),file.url.split('/').pop()]),[
    ['STLs/Short','%5Ba%5D_rail_x2.stl'],['BOM','small.csv'],['CAD','whole.step'],
  ]);
  assert.equal(files[0]?.quantity,2,'a printed file keeps its BOM line');
  setConfiguration('cfgSize',{build_x:300,build_y:300,build_z:300});
  assert.deepEqual(allFileParts().map(file=>packageFolder(file)),['BOM','CAD'],'the 300x300x300 is its own release');
  setConfiguration('cfgSize',{build_x:300,build_y:400,build_z:350});
  assert.equal(currentPublishedBuild(),null);
  assert.equal(publishedPackageState(),'unpublished');
  assert.ok(allFileParts().every(file=>!file.published),'no released file joins another size');
  assert.deepEqual(downloadBomRows(),currentBomRows(),'another size lists its configured rows on Download too');
  setConfiguration('cfgSize',{build_x:300,build_y:300,build_z:250});
  setBuilderDocs('_deliv',{published:doc});
  assert.deepEqual(currentBomRows(),[]);
  assert.deepEqual(downloadBomRows().map(row=>row.name),['[a]_rail_x2','M3 nut','Tape','Printed volume']);
  assert.equal(downloadBomIssue(),null,'the release is the Download BOM, so a configured BOM issue is not its issue');
  assert.deepEqual(allFileParts().map(file=>packageFolder(file)),['STLs/Short','BOM','CAD']);
  setBuilderDocs('_deliv',{bom:{data:[]},published:null});
  assert.equal(currentPublishedBuild(),null);
  assert.equal(publishedPackageState(),'none');
  assert.equal(packageFolder({category:'Parts',url:'https://github.com/example/parts/blob/main/STLs/Short/a.stl',folder:'STLs/Short'}),'STLs','only a published file keeps its folder');
  setConfiguration('cfgSize',null); setConfiguration('treeCfg',{}); setBuilderDocs('_deliv',null); setMatrix('MAT',null); setModel('MANIFEST',null);
});

test('the pipeline reads each build from the clone at the pinned commit and refuses a printed file it cannot find exactly once', ()=>{
  assert.equal(authoredPath('sample','/tmp'),path.join('/tmp','pipeline','published','sample.json'));
  assert.throws(()=>authoredPath('../bad','/tmp'),/not a project id/);
  assert.deepEqual(parseCsv('Amount,Item,Description\r\n2 pcs,"a, b",x\n\n-,Joint,"Includes ""two"""\n'),[['Amount','Item','Description'],['2 pcs','a, b','x'],['-','Joint','Includes "two"']]);
  const clone=fs.mkdtempSync(path.join(os.tmpdir(),'published-files-'));
  const git=(...args:string[])=>execFileSync('git',['-C',clone,'-c','user.name=t','-c','user.email=t@example.com',...args],{encoding:'utf8'}).trim();
  try{
    const put=(file:string,text:string)=>{ fs.mkdirSync(path.dirname(path.join(clone,file)),{recursive:true}); fs.writeFileSync(path.join(clone,file),text); };
    git('init','-q');
    put('BOM/small.csv','Amount,Item,Description\n4 pcs,M3 nut,Hex nut.\n1.5 m,Tape,Foam.\n2 pcs,[a]_rail_x2.stl,"Rail, short."\n12 cm3,Printed volume,All printed parts.\n-,Joints,Includes two more nuts.\n');
    put('STLs/Short/[a]_rail_x2.stl','solid');
    put('CAD/whole.step','ISO');
    git('add','-A'); git('commit','-qm','release');
    const commit=git('rev-parse','HEAD');
    put('BOM/small.csv','Amount,Item,Description\n9 pcs,M3 nut,Changed.\n');
    const authored:PublishedAuthored={repository:doc.repository,commit,everyBuild:['CAD/whole.step'],builds:[{when:when('FI',300,300,250),bom:'BOM/small.csv'}]};
    const out=publishedDocument(authored,gitRelease(clone,commit));
    assert.deepEqual(validatePublishedFiles(out),[]);
    const build=at(out.builds,0);
    assert.deepEqual(build.files,['BOM/small.csv','STLs/Short/[a]_rail_x2.stl','CAD/whole.step']);
    assert.deepEqual(build.rows.map(row=>[row.category,row.name,row.quantity??null,row.unit??null,row.note??null]),[
      ['Printed parts','[a]_rail_x2',2,null,null],['Hardware','M3 nut',4,null,null],['Supplies','Tape',1.5,'m',null],
      ['Notes','Printed volume',null,null,'12 cm3'],['Notes','Joints',null,null,'Includes two more nuts.'],
    ]);
    assert.equal(out.commit,commit);
    assert.throws(()=>gitRelease(clone,commit.slice(0,7)),/pin the full commit/);
    git('checkout','-q','--','BOM/small.csv');
    put('STLs/Other/[a]_rail_x2.stl','solid');
    git('add','-A'); git('commit','-qm','twice');
    const twice=git('rev-parse','HEAD');
    assert.throws(()=>publishedDocument({...authored,commit:twice},gitRelease(clone,twice)),/holds 2 times/);
  }finally{ fs.rmSync(clone,{recursive:true,force:true}); }
});
