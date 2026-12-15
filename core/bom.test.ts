import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setConfiguration } from './state-configuration.js';
import { setBuilderDocs } from './state-builder-docs.js';
import { setAuthored } from './state-authored.js';
import { MATRIX_STATE, setMatrix } from './state-matrix.js';
import { SEQUENCE_STATE, setSequence } from './state-sequence.js';
import { setModel } from './state-model.js';
import { aggregateBom, allFileParts, bomCategoryFor, bomCategoryOrder, bomCsv, bomDonorId, bomDonorOptions, bomItemForOccurrence, bomItemLinks, bomNativeIssue, bomRowsForOccurrences, bomSections, bomShopGroups, bomUnitCategories, bomWithKits, compositionBomRows, compositionCategoryOrder, configTxt, currentBomRows, generatedPackageFiles, isDownloadableFileUrl, linkedBomIdentities, memberBomRows, packageFolder, prettyBomName, setBomDonor, setExactBeltLength, NO_CUT_SIZE, sizeExpression, sizeLawMm, sizedBomRows, SUPPLY_QUANTITY_UNAVAILABLE, supplyRows, totalBeltLength, validateBomDocument, validateManifestDocument } from './bom.js';
import { reconcileMatrixWithManifest } from './matrix-seed.js';
import { at, must } from './checked.js';
// The loaded sequence, read where the test expects it present (the owner types it nullable).
const loadedSeq=()=>must(SEQUENCE_STATE.SEQ,'the loaded sequence');

// What pipeline/bom_items.ts actually writes: a BomDocument whose rows carry
// `kind` and whose rules block carries the ignore/alias record.
type BomPipelineDocument=Omit<import('./bom.js').BomDocument,'data'|'rules'> & {
  data:Array<import('./bom.js').BomItem & {kind?:string}>;
  rules?:import('./bom.js').BomDocumentRules & {version?:number;ignoreComponents?:string[];aliases?:Record<string,string>};
};
const emptyAuthored=(): import('./state-authored.js').AuthoredDocument=>({v:1,_rev:0,steps:{},groups:{},geometryRoles:{},roleGroup:{},deletedKeys:{},inserts:[],_insSeq:0});

const rows: import('./bom.js').BomItem[]=[
  {name:'Bracket',category:'Parts',quantity:3,componentId:'cmp_a',geomId:'geo_a'},
  {name:'Spacer',category:'Parts',quantity:1,componentId:'cmp_b',geomId:'geo_b'}
];
const manifest: import('./bom.js').ManifestDocument={assembly:{parts:[
  {occId:'occ_a1',name:'Bracket',componentId:'cmp_a',geomId:'geo_a'},
  {occId:'occ_a2',name:'Bracket',componentId:'cmp_a',geomId:'geo_a'},
  {occId:'occ_b1',name:'Spacer',componentId:'cmp_b',geomId:'geo_b'}
]}};
const meta={geo_a:{description:'Printed bracket',links:[
  {label:'STL',url:'https://github.com/example/project/blob/main/bracket.stl'},
  {label:'Source',url:'https://example.com/bracket'}
]}};
// TYPE GAP (not a fixture defect): pipeline/bom_items.ts writes `kind` on every
// row and a rules block carrying `version`/`ignoreComponents`/`aliases`, none of
// which `BomItem` or `BomDocumentRules` declares. The fixture is the pipeline's
// real output, so the type is widened here rather than the evidence deleted.
const doc2: BomPipelineDocument={schemaVersion:2,data:[
  {name:'Bracket',category:'Parts',quantity:3,componentId:'cmp_a',geomId:'geo_a',kind:'part'},
  {name:'NEMA17 S45R',category:'Parts',quantity:2,componentId:'asm:nema17-s45r',geomId:'',kind:'assembly'}
],occurrences:{
  occ_a1:{item:'cmp_a'}, occ_a2:{item:'cmp_a'},
  occ_m1a:{item:'asm:nema17-s45r',unit:'M:1+NEMA17 S45R:1'}, occ_m1b:{item:'asm:nema17-s45r',unit:'M:1+NEMA17 S45R:1'},
  occ_m2a:{item:'asm:nema17-s45r',unit:'M:2+NEMA17 S45R:2'}, occ_m2b:{item:'asm:nema17-s45r',unit:'M:2+NEMA17 S45R:2'}
},rules:{version:1,ignoreComponents:[],aliases:{}}};

test('purchased supplier geometry counts one unit in Builder and validates its rule echo',()=>{
  const doc:BomPipelineDocument={schemaVersion:2,data:[
    {name:'Driver board',kind:'assembly',componentId:'asm:driver-board',geomId:'',quantity:1,category:'Parts'},
    {name:'PCB',kind:'part',componentId:'cmp_pcb',geomId:'geo_pcb',quantity:1,category:'Parts'}
  ],occurrences:{
    pcb:{item:'asm:driver-board',unit:'Electronics:1+Driver board:1'},
    connector:{item:'asm:driver-board',unit:'Electronics:1+Driver board:1'},
    pin:{item:'asm:driver-board',unit:'Electronics:1+Driver board:1'},
    outside:{item:'cmp_pcb'}
  },rules:{version:2,ignoreComponents:[],aliases:{},purchasedComponents:['Driver board']}};
  assert.deepEqual(validateBomDocument(doc),[]);
  const selected=bomRowsForOccurrences(doc,null,new Set(['pcb','connector','pin','outside']),{});
  assert.equal(selected.matchedOccurrences,4);
  assert.deepEqual(selected.rows.map(row=>[row.name,row.quantity]),[['Driver board',1],['PCB',1]]);
  for(const bad of ['Board',[''],[' _Board'],[3]]){
    assert.ok(validateBomDocument({...doc,rules:{...doc.rules,purchasedComponents:bad}}).some(problem=>problem.includes('purchasedComponents')));
  }
});

test('BOM rows for occurrences',()=>{
  const derived=bomRowsForOccurrences(rows,manifest,new Set(['occ_a1','occ_a2']),meta);
  assert.equal(derived.applied,true);
  assert.equal(derived.matchedOccurrences,2);
  assert.deepEqual(derived.rows.map(row=>[row.name,row.quantity]),[['Bracket',2]]);
  assert.equal(at(derived.rows,0).description,'Printed bracket');
  assert.equal(bomItemLinks(at(derived.rows,0)).length,2);
  assert.equal(isDownloadableFileUrl('https://github.com/example/project/blob/main/bracket.stl'),true);
  assert.equal(isDownloadableFileUrl('https://example.com/bracket'),false);

  const duplicatedIdentity=bomRowsForOccurrences([
    at(rows,0),
    {name:'Bracket:1',category:'Parts',quantity:1,componentId:'cmp_a',geomId:'geo_a'},
    {name:'Bracket:2',category:'Parts',quantity:1,componentId:'cmp_a',geomId:'geo_a'}
  ],manifest,new Set(['occ_a1','occ_a2']),meta);
  assert.equal(duplicatedIdentity.applied,true);
  assert.deepEqual(
    duplicatedIdentity.rows.map(row=>[row.name,row.quantity]),
    [['Bracket',2]],
    'repeated source rows for one stable component identity must not multiply selected occurrence quantities'
  );
});

test('configured BOM, bomExclude and assembly files',()=>{
  // The same document the reimport check below hands to matrix-seed, so it is
  // typed as that module declares it.
  const sizeMatrix: import('./matrix-seed.js').SeedMatrixDocument={version:1,sections:[],axes:[{id:'size',values:[{code:'small'},{code:'large'}]}],rows:[
    {id:'small-parts',kind:'subassembly',occurrences:['occ_a1','occ_a2'],cells:{size:{small:'need'}}},
    {id:'large-parts',kind:'subassembly',occurrences:['occ_b1'],cells:{size:{large:'need'}}}
  ]};
  setMatrix('MAT', sizeMatrix);
  setConfiguration('treeCfg', {size:'small'});
  setModel('MANIFEST', manifest);
  setAuthored('AUTHORED', {...emptyAuthored(),geometryMeta:meta});
  setBuilderDocs('_deliv', {bom:{data:rows}});
  setModel('BUILD', null);

  assert.deepEqual(currentBomRows().map(row=>[row.name,row.quantity]),[['Bracket',2]]);

  // bomExclude: a flagged group keeps every member occurrence out of the
  // configured BOM (the Supplementary dialog's BOM checkbox), and clearing
  // the flag restores them - negative control both ways.
  setSequence('SEQ', {steps:[],groups:[{id:'grp_bom_hidden',name:'Hidden from BOM',parent:null,members:['occ|occ_a2'],bomExclude:true}],roleGroup:{}});
  assert.deepEqual(currentBomRows().map(row=>[row.name,row.quantity]),[['Bracket',1]],'a bomExclude group member leaves the configured BOM');
  at(loadedSeq().groups,0).bomExclude=false;
  assert.deepEqual(currentBomRows().map(row=>[row.name,row.quantity]),[['Bracket',2]],'clearing bomExclude restores the member');
  Reflect.deleteProperty(SEQUENCE_STATE,'SEQ');
  assert.equal(bomNativeIssue(),null);
  assert.deepEqual(allFileParts().map(row=>row.url),['https://github.com/example/project/blob/main/bracket.stl']);
  assert.match(bomCsv(),/Printed bracket|bracket\.stl/);

  const beforeAssemblyLinks=currentBomRows();
  const smallStep='https://github.com/example/project/blob/main/small.step';
  const largeStep='https://github.com/example/project/blob/main/large.step';
  const parts=must(must(manifest.assembly,'the manifest assembly').parts,'the manifest parts');
  at(parts,0).rel=['Frame:1','Small:1','Bracket:1'];
  at(parts,1).rel=['Frame:1','Small:1','Bracket:2'];
  at(parts,2).rel=['Frame:1','Large:1','Spacer:1'];
  const loadedMatrix=must(MATRIX_STATE.MAT,'the loaded matrix');
  Object.assign(at(loadedMatrix.rows,0),{name:'Small assembly',sourcePath:'Frame+Small',sourceType:'cad-subassembly',files:[{label:'STEP',url:smallStep}]});
  Object.assign(at(loadedMatrix.rows,1),{name:'Large assembly',sourcePath:'Frame+Large',sourceType:'cad-subassembly',files:[{label:'STEP',url:largeStep}]});
  loadedMatrix.rows.push({...loadedMatrix.rows[0],id:'small-alias'});
  loadedMatrix.rows.push({...loadedMatrix.rows[0],id:'stale-binding',sourcePath:'Frame+Removed',files:[{url:'https://example.com/stale.step'}]});
  loadedMatrix.rows.push({...loadedMatrix.rows[0],id:'unbound',occurrences:[],files:[{url:'https://example.com/unbound.step'}]});
  loadedMatrix.rows.push({...loadedMatrix.rows[0],id:'option',kind:'option',files:[{url:'https://example.com/option.step'}]});
  loadedMatrix.rows.push({...loadedMatrix.rows[0],id:'unsafe-link',files:[{url:'javascript:bad.step'}]});
  assert.deepEqual(allFileParts().map(file=>file.url),['https://github.com/example/project/blob/main/bracket.stl'],'a subassembly STEP stays a link: the package carries the whole build as one STEP instead');
  assert.deepEqual(currentBomRows(),beforeAssemblyLinks,'assembly files must not create purchase rows or change part quantities');
  assert.doesNotMatch(bomCsv(),/small\.step/,'assembly downloads remain outside the purchase BOM CSV');
  setConfiguration('treeCfg', {size:'large'});
  const reimport=reconcileMatrixWithManifest(sizeMatrix,manifest).document;
  assert.deepEqual(must(reimport.rows.find(row=>row.sourcePath==='Frame+Large'),'the Frame+Large row').files,[{label:'STEP',url:largeStep}], 'reimport preserves links for unchanged CAD assembly identities');
});

test('native BOM issues',()=>{
  setMatrix('MAT', null);
  // A whole BuildSpec: `vkeys` is the legacy selector census this case turns on.
  setModel('BUILD', {config:{},variants:new Set<number>(),vars:new Set<number>(),rows:[],vkeys:['legacy-a']});
  // TYPE GAP (not a fixture defect): schema-1 rows carry `selectors`, which
  // `BomItem` does not declare.
  const legacySelectorRows: Array<import('./bom.js').BomItem & { selectors?: string[]; }>=[
    {name:'Legacy A',category:'Parts',quantity:1,selectors:['legacy-a']},
    {name:'Legacy B',category:'Parts',quantity:1,selectors:['legacy-b']}
  ];
  setBuilderDocs('_deliv', {bom:{data:legacySelectorRows}});
  assert.deepEqual(currentBomRows(),[]);
  assert.equal(must(bomNativeIssue(),'the native BOM issue').code,'decision-tree-occurrences-missing');

  setMatrix('MAT', {version:1,sections:[],axes:[{id:'size',values:[{code:'small'}]}],rows:[
    {id:'selected',kind:'subassembly',occurrences:['occ_a1'],cells:{size:{small:'need'}}}
  ]});
  setConfiguration('treeCfg', {size:'small'});
  assert.deepEqual(currentBomRows(),[]);
  assert.equal(must(bomNativeIssue(),'the native BOM issue').code,'bom-native-identity-missing');
});

test('config.txt lists the active choices',()=>{
  // config.txt lists the choices the build label and the configuration strip show: an axis the
  // decision tree makes inactive for the build (every value ruled out by a chosen option) is not
  // written, matching how the live configurator omits its disabled keys.
  setMatrix('MAT', {version:1,sections:[],axes:[
    {id:'size',label:'Size',values:[{code:'small',label:'Small'},{code:'large',label:'Large'}]},
    {id:'trim',label:'Trim',values:[{code:'a',label:'Plain'},{code:'b',label:'Fancy'}]}
  ],rows:[
    {id:'opt_size_small',kind:'option',optAxis:'size',optCode:'small',cells:{trim:{a:'out',b:'out'}}},
    {id:'opt_size_large',kind:'option',optAxis:'size',optCode:'large',cells:{}}
  ]});
  setConfiguration('treeCfg', {size:'small',trim:'b'});
  {
    const text=configTxt();
    assert.match(text,/^BuildThrough build: Small\n\nSize: Small\n$/,'an inactive axis is not written to config.txt');
    assert.doesNotMatch(text,/Trim:/,'the ruled-out Trim axis is not a choice on the small build');
  }
  setConfiguration('treeCfg', {size:'large',trim:'b'});
  assert.equal(configTxt(),'BuildThrough build: Large · Fancy\n\nSize: Large\nTrim: Fancy\n','active axes are written with their labels in axis order');
  setMatrix('MAT', null);
  // Deliberately partial: the flag readers touch only `search` and `pathname`.
  globalThis.location=(({search:'', pathname:'/builder.html'} as unknown) as Location);
  assert.equal(configTxt(),'BuildThrough build: Unconfigured\n\n','no decision tree means no choice lines');
});

test('schema 2 occurrence map',()=>{
  // ── schema 2 (pipeline/bom_items.ts): the document carries the occurrence -> item map. A part is its
  // own unit; the bodies of a bought assembly name the container occurrence they share, so a stepper's
  // motor body and shaft count as ONE stepper; an ignored body (extrusion, rail, belt) has no entry and
  // is simply not counted.
  const two=bomRowsForOccurrences(doc2,null,new Set(['occ_a1','occ_a2','occ_m1a','occ_m1b','occ_rail','occ|occ_m2a']),meta);
  assert.equal(two.applied,true);
  assert.equal(two.matchedOccurrences,5,'the unmapped rail is not counted and does not fail the join; the occ| prefix is stripped');
  assert.deepEqual(two.rows.map(row=>[row.name,row.quantity]).sort(),[['Bracket',2],['NEMA17 S45R',2]],'quantity is the DISTINCT units: two bodies of one motor are one motor');
  assert.equal(must(two.rows.find(row=>row.name==='Bracket'),'the Bracket row').description,'Printed bracket','geometry meta still enriches a schema-2 row');
  const onlyIgnored=bomRowsForOccurrences(doc2,null,new Set(['occ_rail','occ_belt']),meta);
  assert.equal(onlyIgnored.applied,false);
  assert.equal(onlyIgnored.reason,'manifest-occurrence-mismatch','a selection with no item at all is still a mismatch');
  assert.equal(at(bomRowsForOccurrences(rows,manifest,new Set(['occ_a1','occ_a2']),meta).rows,0).quantity,2,'bare rows (schema 1) keep the manifest join');
});

test('packageFolder',()=>{
  // The package page is not composed from the BOM here. It is a clone of the live Download surface plus the real
  // stylesheets, so it can only be built where a DOM is (builder/reader-surfaces.ts packagePageHtml), and its
  // properties (a complete document, no script, nothing external, a part name that cannot inject markup) are
  // pinned there. packageFolder is pinned here: the zip and the page have to agree on where a file lands.

  // packageFolder: the zip and the page that describes it agree on where a file lands.
  assert.equal(packageFolder({category:'Sheet metal part (.DXF)',url:'https://x/y.dxf'}),'DXFs');
  // The zip's folders are the SOURCE REPOS' folders, so a builder who has opened the GitHub repo already
  // knows the layout: CAD, STLs, DXFs, Docs. "Print files" was a name only this zip ever used.
  assert.equal(packageFolder({category:'printed',url:'https://x/y.stl'}),'STLs');
  assert.equal(packageFolder({category:'CAD',url:'https://x/y.step'}),'CAD');
  // The whole build owns the root of CAD: a part's manufacturing STEP sits in a subfolder named for how it is made.
  assert.equal(packageFolder({category:'CNC milled',url:'files/STEP-milled/Bed_plate.step'}),'CAD/CNC milled');
  assert.equal(packageFolder({category:'sheet metal',url:'files/STEP-sheet/Side_panel.step'}),'CAD/Sheet metal');
  assert.equal(packageFolder({category:'CAD assembly (.STEP)',url:'https://x/y.step'}),'CAD','a category naming the file kind keeps CAD itself');
  assert.equal(packageFolder({category:'FDM printed',url:'files/STL/Foot.stl'}),'STLs','printed parts stay in STLs');
  assert.equal(packageFolder({category:'kit',url:'https://x/y.pdf'}),'Docs','anything else is a doc');
  assert.equal(packageFolder(null),'Docs','a missing row still names a folder');
  // A combined build files each part's files under the part's name, the same layout inside.
  assert.equal(packageFolder({category:'printed',url:'files/STL/Foot.stl',section:'Upper Assembly'}),'Upper Assembly/STLs');
  // ...and lists each part on its own: the same line in two parts is two lines, in the build's order.
  const sections=bomSections([{name:'M5x8 BHCS',quantity:2,category:'self-sourced',section:'Motion'},{name:'M5x8 BHCS',quantity:3,category:'self-sourced',section:'Frame'}]);
  assert.deepEqual(sections.map(section=>[section.label,section.categories.flatMap(([,items])=>items.map(item=>item.quantity))]),[['Motion',[2]],['Frame',[3]]]);
});

test('supply categories',()=>{
  // ── supply categories: how a part is supplied depends on the build path it is on. A row's `*` answer
  // applies everywhere a path is not named, so the same fastener reads as kit hardware on a kit build
  // and as salvaged hardware on a printed one.
  const doc2cat: BomPipelineDocument={schemaVersion:2,data:[
    {name:'M5x10 LP SHCS',category:'Parts',quantity:2,componentId:'cmp_s',geomId:'',kind:'part',
     categories:{'*':'reused',M:'kit'}},
    {name:'Printed_spacer',category:'Parts',quantity:1,componentId:'cmp_p',geomId:'',kind:'part',
     categories:{'*':'printed'}},
    {name:'Legacy row',category:'Parts',quantity:1,componentId:'cmp_l',geomId:'',kind:'part'}
  ],occurrences:{occ_s:{item:'cmp_s'},occ_p:{item:'cmp_p'},occ_l:{item:'cmp_l'}},
  rules:{version:2,ignoreComponents:[],aliases:{},
    categories:{default:'self-sourced',order:['kit','printed','reused','self-sourced'],rules:[]}}};
  const catOf=(material:string)=>Object.fromEntries(
    bomRowsForOccurrences(doc2cat,null,new Set(['occ_s','occ_p','occ_l']),{},material)
      .rows.map((row):[string,string|undefined]=>[String(row.name),row.category]));
  assert.deepEqual(catOf('M'),{'M5x10 LP SHCS':'kit','Printed_spacer':'printed','Legacy row':'Parts'},
    'the kit path takes its override; a row with no categories keeps the source category');
  assert.deepEqual(catOf('P'),{'M5x10 LP SHCS':'reused','Printed_spacer':'printed','Legacy row':'Parts'},
    'a path with no entry of its own falls back to *');
  assert.deepEqual(catOf(''),{'M5x10 LP SHCS':'reused','Printed_spacer':'printed','Legacy row':'Parts'},
    'no material named is the * answer, so an unconfigured caller still groups');
  setBuilderDocs('_deliv', {bom:doc2cat}); setConfiguration('treeCfg', {material:'M'});
  assert.deepEqual(bomCategoryOrder(),['kit','printed','reused','self-sourced'],'the dataset declares its own order');
  assert.equal(bomCategoryFor(at(doc2cat.data,0),'M'),'kit');
  assert.equal(bomCategoryFor(at(doc2cat.data,0),'S'),'reused','an unnamed path reads the fallback');
  assert.equal(bomCategoryFor(at(doc2cat.data,2),'M'),
'Parts','a row without categories is untouched');
  assert.deepEqual(bomCategoryOrder(doc2),['Parts','Hardware','Motion','Files'],'a source with no categories block keeps the historical order');
});

test('bomItemForOccurrence',()=>{
  // bomItemForOccurrence: what the stage tracker follows
  setBuilderDocs('_deliv', {bom:doc2});
  assert.deepEqual(bomItemForOccurrence('occ_m1b'),{item:'asm:nema17-s45r',unit:'M:1+NEMA17 S45R:1',row:doc2.data[1]},'a body answers with its assembly and the unit it shares');
  assert.deepEqual(bomItemForOccurrence('occ|occ_a1'),{item:'cmp_a',unit:'occ_a1',row:doc2.data[0]},'a part is its own unit');
  assert.equal(bomItemForOccurrence('occ_rail'),null,'an ignored body has no item');
  assert.equal(bomItemForOccurrence('nope'),null);
  setBuilderDocs('_deliv', {bom:{data:rows}});
  assert.equal(bomItemForOccurrence('occ_a1'),null,'a schema-1 document has no occurrence map');
  setBuilderDocs('_deliv', {bom:rows});
  assert.equal(bomItemForOccurrence('occ_a1'),null,'bare rows have none either');
});

test('configured BOM through a schema-2 document',()=>{
  // the configured BOM through a schema-2 document and the decision tree
  setMatrix('MAT', {version:1,sections:[],axes:[{id:'size',values:[{code:'small'},{code:'large'}]}],rows:[
    {id:'small-parts',kind:'subassembly',occurrences:['occ_a1','occ_a2','occ_m1a','occ_m1b','occ_rail'],cells:{size:{small:'need'}}},
    {id:'large-parts',kind:'subassembly',occurrences:['occ_m2a','occ_m2b'],cells:{size:{large:'need'}}}
  ]});
  setConfiguration('treeCfg', {size:'small'}); setModel('MANIFEST', null); setAuthored('AUTHORED', emptyAuthored()); setBuilderDocs('_deliv', {bom:doc2}); setModel('BUILD', null);
  assert.deepEqual(currentBomRows().map(row=>[row.name,row.quantity]).sort(),[['Bracket',2],['NEMA17 S45R',1]],'the small build lists two brackets and one stepper; the rail is nobody\'s row');
  assert.equal(bomNativeIssue(),null);
  setConfiguration('treeCfg', {size:'large'});
  assert.deepEqual(currentBomRows().map(row=>[row.name,row.quantity]),[['NEMA17 S45R',1]]);
  assert.match(bomCsv(),/^Part Name,Quantity,Category,Kit,Per Kit,Source\r\nNEMA17 S45R,1,Parts,,,$/,'the csv prints the stepper as one line');
  // A LINE WITH NO QUANTITY CARRIES THE PAGE'S NOTE. The sheet has no notes column, so one is added,
  // last, only while such a line exists. A resolved belt keeps its numeric quantity and names its unit.
  const reason='Belt length unavailable: the sizing data for this build did not load.';
  setBuilderDocs('_deliv', {bom:{...doc2, rules:{...must(doc2.rules,'the doc2 rules'), supplies:[
    {name:'GT2 belt, 9/10 mm',category:'self-sourced',unit:'m',quantityFrom:'beltLength',note:'3 m for a 250 mm bed.',when:{size:['large']}}
  ]}}});
  try{
  setExactBeltLength(()=>({unavailable:reason}));
  assert.equal(bomCsv(),'Part Name,Quantity,Category,Kit,Per Kit,Source,Note\r\n'
    +'NEMA17 S45R,1,Parts,,,,\r\n'
    +'"GT2 belt, 9/10 mm",,self-sourced,,,,'+reason+' 3 m for a 250 mm bed.',
    'the belt line says why its length is blank, in the same words as the page');
  setExactBeltLength(()=>4);
  assert.equal(bomCsv(),'Part Name,Quantity,Category,Kit,Per Kit,Source,Unit\r\n'
    +'NEMA17 S45R,1,Parts,,,,\r\n'
    +'"GT2 belt, 9/10 mm",4,self-sourced,,,,m',
    'a resolved length has its unit, and the piece row has no amount unit');
  setExactBeltLength(()=>3.5);
  assert.match(bomCsv(),/"GT2 belt, 9\/10 mm",3\.5,self-sourced,,,,m$/,'fractional lengths stay numeric');
  setBuilderDocs('_deliv', {bom:{...doc2, rules:{...must(doc2.rules,'the doc2 rules'), supplies:[
    {name:'GT2 belt, 9/10 mm',category:'self-sourced',unit:'m',quantityFrom:'beltLength'},
    {name:'Spare adhesive',category:'self-sourced',note:'Buy a roll, labelled "spare".'}
  ]}}});
  assert.equal(bomCsv(),'Part Name,Quantity,Category,Kit,Per Kit,Source,Unit,Note\r\n'
    +'NEMA17 S45R,1,Parts,,,,,\r\n'
    +'"GT2 belt, 9/10 mm",3.5,self-sourced,,,,m,\r\n'
    +'Spare adhesive,,self-sourced,,,,,"Buy a roll, labelled ""spare""."',
    'Unit and Note can coexist, with blank cells aligned and quoted text preserved');
  }finally{
    setExactBeltLength(null);
    setBuilderDocs('_deliv', {bom:doc2});
    setMatrix('MAT', null);
  }
});

test('the CSV carries how each line is ordered, grouped by shop',async ()=>{
  const {setPartNames}=await import('./part-names.js');
  setMatrix('MAT', {version:1,sections:[],axes:[{id:'size',values:[{code:'small'},{code:'large'}]}],rows:[
    {id:'small-parts',kind:'subassembly',occurrences:['occ_a1','occ_a2','occ_m1a','occ_m1b','occ_rail'],cells:{size:{small:'need'}}}
  ]});
  setConfiguration('treeCfg', {size:'small'}); setModel('MANIFEST', null); setAuthored('AUTHORED', emptyAuthored()); setBuilderDocs('_deliv', {bom:doc2}); setModel('BUILD', null);
  try{
    setPartNames({version:1,names:{Bracket:'Bracket, black'},shops:[{id:'printer',name:'Printer parts shop'},{id:'fasteners',name:'Fastener shop'}],ordering:{
      Bracket:{spec:'Angle bracket, 3 mm, "black"',shop:'fasteners',pack:10},
      'NEMA17 S45R':{spec:'NEMA17, 45 mm shaft',shop:'printer'}
    }});
    assert.equal(bomCsv(),'Part Name,Quantity,Category,Kit,Per Kit,Source,Where to buy,Order,Specification\r\n'
      +'NEMA17 S45R,1,Parts,,,,Printer parts shop,,"NEMA17, 45 mm shaft"\r\n'
      +'"Bracket, black",2,Parts,,,,Fastener shop,Order 1 pack of 10,"Angle bracket, 3 mm, ""black"""',
      'three columns follow the six, and the lines come in the shop order the page shows');
    setPartNames({version:1,names:{Bracket:'Bracket, black'},shops:[{id:'printer',name:'Printer parts shop'},{id:'fasteners',name:'Fastener shop'}],ordering:{
      Bracket:{spec:'Angle bracket, 3 mm',shop:'fasteners',pack:10,seller:'Bracket Store',url:'https://shop.example/item/42',option:'Black, 10 pieces'},
      'NEMA17 S45R':{spec:'NEMA17, 45 mm shaft',shop:'printer'}
    }});
    assert.equal(bomCsv(),'Part Name,Quantity,Category,Kit,Per Kit,Source,Where to buy,Seller,Offer link,Option,Order,Specification\r\n'
      +'NEMA17 S45R,1,Parts,,,,Printer parts shop,,,,,"NEMA17, 45 mm shaft"\r\n'
      +'"Bracket, black",2,Parts,,,,Fastener shop,Bracket Store,https://shop.example/item/42,"Black, 10 pieces",Order 1 pack of 10,"Angle bracket, 3 mm"',
      'a line with a recorded offer names its seller, its page and the option to select there');
    setPartNames({version:1,names:{Bracket:'Bracket, black'},shops:[{id:'fasteners',name:'Fastener shop'}],ordering:{
      Bracket:{spec:'+3 mm',shop:'fasteners',seller:'=1+1',url:'https://shop.example/item/42',option:'=HYPERLINK("https://attacker.example","Choose black")'}
    }});
    assert.equal(bomCsv(),'Part Name,Quantity,Category,Kit,Per Kit,Source,Where to buy,Seller,Offer link,Option,Order,Specification\r\n'
      +'NEMA17 S45R,1,Parts,,,,,,,,,\r\n'
      +'"Bracket, black",2,Parts,,,,Fastener shop,\'=1+1,https://shop.example/item/42,"\'=HYPERLINK(""https://attacker.example"",""Choose black"")",,\'+3 mm',
      'formula-leading CSV strings are escaped with a leading apostrophe');
    setPartNames({version:1,names:{Bracket:'Bracket, black'}});
    assert.match(bomCsv(),/^Part Name,Quantity,Category,Kit,Per Kit,Source\r\n/,'a table without ordering adds no columns');
  }finally{
    setPartNames(null);
    setMatrix('MAT', null);
  }
});

test('donor stock covers only what the kit leaves and the selected build needs',async()=>{
  const {setPartNames}=await import('./part-names.js');
  const cfg={material:'kit-build',rail:'small'};
  setConfiguration('treeCfg',cfg);
  setPartNames({
    version:1,names:{},supplyAxis:'material',categories:{reused:'Reused'},
    kits:[{id:'kit-a',name:{'*':'Kit A'},material:'kit-build',contents:{'*':{Bearing:3}}}],
    donors:[{id:'stock-a',label:'Stock A',parts:[
      {name:'Bearing',quantity:2},{name:'Rail',quantity:5,when:{rail:['small']}}
    ]}]
  });
  const plain=aggregateBom([
    {name:'Bearing',category:'self-sourced',quantity:6},
    {name:'Rail',category:'self-sourced',quantity:2},
    {name:'Belt',category:'self-sourced',quantity:4,unit:'m'}
  ]);
  const counts=(config=cfg)=>bomWithKits(plain,config).flatMap(([category,items])=>items.flatMap(item=>
    (item.kit?.items||[item]).map(row=>[category,row.name,row.quantity]))).sort();
  try{
    assert.deepEqual(counts().filter(([,name])=>name==='Bearing'),[['kit','Bearing',3],['self-sourced','Bearing',3]]);
    setBomDonor('stock-a');
    assert.deepEqual(counts().filter(([,name])=>name==='Bearing'),[
      ['kit','Bearing',3],['reused','Bearing',2],['self-sourced','Bearing',1]
    ]);
    assert.ok(counts().some(([category,name,quantity])=>category==='reused'&&name==='Rail'&&quantity===2));
    assert.ok(counts({...cfg,rail:'large'}).some(([category,name])=>category==='self-sourced'&&name==='Rail'));
  }finally{
    setBomDonor('');
    setPartNames(null);
  }
});

test('belt supply',()=>{
  // ── BELT: THE ONE PART THE CAD CANNOT CARRY ────────────────────────────────────────────────────────
  // Every other row here is an occurrence - the model has it, so the BOM has it. Belt is bought by the
  // metre off a reel and is never modelled, so it was the one thing a builder needs that the list never
  // mentioned. A supply is a row the CONFIGURATION calls for, not the geometry.
  setBuilderDocs('_deliv', {bom:{data:rows,rules:{supplies:[
    {name:'GT2 belt, 6 mm',category:'self-sourced',unit:'m',quantityFrom:'beltLength',note:'3 m for a 250 mm bed.',when:{belt:['6']}},
    {name:'GT2 belt, 9/10 mm',category:'self-sourced',unit:'m',quantityFrom:'beltLength',note:'3 m for a 250 mm bed.',when:{belt:['9']}}
  ]}}});
  assert.deepEqual(supplyRows(undefined,{belt:'9'}).map(row=>row.name),['GT2 belt, 9/10 mm'],'one width, one row - the other belt is a different build');
  assert.deepEqual(supplyRows(undefined,{belt:'x'}).map(row=>row.name),[],'a code no supply names brings no row at all');
  // WITHOUT A SIZE THERE IS NO NUMBER. Bed size is not part of a Builder configuration yet, so the row
  // carries the rule in words rather than a length nobody can stand behind.
  setConfiguration('cfgSize', null);
  assert.deepEqual(supplyRows(undefined,{belt:'9'}),[{category:'self-sourced',name:'GT2 belt, 9/10 mm',note:'3 m for a 250 mm bed.'}]);
  // And it becomes metres by itself the moment one resolves. The formula is the one the old configurator
  // used, and it lands on the reference numbers:
  // a 250 mm bed is a 300 mm rail is 3 m; a 300 mm bed is a 350 mm rail is 4 m.
  assert.equal(totalBeltLength(300,300),3);
  assert.equal(totalBeltLength(350,350),4);
  assert.equal(totalBeltLength(400,400),4);
  assert.equal(totalBeltLength(0,350),0,'half a size is no size: no number is better than a wrong one');
  setConfiguration('cfgSize', {xRail:350,yRail:350});
  assert.deepEqual(supplyRows(undefined,{belt:'9'}),[{category:'self-sourced',name:'GT2 belt, 9/10 mm',quantity:4,unit:'m'}],'the number IS the answer, so the rule in words is dropped with it');
  setConfiguration('cfgSize', null);
  // A BUILD WITH A SIZE WHOSE BELT CANNOT BE COMPUTED SAYS SO. The sizing data did not load, or the
  // path did not solve: the row leads with why the length is unavailable, keeps the rule in words
  // after it, and never carries a quantity of 0.
  const reason='Belt length unavailable: the sizing data for this build did not load.';
  setExactBeltLength(()=>({unavailable:reason}));
  setConfiguration('cfgSize', {xRail:350,yRail:350});
  assert.deepEqual(supplyRows(undefined,{belt:'9'}),[{category:'self-sourced',name:'GT2 belt, 9/10 mm',note:reason+' 3 m for a 250 mm bed.'}],
    'an unsolved sized build is not quietly given the rule of thumb for another bed');
  setExactBeltLength(()=>({unavailable:''}));
  assert.equal(must(supplyRows(undefined,{belt:'9'})[0],'the belt row').note,SUPPLY_QUANTITY_UNAVAILABLE+' 3 m for a 250 mm bed.','a reasonless failure still says unavailable');
  setExactBeltLength(()=>0);
  setConfiguration('cfgSize', null);
  setBuilderDocs('_deliv', {bom:{data:rows,rules:{supplies:[
    {name:'GT2 belt, 9/10 mm',category:'self-sourced',unit:'m',quantityFrom:'beltLength',when:{belt:['9']}}
  ]}}});
  const bare=supplyRows(undefined,{belt:'9'});
  assert.deepEqual(bare,[{category:'self-sourced',name:'GT2 belt, 9/10 mm',note:SUPPLY_QUANTITY_UNAVAILABLE}],'a supply with no rule of its own and no length says the quantity is unavailable');
  assert.ok(supplyRows(undefined,{belt:'9'}).every(row=>row.quantity===undefined),'and carries no quantity, never 0');
  setExactBeltLength(null);
  setBuilderDocs('_deliv', {bom:{data:rows}});
});

test('failed BOM omits supplies and composed members keep owner issue intact',()=>{
  const withSupply: BomPipelineDocument={...doc2, rules:{...must(doc2.rules,'doc2 rules'), supplies:[
    {name:'GT2 belt, 9/10 mm',category:'self-sourced',unit:'m',quantity:4,when:{size:['large']}}
  ]}};
  setBuilderDocs('_deliv', {bom:withSupply});
  setMatrix('MAT', null);
  setConfiguration('treeCfg', {size:'large'});
  assert.deepEqual(currentBomRows(),[],'a BOM that failed to resolve never comes back holding supply rows');
  const issue=must(bomNativeIssue(),'the native BOM issue');
  assert.equal(issue.code,'decision-tree-occurrences-missing');
  assert.match(issue.message,/imported part occurrences/);

  assert.equal(bomRowsForOccurrences([],manifest,new Set(['occ_a1'])).reason,'bom-source-empty');
  assert.equal(bomRowsForOccurrences(rows,{assembly:{parts:[{occId:'occ_x',componentId:'cmp_unknown'}]}},new Set(['occ_x'])).reason,'bom-identity-mismatch');

  const memberRows=memberBomRows({project:'sub',source:withSupply,manifest:null,occurrences:['occ_a1'],geometryMeta:{},material:'',cfg:{size:'large'}});
  assert.deepEqual(memberRows.map(row=>[row.project,row.name,row.quantity]),[['sub','Bracket',1],['sub','GT2 belt, 9/10 mm',4]]);
  assert.equal(bomNativeIssue()?.code,'decision-tree-occurrences-missing','a composed member never clears the owner issue');
  assert.deepEqual(compositionBomRows([
    {project:'p1',source:doc2,manifest:null,occurrences:['occ_a1'],geometryMeta:{},material:'',cfg:{}},
    {project:'p2',source:doc2,manifest:null,occurrences:['occ_a2'],geometryMeta:{},material:'',cfg:{}}
  ]).map(row=>[row.project,row.name]),[['p1','Bracket'],['p2','Bracket']]);
  assert.deepEqual(compositionCategoryOrder([
    {project:'p1',source:{data:[],rules:{categories:{order:['kit','printed']}}},manifest:null,occurrences:[],geometryMeta:{},material:'',cfg:{}},
    {project:'p2',source:{data:[],rules:{categories:{order:['printed','self-sourced']}}},manifest:null,occurrences:[],geometryMeta:{},material:'',cfg:{}}
  ]),['kit','printed','self-sourced']);
  assert.deepEqual(compositionCategoryOrder([]),['Parts','Hardware','Motion','Files']);

  assert.equal(totalBeltLength(350,0),0,'zero Y rail gives no belt length');
  assert.equal(totalBeltLength(-10,350),0);
  const zeroSupply=supplyRows({data:[],rules:{supplies:[{name:'Tape',category:'self-sourced',quantity:0}]}},{});
  assert.equal(zeroSupply[0]?.quantity,undefined);
  assert.equal(zeroSupply[0]?.note,SUPPLY_QUANTITY_UNAVAILABLE);
});

test('aggregateBom, links, downloads and prettyBomName cover merging, ordering and edge inputs',()=>{
  assert.equal(prettyBomName('__my_part_name'), 'My part name');
  assert.equal(prettyBomName('   '), '');

  const grouped=aggregateBom([
    {name:'Zeta',category:'Hardware',quantity:2,componentId:'cmp_z'},
    {name:'Alpha',category:'Hardware',quantity:1,componentId:'cmp_a',items:[{name:'Alpha',category:'Hardware',quantity:3,componentId:'cmp_a'}]},
    {name:'Body',category:'Parts',quantity:1,componentId:'cmp_p',section:'Motion'},
    {name:'Body',category:'Parts',quantity:2,componentId:'cmp_p',section:'Frame'},
    {name:'Body',category:'Parts',quantity:4,componentId:'cmp_p',project:'sub'},
    {name:'',category:'Parts',quantity:1},
    {name:'NoCat',category:'',quantity:1},
  ], ['Hardware','Parts']);
  assert.deepEqual(grouped.map(([cat])=>cat), ['Hardware','Parts'], 'explicit category order is preserved');
  assert.deepEqual(grouped[0]?.[1].map(item=>[item.name,item.quantity]), [['Alpha',4],['Zeta',2]], 'duplicate identities sum quantities and sort alphabetically');
  assert.equal(grouped[1]?.[1].length, 3, 'different sections and projects keep separate BOM lines');

  assert.equal(isDownloadableFileUrl(''), false);
  assert.equal(isDownloadableFileUrl('https://raw.githubusercontent.com/org/repo/main/part'), true);
  assert.equal(isDownloadableFileUrl('https://github.com/org/repo/raw/main/part'), true);
  assert.equal(isDownloadableFileUrl('https://github.com/org/repo/releases/download/v1/pack'), true);
  assert.equal(isDownloadableFileUrl('https://github.com/org/repo/issues/1'), false);
  assert.equal(isDownloadableFileUrl('https://example.com/model.step'), true);
  assert.equal(isDownloadableFileUrl('https://example.com/model.iges'), true);
  assert.equal(isDownloadableFileUrl('https://example.com/model.igs'), true);
  assert.equal(isDownloadableFileUrl('https://example.com/model.stl.html'), false);

  const enriched=bomRowsForOccurrences(
    [{name:'Bracket',category:'Parts',quantity:1,componentId:'cmp_a',geomId:'geo_a',description:'Keep own',external_links:[{url:'https://example.com/dup.stl',title:'First'},{url:'https://example.com/dup.stl',title:'Duplicate'}]}],
    manifest,
    new Set(['occ_a1']),
    {geo_a:{description:'Meta desc',note:'Meta note',links:[{url:'https://example.com/dup.stl',label:'Ignored dup'},{url:'https://example.com/extra.step'}]}}
  );
  const row=at(enriched.rows,0);
  assert.equal(row.description,'Keep own','existing description is not overwritten by geometry meta');
  assert.equal(row.note,'Meta note','missing note is filled from geometry meta');
  assert.deepEqual(bomItemLinks(row),[{title:'First',url:'https://example.com/dup.stl'},{title:'Source',url:'https://example.com/extra.step'}]);

  setBuilderDocs('_deliv', {bom:{data:[{name:'Bracket',category:'Parts',quantity:1,componentId:'cmp_a',url:'https://example.com/page',external_links:[{url:'https://example.com/page'},{url:'https://example.com/part.dxf',title:'DXF'}]}]}});
  setMatrix('MAT', {version:1,sections:[],axes:[{id:'size',values:[{code:'s'}]}],rows:[{id:'r',kind:'subassembly',occurrences:['occ_a1'],cells:{size:{s:'need'}}}]});
  setConfiguration('treeCfg', {size:'s'});
  setModel('MANIFEST', manifest);
  setAuthored('AUTHORED', emptyAuthored());
  assert.deepEqual([...linkedBomIdentities()], ['cmp_a']);
  assert.deepEqual(allFileParts().map(file=>file.url), ['https://example.com/page','https://example.com/part.dxf']);
  setMatrix('MAT', null);
});

test('bomWithKits scales multi-kit counts, preserves draw order, decrements donor stock, and moves kit overflow',async()=>{
  const {setPartNames}=await import('./part-names.js');
  const cfg={material:'M',type:'FL',zmat:'M'};
  setConfiguration('treeCfg',cfg);
  setBuilderDocs('_deliv', {bom:{schemaVersion:2,data:[],rules:{categories:{default:'custom-default',order:['kit','self-sourced','custom-default','reused']}}}});
  setPartNames({
    version:1,names:{},supplyAxis:'material',platformAxis:'type',
    kits:[
      {id:'general-kit',name:{FL:'General FL Kit','*':'General Kit'},material:'M',countBy:'^FramePlate$',contents:{FL:{FramePlate:2,Screw:5,Insert:4}}},
      {id:'z-kit',name:{'*':'Z Kit'},material:'M',when:{zmat:['M']},countBy:'^ZBlock$',contents:{'*':{ZBlock:4,Screw:10}}},
      {id:'other-mat',name:{'*':'Printed Kit'},material:'P',contents:{'*':{Screw:99}}}
    ],
    donors:[
      {id:'donor-fl',label:'Donor A',when:{type:['FL']},parts:[{name:'Screw',quantity:4},{name:'Washer',quantity:10}]},
      {id:'donor-fi',label:'Donor B',when:{type:['FI']},parts:[{name:'Screw',quantity:10}]}
    ]
  });
  try{
    assert.deepEqual(bomDonorOptions(cfg).map(d=>d.id), ['donor-fl']);
    assert.equal(bomDonorId(), '');
    setBomDonor('donor-fl');
    assert.equal(bomDonorId(), 'donor-fl');
    const input: Array<[string,import('./bom.js').BomItem[]]>=[
      ['kit',[
        {name:'ZBlock',category:'kit',quantity:8,categories:{'*':'kit'}},
        {name:'FramePlate',category:'kit',quantity:3,categories:{'*':'kit'}},
        {name:'Screw',category:'kit',quantity:33,categories:{'*':'self-sourced',M:'kit'}},
        {name:'Insert',category:'kit',quantity:10,categories:{'*':'kit'}},
        {name:'SubScrew',category:'self-sourced',quantity:2,project:'member'}
      ]],
      ['self-sourced',[
        {name:'Screw',category:'self-sourced',quantity:5},
        {name:'Belt',category:'self-sourced',quantity:4,unit:'m'},
        {name:'Grease',category:'self-sourced',note:'Buy tube'}
      ]]
    ];
    const out=bomWithKits(input,cfg);
    assert.deepEqual(out.map(([c])=>c), ['kit','self-sourced','custom-default','reused']);
    const kitLines=must(out.find(([c])=>c==='kit'),'kit category')[1];
    assert.deepEqual(kitLines.map(line=>[line.name,line.quantity]), [['General FL Kit',2],['Z Kit',2]],'both kits scale by their countBy drivers');
    const zMembers=must(kitLines.find(line=>line.kit?.id==='z-kit')?.kit,'z-kit').items;
    const gMembers=must(kitLines.find(line=>line.kit?.id==='general-kit')?.kit,'general-kit').items;
    assert.equal(zMembers.find(i=>i.name==='Screw')?.quantity, 20, 'specific when-kit draws first across 2 kits');
    assert.equal(gMembers.find(i=>i.name==='Screw')?.quantity, 10, 'general kit covers the next 10 across 2 kits');
    const reusedItems=must(out.find(([c])=>c==='reused'),'reused category')[1];
    assert.deepEqual(reusedItems.map(i=>[i.name,i.quantity,i.donor]), [['Screw',4,'Donor A']], 'donor stock draws only once across split rows and never emits zero-qty rows');
    const selfItems=must(out.find(([c])=>c==='self-sourced'),'self-sourced category')[1];
    assert.equal(selfItems.find(i=>i.name==='Screw')?.quantity, 4, '38 total screws minus 30 kit minus 4 donor leaves 4 self-sourced');
    assert.equal(selfItems.find(i=>i.name==='Belt')?.quantity, 4, 'unit items pass through bomWithKits unchanged');
    assert.equal(selfItems.find(i=>i.name==='Grease')?.note, 'Buy tube', 'unquantified items pass through bomWithKits unchanged');
    assert.equal(selfItems.find(i=>i.name==='SubScrew')?.quantity, 2, 'composed member rows are not claimed by donor stock');
    const fallbackItems=must(out.find(([c])=>c==='custom-default'),'custom-default category')[1];
    assert.deepEqual(fallbackItems.map(i=>[i.name,i.quantity]), [['Insert',2]], 'kit-only part overflow falls back to rules.categories.default');

    setPartNames({version:1,names:{},supplyAxis:'material',shops:[{id:'fasteners',name:'Fasteners'}],ordering:{Screw:{shop:'fasteners',pack:10}},kits:[
      {id:'only-kit',name:{'*':'Kit'},material:'M',contents:{'*':{Screw:1}}}
    ],donors:[{id:'donor-fl',label:'Donor A',parts:[{name:'Screw',quantity:1}]}]});
    setBomDonor('donor-fl');
    const withProjectCsv=bomSections([
      {name:'Screw',category:'self-sourced',quantity:3,section:'Assembly'},
      {name:'Spacer',category:'self-sourced',quantity:2,note:'Optional note on quantified row',section:'Assembly'}
    ]);
    assert.equal(withProjectCsv[0]?.label, 'Assembly');
    setMatrix('MAT', {version:1,sections:[],axes:[{id:'material',values:[{code:'M'}]}],rows:[{id:'r',kind:'subassembly',occurrences:['occ_s1','occ_s2','occ_s3'],cells:{material:{M:'need'}}}]});
    setBuilderDocs('_deliv', {bom:{schemaVersion:2,data:[
      {name:'Screw',category:'self-sourced',quantity:3,componentId:'cmp_s',note:'Quantified note does not open Note col'}
    ],occurrences:{occ_s1:{item:'cmp_s'},occ_s2:{item:'cmp_s'},occ_s3:{item:'cmp_s'}}}});
    const csv=bomCsv();
    assert.match(csv,/^Part Name,Quantity,Category,Kit,Per Kit,Source,Where to buy,Order,Specification,Donor\r\n/);
    assert.doesNotMatch(csv,/,Note\r\n/,'a quantified row with a note does not add the unquantified Note column');
    assert.match(csv,/Kit,1,kit,,,,,,,\r\nScrew,1,kit,Kit,1,,Fasteners,Order 1 pack of 10,,/);
    assert.match(csv,/Screw,1,reused,,,,,,,Donor A/,'donor lines name the donor and omit shop ordering');
    assert.match(csv,/Screw,1,self-sourced,,,,Fasteners,Order 1 pack of 10,,/);
  }finally{
    setBomDonor('');
    setPartNames(null);
    setMatrix('MAT', null);
    setBuilderDocs('_deliv', {bom:{data:rows}});
  }
});

test('bomShopGroups keeps donor rows ungrouped beside shop-ordered rows',async()=>{
  const {setPartNames}=await import('./part-names.js');
  setPartNames({version:1,names:{},shops:[{id:'fasteners',name:'Fasteners'}],ordering:{
    Known:{shop:'fasteners'}
  }});
  try{
    const grouped=bomShopGroups([
      {name:'Known',quantity:1},
      {name:'Known',quantity:1,donor:'Donor A'}
    ]);
    assert.deepEqual(grouped.map(([shop,list])=>[shop,list.map(item=>[item.name,item.quantity])]), [
      ['',[['Known',1]]],
      ['fasteners',[['Known',1]]]
    ],'donor rows stay ungrouped even when the part has a shop ordering entry');
  }finally{
    setPartNames(null);
  }
});

test('bomUnitCategories assigns kit, donor and remainder by kitSubassembly priority and full installOrder',async()=>{
  const {setPartNames}=await import('./part-names.js');
  const bomDoc: BomPipelineDocument={schemaVersion:2,data:[
    {name:'Screw',category:'self-sourced',quantity:6,componentId:'cmp_s',kind:'part'}
  ],occurrences:{
    u1:{item:'cmp_s'},u2:{item:'cmp_s'},u3:{item:'cmp_s'},u4:{item:'cmp_s'},u5:{item:'cmp_s'},u6:{item:'cmp_s'}
  }};
  const unitManifest: import('./bom.js').ManifestDocument={m:{parts:[
    {occId:'u1',rel:['Mount:1','Generic:1','Screw:1']},
    {occId:'u2',rel:['Mount:1','Generic:1','Screw:2']},
    {occId:'u3',rel:['Mount:1','KitSub 9mm:1','Screw:3']},
    {occId:'u4',rel:['Mount:1','Generic:1','Screw:4']},
    {occId:'u5',rel:['Mount:1','Generic:1','Screw:5']},
    {occId:'u6',rel:['Mount:1','Generic:1','Screw:6']}
  ]}};
  setBuilderDocs('_deliv', {bom:bomDoc});
  setModel('MANIFEST', unitManifest);
  setMatrix('MAT', {version:1,sections:[],axes:[{id:'material',values:[{code:'M'}]}],rows:[{id:'r',kind:'subassembly',occurrences:['u1','u2','u3','u4','u5','u6'],cells:{material:{M:'need'}}}]});
  setConfiguration('treeCfg', {material:'M'});
  setPartNames({
    version:1,names:{},supplyAxis:'material',kitSubassembly:'KitSub',
    kits:[{id:'k',name:{'*':'K'},material:'M',contents:{'*':{Screw:4}}}],
    donors:[{id:'d',label:'Donor',parts:[{name:'Screw',quantity:1}]}]
  });
  setBomDonor('d');
  try{
    const orderA=['occ|u1','occ|u2','occ|u3','occ|u4','occ|u5','occ|u6'];
    const mapA=bomUnitCategories({material:'M'}, orderA);
    assert.equal(mapA.get('u3'),'kit','kit subassembly unit takes kit priority');
    assert.equal(mapA.get('u1'),'kit');
    assert.equal(mapA.get('u2'),'kit');
    assert.equal(mapA.get('u4'),'kit');
    assert.equal(mapA.get('u5'),'reused','fifth unit takes donor stock');
    assert.equal(mapA.get('u6'),'self-sourced','sixth unit is remainder');

    const orderB=['occ|u1','occ|u2','occ|u3','occ|u4','occ|u6','occ|u5'];
    const mapB=bomUnitCategories({material:'M'}, orderB);
    assert.equal(mapB.get('u6'),'reused','changing installOrder past index 4 invalidates the memo key');
    assert.equal(mapB.get('u5'),'self-sourced');
  }finally{
    setBomDonor('');
    setPartNames(null);
    setMatrix('MAT', null);
    setModel('MANIFEST', null);
    setBuilderDocs('_deliv', {bom:{data:rows}});
  }
});

test('validateBomDocument and validateManifestDocument refuse malformed shapes without released data',()=>{
  assert.deepEqual(validateBomDocument([{name:'Part',quantity:1,items:[{name:'Sub',quantity:2}]}]), []);
  assert.ok(validateBomDocument('bad').some(p=>p.includes('object or an array')));
  assert.ok(validateBomDocument({schemaVersion:'2',data:[]}).some(p=>p.includes('schemaVersion')));
  assert.ok(validateBomDocument({data:[{quantity:1}]}).some(p=>p.includes('componentId')));
  assert.ok(validateBomDocument({data:[{name:'A',kind:'invalid',quantity:Infinity,categories:{a:1},mergedFrom:[''],selectors:[1],external_links:[{url:''}],items:'bad'}]}).length>=6);
  const danglingOccs=Object.fromEntries(Array.from({length:7},(_,i)=>['o'+i,{item:'missing_'+i}]));
  const danglingProblems=validateBomDocument({data:[{name:'A',componentId:'cmp_a'}],occurrences:danglingOccs});
  assert.ok(danglingProblems.some(p=>p.includes('2 further occurrences')),'dangling occurrences cap individual lines at 5 and summarize the rest');
  assert.ok(validateBomDocument({data:[],occurrences:{o1:{item:'',unit:''}}}).length>=2);
  const badRules=validateBomDocument({data:[],rules:{
    version:'1',ignoreComponents:[''],ignoreContainers:[''],aliases:{a:''},
    separateParts:[{container:'c',component:'',name:'n'}],
    categories:{default:'',order:[''],rules:'bad'},
    supplies:[{name:'Belt',quantity:1.5,quantityFrom:'beltLength',when:{belt:['']}},{name:'',quantity:0}]
  }});
  assert.ok(badRules.some(p=>p.includes('positive integer without quantityFrom')));
  assert.ok(badRules.some(p=>p.includes('separateParts')));
  assert.ok(badRules.some(p=>p.includes('categories')));

  assert.deepEqual(validateManifestDocument({v:{variant:'v',doc:'d',objects:{a:'b'},parts:[
    {occId:'o1',rel:['A'],ungrouped:false,cfg:{s:'1'},m:Array(16).fill(0),c:[0,0,0],meshFrame:{matrixMm:Array(16).fill(0),geometryId:'g',geometryHash:'h',referenceHash:'r'}}
  ]}}), []);
  assert.ok(validateManifestDocument([]).some(p=>p.includes('must be an object')));
  assert.ok(validateManifestDocument({}).some(p=>p.includes('no variants')));
  assert.ok(validateManifestDocument({v:{variant:1,doc:2,objects:{a:3},parts:[
    {occId:1,rel:[2],ungrouped:'no',cfg:{a:1},m:[1,2],c:[1,2],meshFrame:{matrixMm:[1],geometryId:'',geometryHash:'',referenceHash:''}}
  ]}}).length>=10);
});

test('sized BOM rules compute sheet cut dimensions, released per-size print STLs, and rounded supply lengths',()=>{
  const sized={
    at:{build_x:250,build_y:250,build_z:250},
    lengths:{'Side tape':{mm:400,per:{build_y:1},supply:'Foam tape'}},
    sheets:{'Side panel':{thicknessMm:3,cut:[{mm:350,per:{build_y:1}},{mm:400,per:{build_z:1}}] as [{mm:number;per:Record<string,number>},{mm:number;per:Record<string,number>}]}},
    supplies:{'Foam tape':{roundUpM:1}},
    prints:{
      root:'https://example.invalid/repo/blob/main/',
      files:{Corner:'STLs/corner.stl'},
      types:{side:{label:'Horizontal side',folder:'STLs/Horizontals',released:[{mm:278,file:'STLs/Horizontals/250_side.stl'},{mm:328,file:'STLs/Horizontals/300_side.stl'},{mm:378,file:'STLs/Horizontals/350_side.stl'}]}},
      occurrences:{occ_x:{mm:278,per:{build_x:1},type:'side'},occ_y:{mm:278,per:{build_y:1},type:'side'}},
    },
  };
  assert.equal(sizeLawMm({mm:400,per:{build_y:1}},sized.at,{build_y:350}),500);
  const occMap:Record<string,string>={occ_x:'cmp_rail',occ_y:'cmp_rail'};
  const res=sizedBomRows([
    {name:'Side tape',quantity:4,category:'self-sourced'},
    {name:'Side panel',quantity:2,category:'self-sourced'},
    {name:'Rail',quantity:2,category:'printed',componentId:'cmp_rail'},
    {name:'Corner',quantity:12,category:'printed'},
    {name:'M3 nut',quantity:32,category:'self-sourced'},
  ],sized,{build_x:300,build_y:350,build_z:300},{ids:['occ|occ_x','occ|occ_y'],itemOf:id=>occMap[id]});
  assert.equal(res.rows.length,5,'consumed length strips drop and sized rails split per released length');
  assert.equal(res.rows[0]?.description,'3 mm sheet, cut to 450 × 450 mm');
  assert.deepEqual(res.rows.filter(r=>r.fileFolder==='STLs/Horizontals').map(r=>[r.name,r.quantity,r.url]),[
    ['Horizontal side 328 mm',1,'https://example.invalid/repo/blob/main/STLs/Horizontals/300_side.stl'],
    ['Horizontal side 378 mm',1,'https://example.invalid/repo/blob/main/STLs/Horizontals/350_side.stl'],
  ]);
  assert.equal(packageFolder(res.rows.find(r=>r.fileFolder==='STLs/Horizontals')),'STLs/Horizontals');
  assert.equal(res.rows.find(r=>r.name==='Corner')?.url,'https://example.invalid/repo/blob/main/STLs/corner.stl');
  assert.equal(res.lengths.get('Foam tape'),2000);
  const supplies=supplyRows({schemaVersion:2,data:[],rules:{sized,supplies:[{name:'Foam tape',category:'self-sourced',unit:'m',quantityFrom:'sizedLength'}]}},{},res.lengths);
  assert.equal(supplies[0]?.quantity,2);
  assert.deepEqual(validateBomDocument({schemaVersion:2,data:[],rules:{sized}}),[]);
  const badSized=validateBomDocument({schemaVersion:2,data:[],rules:{sized:{at:{build_x:'bad'},supplies:{'Foam tape':{roundUpM:-1}},sheets:{s:{thicknessMm:'no',cut:[]}},prints:{root:1,types:{a:{label:'',folder:'',released:'no'}},occurrences:{o:{mm:'x',type:''}}}}}});
  assert.ok(badSized.length>=6);
  assert.ok(badSized.some(p=>p.includes('must be above zero')));
});

test('a project sizes its own sheet and cut pieces from size expressions, and the package cuts the sheet at the chosen size',()=>{
  setMatrix('MAT', {version:1,sections:[],axes:[{id:'style',values:[{code:'A'}]}],rows:[
    {id:'all-parts',kind:'subassembly',occurrences:['occ_plate','occ_plate1','occ_plate2','occ_plate3','occ_plate4','occ_plate5','occ_plate6','occ_plate7','occ_plate8','occ_plate9','occ_plate10','occ_plate11','occ_plate12','occ_rod1','occ_rod2','occ_peg'],cells:{style:{A:'need'}}}
  ],dimensions:[
    {id:'size_a',label:'Size A',unit:'mm',min:100,max:500,step:10,default:200},
    {id:'size_b',label:'Size B',unit:'mm',min:100,max:500,step:10,default:200}
  ]});
  setConfiguration('treeCfg', {style:'A'}); setModel('MANIFEST', null); setAuthored('AUTHORED', emptyAuthored()); setModel('BUILD', null);
  type Sheets=NonNullable<import('./bom.js').BomSizedRules['sheets']>;
  const bomWith=(sheets:Sheets,names:string[])=>({schemaVersion:2,data:[
    ...names.map((name,i)=>({name,category:'Parts',quantity:1,componentId:'cmp_plate'+String(i),geomId:'',kind:'part' as const})),
    {name:'Rod',category:'Parts',quantity:2,componentId:'cmp_rod',geomId:'',kind:'part' as const},
    {name:'Peg',category:'Parts',quantity:1,componentId:'cmp_peg',geomId:'',kind:'part' as const}
  ],occurrences:{...Object.fromEntries(names.map((_,i)=>['occ_plate'+(i?String(i):''),{item:'cmp_plate'+String(i)}])),occ_rod1:{item:'cmp_rod'},occ_rod2:{item:'cmp_rod'},occ_peg:{item:'cmp_peg'}},
  rules:{sized:{at:{size_a:200,size_b:200},sheets,cuts:{Rod:{mm:'size_a + 55'}}}}});
  const plate:Sheets[string]={thicknessMm:2,cut:[{mm:'size_a * 2 - 40'},{mm:'(size_b + 75) - 15'}],outline:{cornerRadiusMm:2}};
  setBuilderDocs('_deliv', {bom:bomWith({Plate:plate},['Plate'])});
  try{
    for(const [a,b,width,height] of [[120,140,200,200],[200,160,360,220],[460,300,880,360],[250,410,460,470]] as const){
      setConfiguration('cfgSize', {size_a:a,size_b:b});
      const rows=currentBomRows();
      assert.equal(rows.find(row=>row.name==='Plate')?.description,`2 mm sheet, cut to ${Math.max(width,height)} × ${Math.min(width,height)} mm`);
      assert.equal(rows.find(row=>row.name==='Rod')?.description,`Cut to ${a+55} mm`,'the rod row shows its length at this size');
      assert.equal(rows.find(row=>row.name==='Peg')?.description,undefined,'a row with no size rule is left alone');
      const files=generatedPackageFiles();
      assert.deepEqual(files.map(file=>[file.folder,file.name]),[['DXFs','Plate.dxf']],'only the outlined sheet is cut, into the DXF folder');
      const groups=at(files,0).text.split('\n'), entities=(kind:string)=>groups.flatMap((code,index)=>code==='0'&&groups[index+1]===kind?[index+1]:[]);
      const coord=(entity:number,code:string)=>{ for(let k=entity+1;k<groups.length&&groups[k]!=='0';k+=2) if(groups[k]===code) return Number(groups[k+1]); return NaN; };
      const xs=entities('LINE').flatMap(e=>[coord(e,'10'),coord(e,'11')]), ys=entities('LINE').flatMap(e=>[coord(e,'20'),coord(e,'21')]);
      assert.deepEqual([Math.min(...xs),Math.max(...xs),Math.min(...ys),Math.max(...ys)],[0,width,0,height],'the sheet is the size it is cut to');
      assert.deepEqual(entities('LINE').filter(e=>coord(e,'20')===0&&coord(e,'21')===0).map(e=>[coord(e,'10'),coord(e,'11')]),[[2,width-2]],'straight edges stop where the corners start');
      assert.deepEqual(entities('ARC').map(e=>coord(e,'40')),[2,2,2,2],'four rounded corners');
      assert.deepEqual(entities('ARC').map(e=>[coord(e,'10'),coord(e,'20')]).sort((p,q)=>at(p,0)-at(q,0)||at(p,1)-at(q,1)),
        [[2,2],[2,height-2],[width-2,2],[width-2,height-2]]);
    }
    setConfiguration('cfgSize', {size_a:200,size_b:200});
    const names=['../Plate','Cap/Top','Cap:Top',' .. ','CON','con.txt','LPT9','COM10','_CON','CON .txt','COM¹','CONIN$','conout$.log'];
    setBuilderDocs('_deliv', {bom:bomWith(Object.fromEntries(names.map(name=>[name,plate])),names)});
    assert.deepEqual(generatedPackageFiles().map(file=>file.folder+'/'+file.name),['DXFs/-Plate.dxf','DXFs/Cap-Top.dxf','DXFs/Cap-Top (2).dxf','DXFs/sheet.dxf','DXFs/_CON.dxf','DXFs/_con.txt.dxf','DXFs/_LPT9.dxf','DXFs/COM10.dxf','DXFs/_CON (2).dxf','DXFs/_CON .txt.dxf','DXFs/_COM¹.dxf','DXFs/_CONIN$.dxf','DXFs/_conout$.log.dxf'],
      'a row name never climbs out of the folder, splits it, names a device or overwrites another file');
  }finally{
    setConfiguration('cfgSize', null);
    setBuilderDocs('_deliv', {bom:doc2});
    setMatrix('MAT', null);
  }
  const invalid={Infinity:'size_a / (size_a - 200)',NaN:'(size_a - 200) / (size_a - 200)',zero:'size_a - 200',negative:'size_a - 250',huge:'size_a'+' * 10'.repeat(304),tiny:'size_a'+' / 10'.repeat(102),under:'size_a / 201'};
  const res=sizedBomRows([...Object.keys(invalid).map(name=>({name,quantity:1})),{name:'Rod',quantity:1},{name:'Pin',quantity:1}],
    {at:{size_a:200},sheets:Object.fromEntries(Object.entries(invalid).map(([name,mm])=>[name,{thicknessMm:2,cut:[{mm},{mm:'90'}] as [{mm:string},{mm:string}],outline:{cornerRadiusMm:2}}])),cuts:{Rod:{mm:invalid.Infinity},Pin:{mm:'size_a / 200000000000'}}},{size_a:200});
  for(const row of res.rows) assert.deepEqual([row.name,row.description,row.cutOutline,row.note],[row.name,undefined,undefined,NO_CUT_SIZE],`${String(row.name)}: no cut size, no DXF, and the row says why`);
  assert.equal(sizedBomRows([{name:'Pin'}],{at:{size_a:200},cuts:{Pin:{mm:'size_a / 200'}}},{size_a:200}).rows[0]?.description,'Cut to 1 mm','1 mm is the shortest cut');
  const sized=(rule:Record<string,unknown>)=>validateBomDocument({schemaVersion:2,data:[],rules:{sized:{at:{size_a:200},...rule}}});
  const long='size_a'+' + 1'.repeat(15000);
  assert.deepEqual(sized({cuts:{a:{mm:long}}}),[]);
  assert.equal(sizeLawMm({mm:long},{size_a:200},{size_a:100}),15100,'a long flat expression evaluates without deep recursion');
  for(const deep of ['('.repeat(101)+'size_a'+')'.repeat(101),'-'.repeat(101)+'size_a']) assert.match(at(sized({cuts:{a:{mm:deep}}}),0),/more than 100 deep/);
  assert.deepEqual(sized({cuts:{a:{mm:'('.repeat(99)+'size_a'+')'.repeat(99)}}}),[]);
  assert.deepEqual(sized({cuts:{a:{mm:'size_a+1'}},sheets:{s:{thicknessMm:3,cut:[{mm:'size_a'},{mm:200}],outline:{cornerRadiusMm:0}}}}),[]);
  assert.equal(sized({cuts:{a:{mm:'size_b + 1'}}}).length,1,'an expression names only the size axes the rules declare');
  assert.equal(sized({cuts:{a:{mm:'size_a',per:{size_a:1}}}}).length,1,'an expression is the whole law');
  assert.equal(sized({sheets:{s:{thicknessMm:3,cut:[{mm:1},{mm:1}],outline:{cornerRadiusMm:-1}}}}).length,1);
});

const evaluate=(text:string,values:Record<string,number>)=>{
  const term=sizeExpression(text,Object.keys(values));
  return typeof term==='string'?term:term(axis=>values[axis] as number);
};

test('a size expression is arithmetic on the size axes it is given',()=>{
  const at={size_a:300,size_b:250};
  assert.equal(evaluate('size_a + 37',at),337);
  assert.equal(evaluate('size_a+size_b*2-10',at),790,'multiplication before addition');
  assert.equal(evaluate('(size_a + size_b) / 2',at),275);
  assert.equal(evaluate('-size_b + 2.5 * 2',at),-245);
  assert.equal(evaluate('10 - 4 - 3',at),3,'left to right');
  assert.equal(evaluate(' .5 ',at),0.5);
});

test('a size expression names nothing but its size axes and arithmetic',()=>{
  const at={size_a:300};
  for(const text of ['','  ','size_c + 1','Math.max(size_a, 1)','process.exit()','size_a; 1','size_a +','(size_a','size_a)','size_a ** 2','constructor','1e3','size_a size_a'])
    assert.equal(typeof evaluate(text,at),'string',`"${text}" is refused with a reason`);
  assert.match(String(evaluate('size_c + 1',at)),/size_c, which is not a size axis \(size_a\)/);
});

test('a mounted add-on counts its parts per seat and rounds its supply length after adding up every seat',()=>{
  const source:BomPipelineDocument={schemaVersion:2,data:[
    {name:'Clip',category:'Parts',quantity:1,componentId:'cmp_clip',geomId:'',kind:'part'},
    {name:'Strip',category:'Parts',quantity:1,componentId:'cmp_strip',geomId:'',kind:'part'}
  ],occurrences:{occ_clip:{item:'cmp_clip'},occ_strip:{item:'cmp_strip'}},rules:{version:1,ignoreComponents:[],aliases:{},
    sized:{at:{},lengths:{Strip:{mm:150,supply:'Tape'}},supplies:{Tape:{roundUpM:0.1}}},
    supplies:[{name:'Tape',category:'self-sourced',unit:'m',quantityFrom:'sizedLength'}]}};
  const rows=(sets:number)=>memberBomRows({project:'addon',source,manifest:null,occurrences:['occ_clip','occ_strip'],geometryMeta:{},material:'',cfg:{},sets}).map(row=>[row.name,row.quantity]);
  assert.deepEqual(rows(1),[['Clip',1],['Tape',0.2]]);
  assert.deepEqual(rows(3),[['Clip',3],['Tape',0.5]],'three seats of 150 mm need 0.5 m, not three rounded 0.2 m');
});

test('a replaced base occurrence leaves the base BOM, and an add-on tab answer picks its resolved BOM rows',async()=>{
  const { resolvePhysicalBuild }=await import('./composition.js');
  const { contributorConfig }=await import('./contributors.js');
  const { ownerBomMember }=await import('./bom.js');
  const baseMatrix={version:1,sections:[],axes:[],rows:[{id:'r_base',kind:'subassembly',cells:{},occurrences:['occ_keep','occ_stock']}]};
  const baseManifest: import('./bom.js').ManifestDocument={assembly:{parts:[
    {occId:'occ_keep',name:'Keep Part',componentId:'cmp_keep'},
    {occId:'occ_stock',name:'Stock Part',componentId:'cmp_stock'}
  ]}};
  setMatrix('MAT', baseMatrix as never);
  setConfiguration('treeCfg', {});
  setModel('MANIFEST', baseManifest);
  setAuthored('AUTHORED', emptyAuthored());
  setBuilderDocs('_deliv', {bom:{schemaVersion:2,data:[
    {name:'Keep Part',category:'Parts',componentId:'cmp_keep'},
    {name:'Stock Part',category:'Parts',componentId:'cmp_stock'}
  ],occurrences:{occ_keep:{item:'cmp_keep'},occ_stock:{item:'cmp_stock'}}}});
  setModel('BUILD', null);
  assert.deepEqual(currentBomRows().map(row=>row.name).sort(),['Keep Part','Stock Part']);

  const addonMatrix={version:1,sections:[],axes:[{id:'style',values:[{code:'P',default:true},{code:'H'}]}],rows:[
    {id:'r_plain',kind:'subassembly',cells:{style:{P:'need'}},occurrences:['occ_plain']},
    {id:'r_handle',kind:'subassembly',cells:{style:{H:'need'}},occurrences:['occ_handle']}
  ]} as unknown as import('./matrix-document.js').MatrixDocument;
  const addonBom={schemaVersion:2 as const,data:[
    {name:'Plain Part',category:'Parts',componentId:'cmp_plain'},
    {name:'Handle Part',category:'Parts',componentId:'cmp_handle'}
  ],occurrences:{occ_plain:{item:'cmp_plain'},occ_handle:{item:'cmp_handle'}}};
  const rules={schemaVersion:1,project:'addon',interactions:[
    {id:'swap-plain',sourceProject:'addon',action:'replace' as const,sourceWhen:{style:['P']},target:{project:'base',occurrenceId:'occ_stock'},replacementOccurrences:['occ_plain']},
    {id:'swap-handle',sourceProject:'addon',action:'replace' as const,sourceWhen:{style:['H']},target:{project:'base',occurrenceId:'occ_stock'},replacementOccurrences:['occ_handle']}
  ]};
  const resolveFor=(answer:string)=>resolvePhysicalBuild({owner:'base',members:[
    {project:'base',role:'owner',config:{},matrix:baseMatrix,manifest:baseManifest},
    {project:'addon',role:'contributor',config:contributorConfig(addonMatrix,{},null,{style:answer}),matrix:addonMatrix,rules}
  ]});
  const addonRows=(resolved:import('./composition.js').ResolvedPhysicalBuild)=>memberBomRows({project:'addon',source:addonBom,manifest:null,
    occurrences:must(resolved.byProject.get('addon'),'the add-on projection').purchasable,geometryMeta:{},material:'',cfg:{}}).map(row=>row.name);

  const handle=resolveFor('H');
  assert.equal(handle.ok,true);
  setModel('BUILD', {config:{},variants:new Set([0]),vars:new Set([0]),vkeys:[],rows:[],resolvedBuild:handle});
  assert.deepEqual([...ownerBomMember().occurrences],['occ_keep'],'the replaced base occurrence leaves the base member');
  assert.deepEqual(currentBomRows().map(row=>row.name),['Keep Part'],'and its BOM line');
  assert.deepEqual(addonRows(handle),['Handle Part'],'the tab answer picks the add-on rows');
  assert.deepEqual(addonRows(resolveFor('P')),['Plain Part'],'another answer picks the other rows');

  setModel('BUILD', null);
  assert.deepEqual(currentBomRows().map(row=>row.name).sort(),['Keep Part','Stock Part'],'without a resolved build the base BOM is whole again');
});
