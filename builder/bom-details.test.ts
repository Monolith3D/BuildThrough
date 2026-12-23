// The detail behind a Download BOM row (builder/bom-details.ts): which bodies its preview turns, which
// catalogue record it shows, and what the drawer prints. Nothing here may count: quantities and kit
// contents are core/bom.ts's, and the catalogue only adds words and links.
// Run from the repo root:  node builder/bom-details.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from '../core/checked.ts';
import type { BomDocument, BomItem } from '../core/bom.ts';
import type { CatalogueRecord } from '../core/catalogue.ts';
import type { MatrixDocument } from '../core/build-resolve.ts';
import type { BuilderRegistryEntry } from '../core/state.ts';
import type { DeepPartial } from '../core/state-doubles.support.ts';

// core/util.ts reaches three through core/constants.ts: resolve it to the vendored module.

const { bomDetail, bomDetailHtml, bomDrawerHtml, bomKitProductHtml, bomPreviewIndex, bomRowForItem, bomRowKey, catalogueRecordFor, safeHttpUrl }=await import('./bom-details.ts');
const { registerGeneratorPlugin }=await import('../core/project-plugins.ts');
const { setBuilderDocs }=await import('../core/state-builder-docs.ts');
const { setMatrix }=await import('../core/state-matrix.ts');
const { setConfiguration }=await import('../core/state-configuration.ts');
const { setModel }=await import('../core/state-model.ts');
const { setGuide }=await import('../core/state-guide.ts');
const { partial, registryEntries }=await import('../core/state-doubles.support.ts');
const { parseCatalogue }=await import('../core/catalogue.ts');

// A stepper bought whole, two of them, each a motor body and a shaft body sharing one unit. A screw row
// of three units of one body each. A bracket the derived BOM folded from two CAD components.
const doc: BomDocument={schemaVersion:2,data:[
  {name:'NEMA17',category:'Motion',quantity:2,componentId:'asm:nema17',geomId:'',kind:'assembly'},
  {name:'M3x8 BHCS',category:'Hardware',quantity:3,componentId:'cmp_screw',geomId:'geo_screw',kind:'part'},
  {name:'Bracket',category:'Parts',quantity:1,componentId:'cmp_bracket',geomId:'geo_bracket',kind:'part',mergedFrom:['cmp_bracket_copy']},
],occurrences:{
  m1_body:{item:'asm:nema17',unit:'M:1'}, m1_shaft:{item:'asm:nema17',unit:'M:1'},
  m2_body:{item:'asm:nema17',unit:'M:2'}, m2_shaft:{item:'asm:nema17',unit:'M:2'},
  s1:{item:'cmp_screw'}, s2:{item:'cmp_screw'}, s3:{item:'cmp_screw'},
  b1:{item:'cmp_bracket'},
}};
const ALL=['m1_body','m1_shaft','m2_body','m2_shaft','s1','s2','s3','b1'];
const row=(name:string):BomItem=>must(doc.data?.find(item=>item.name===name),'the '+name+' row');
const selecting=(occurrences:string[]):MatrixDocument=>partial<MatrixDocument>({axes:[],rows:[{id:'all',occurrences}]});
// Registry entries with loaded geometry: one stand-in mesh each, keyed the way the loader keys them.
const drawn=(ids:string[]):Map<string,BuilderRegistryEntry>=>new Map(registryEntries(
  ids.map((id):[string,DeepPartial<BuilderRegistryEntry>]=>['occ|'+id,{meshes:[{}]}])));

test('a preview turns ONE native unit: every body of one stepper, one screw of many', () => {
  setBuilderDocs('_deliv', {bom:doc});
  setMatrix('MAT', selecting(ALL));
  setConfiguration('treeCfg', {});
  const index=bomPreviewIndex(drawn(ALL));
  assert.deepEqual(index.unitFor(row('NEMA17')), ['m1_body','m1_shaft'], 'both bodies of the first stepper, and never a body of the second');
  assert.deepEqual(index.unitFor(row('M3x8 BHCS')), ['s1'], 'one screw stands for the row, whatever its quantity');
  assert.deepEqual(index.unitFor(row('Bracket')), ['b1']);
  assert.deepEqual(index.unitFor({...row('M3x8 BHCS'), kit:{id:'example-kit',items:[]}}), [], 'a kit line is a product, not a body');
  assert.deepEqual(index.unitFor({...row('Bracket'), project:'member'}), [], 'a composed member row is never drawn from the owner registry');
  // A piece a generator plugin draws turns one drawn piece of its name: a member, a plate, one fastener of many.
  registerGeneratorPlugin({
    id: 'frame',
    previewKeys(item, reg) {
      const id = String(item.componentId || '');
      if (!id.startsWith('frame|')) return null;
      const piece = id.slice('frame|'.length);
      for (const [key, entry] of reg) if (key.startsWith('frame|') && entry?.name === piece && (entry as { meshes?: unknown[] }).meshes?.length) return [key];
      return [];
    },
  });
  const frame=bomPreviewIndex(new Map(registryEntries([
    ['frame|member|vertical|front-left',{name:'EX-2020-500',meshes:[{}]}],
    ['frame|hardware|M5x10 BHCS|printer-frame',{name:'M5x10 BHCS',meshes:[{}]}],
    ['frame|panel|top|top',{name:'Top panel',meshes:[]}],
  ])));
  assert.deepEqual(frame.unitFor({name:'EX-2020-500',componentId:'frame|EX-2020-500'}), ['frame|member|vertical|front-left']);
  assert.deepEqual(frame.unitFor({name:'M5x10 BHCS',componentId:'frame|M5x10 BHCS'}), ['frame|hardware|M5x10 BHCS|printer-frame']);
  assert.deepEqual(frame.unitFor({name:'Top panel',componentId:'frame|Top panel'}), [], 'nothing drawn, nothing to turn');
  assert.deepEqual(frame.unitFor({name:'Foam Tape (3mm)',componentId:'frame|Foam Tape (3mm)'}), [], 'a supply the frame does not draw has none');
});

test('a supplied row is shown by the drawn part its quantity names, the first one the build has', () => {
  const index=bomPreviewIndex(setModel('registry', new Map(registryEntries(['belt|a','belt|b','belt|c','belt|empty'].map(key=>[key,{meshes:key==='belt|empty'?[]:[{}],smartObject:{}}])))));
  setGuide('OPEN', {holds:(key:string)=>key!=='belt|a'} as never);
  assert.deepEqual([['belt|a','belt|b','belt|c'],['belt|nowhere','belt|empty','belt|c'],['belt|nowhere'],[]].map(preview=>index.unitFor({name:'Belt',preview})), [['belt|b'],['belt|c'],[],[]]);
});

test('only loaded geometry is drawn, and only the configured build is read', () => {
  setBuilderDocs('_deliv', {bom:doc});
  setMatrix('MAT', selecting(ALL));
  setConfiguration('treeCfg', {});
  const some=bomPreviewIndex(drawn(['m1_shaft','m2_body','m2_shaft','s2']));
  assert.deepEqual(some.unitFor(row('NEMA17')), ['m2_body','m2_shaft'], 'prefer a complete unit over a shaft without its motor');
  assert.deepEqual(bomPreviewIndex(drawn(['m1_shaft'])).unitFor(row('NEMA17')), [], 'an incomplete assembly is not presented as the whole part');
  assert.deepEqual(some.unitFor(row('M3x8 BHCS')), ['s2'], 'a unit with nothing loaded gives way to the next');
  assert.deepEqual(bomPreviewIndex(new Map()).unitFor(row('NEMA17')), [], 'no loaded geometry, nothing to turn');
  setMatrix('MAT', selecting(['m2_body','m2_shaft','s3']));
  const second=bomPreviewIndex(drawn(ALL));
  assert.deepEqual(second.unitFor(row('NEMA17')), ['m2_body','m2_shaft'], 'the unit the configuration selects, not the first one modelled');
  assert.deepEqual(second.unitFor(row('Bracket')), [], 'a part the configuration does not select has nothing to turn');
});

test('a BOM without the occurrence map joins manifest parts, folded identities included', () => {
  setBuilderDocs('_deliv', {bom:[{name:'Bracket',category:'Parts',componentId:'cmp_bracket',mergedFrom:['cmp_bracket_copy']}]});
  setModel('MANIFEST', {assembly:{parts:[{occId:'p1',componentId:'cmp_bracket_copy'},{occId:'p2',componentId:'cmp_bracket'}]}});
  setMatrix('MAT', selecting(['p1']));
  setConfiguration('treeCfg', {});
  const bracket: BomItem={name:'Bracket',category:'Parts',componentId:'cmp_bracket',mergedFrom:['cmp_bracket_copy']};
  assert.deepEqual(bomPreviewIndex(drawn(['p1','p2'])).unitFor(bracket), ['p1'], 'a folded component is the row it was folded into');
  setMatrix('MAT', selecting(['p2','p1']));
  assert.deepEqual(bomPreviewIndex(drawn(['p1','p2'])).unitFor(bracket), ['p2'], 'one occurrence is one unit, and the row\'s own identity leads');
});

const snapshot=parseCatalogue({schema:1,revision:'test',publishedAt:'2026-10-11T00:00:00Z',records:[
  {id:'m3x8',kind:'part',name:'M3 x 8 mm button head screw',specification:'ISO 7380, A2 stainless',description:'Fixes the <b>belt</b> clamps.',
    notes:['Stainless or black oxide both fit.'],
    offers:Array.from({length:9},(_,index)=>({label:'Seller '+index,url:'https://seller'+index+'.example/m3x8',region:index%2?'EU':'US',packSize:'100 pcs'})),
    githubSources:[{label:'Project repository',url:'https://github.com/example-org/example'}],
    resources:[{label:'Datasheet',url:'https://example.org/iso7380.pdf',kind:'reference-file'}]},
  {id:'example-kit',kind:'product',name:'Supplier Hardware Kit',offers:[{label:'Example Shop',url:'https://shop.example/kit',region:'US'}],githubSources:[],resources:[]},
  {id:'bracket',kind:'part',name:'Bracket',description:'Printed in ABS.',offers:[],githubSources:[],resources:[]},
  {id:'other',kind:'part',name:'Other',description:'Another project.',offers:[],githubSources:[],resources:[]},
],bindings:[
  {projectId:'alpha',componentId:'cmp_screw',catalogueId:'m3x8'},
  {projectId:'alpha',kitId:'example-kit',catalogueId:'example-kit'},
  {projectId:'alpha',componentId:'cmp_bracket_copy',catalogueId:'bracket'},
  {projectId:'member',componentId:'cmp_screw',catalogueId:'other'},
  {projectId:'alpha',componentId:'cmp_fold_a',catalogueId:'bracket'},
  {projectId:'alpha',componentId:'cmp_fold_b',catalogueId:'other'},
]});

test('a row reads the catalogue by exact native identity only', () => {
  assert.equal(catalogueRecordFor(snapshot,'alpha',{componentId:'cmp_screw'})?.id, 'm3x8', 'a part binds by its exact component id');
  assert.equal(catalogueRecordFor(snapshot,'alpha',{name:'Supplier Hardware Kit',kit:{id:'example-kit',items:[]}})?.id, 'example-kit', 'a kit binds by its kit id');
  assert.equal(catalogueRecordFor(snapshot,'alpha',{componentId:'cmp_bracket',mergedFrom:['cmp_bracket_copy']})?.id, 'bracket', 'a folded identity still names the row it was folded into');
  assert.equal(catalogueRecordFor(snapshot,'alpha',{componentId:'cmp_new',mergedFrom:['cmp_fold_a','cmp_fold_b']}), null, 'folded identities bound to different records bind nothing');
  assert.equal(catalogueRecordFor(snapshot,'alpha',{componentId:'cmp_screw',project:'member'})?.id, 'other', 'a composed row reads its own project');
  assert.equal(catalogueRecordFor(snapshot,'beta',{componentId:'cmp_screw'}), null, 'another project binds nothing');
  assert.equal(catalogueRecordFor(snapshot,'alpha',{name:'M3x8 BHCS'}), null, 'a name is never an identity');
  assert.equal(catalogueRecordFor(snapshot,'alpha',{componentId:'CMP_SCREW'}), null, 'identities are exact and case-sensitive');
  assert.equal(catalogueRecordFor(null,'alpha',{componentId:'cmp_screw'}), null, 'no catalogue, no record, and the row stays as it was');
});

test('the drawer keeps every named supplier and prints nothing unsafe', () => {
  const detail=must(bomDetail(catalogueRecordFor(snapshot,'alpha',{componentId:'cmp_screw'}),'M3x8 BHCS'),'the screw detail');
  assert.equal(detail.offers.length, 9, 'every named supplier, no slot limit');
  assert.equal(at(detail.offers,1).meta, 'EU · 100 pcs', 'region, variant and pack size are the quiet facts beside a seller');
  assert.equal(detail.title, 'M3 x 8 mm button head screw', 'the catalogue name shows where it says more than the row');
  assert.equal(must(bomDetail(catalogueRecordFor(snapshot,'alpha',{componentId:'cmp_bracket_copy'}),'bracket'),'the bracket detail').title, '', 'a name the row already carries is not repeated');
  assert.equal(bomDetail({id:'same',kind:'part',name:'Same',offers:[],githubSources:[],resources:[]},'same'), null, 'a record that adds nothing opens nothing');
  const hostile: CatalogueRecord={id:'x',kind:'part',name:'X',githubSources:[],resources:[],offers:[
    {label:'Script',url:'javascript:alert(1)'}, {label:'Data',url:'data:text/html,hi'}, {label:'Credentials',url:'https://user:pw@example.com/'},
    {label:'Good',url:'https://example.com/a'}, {label:'Again',url:'https://example.com/a'}, {label:'  ',url:'https://example.com/b'},
  ]};
  assert.deepEqual(must(bomDetail(hostile,'X'),'the hostile detail').offers.map(offer=>offer.label), ['Good','Again'], 'distinct labels sharing a seller page remain available');
  const variants={...hostile,offers:[{label:'Shop',url:'https://example.com/a',variant:'Flying'},{label:'Shop',url:'https://example.com/a',variant:'Fixed'},{label:'Shop',url:'https://example.com/a',variant:'Flying'}]};
  assert.deepEqual(must(bomDetail(variants,'X'),'variant offers').offers.map(offer=>offer.meta), ['Flying','Fixed'], 'only exact repeated offers are deduplicated');
  assert.equal(safeHttpUrl(' https://example.com/x '), 'https://example.com/x');
  assert.equal(safeHttpUrl('ftp://example.com/x'), '');
});

test('the drawer markup: named preview, escaped words, equally visible suppliers', () => {
  const detail=must(bomDetail(catalogueRecordFor(snapshot,'alpha',{componentId:'cmp_screw'}),'M3x8 BHCS'),'the screw detail');
  const html=bomDrawerHtml({id:'bomdrawer-1',labelId:'bomtoggle-1',name:'M3x8 <b>',detail,preview:true,inKit:false});
  assert.match(html,/^<tr class="bomdrawer" id="bomdrawer-1"><td colspan="3"><div class="bomdrawer-in" role="region" aria-labelledby="bomtoggle-1">/,'one table row, a region named by the row toggle');
  assert.match(html,/<canvas class="bomdrawer-canvas" role="img" aria-label="3D view of M3x8 &lt;b&gt;"><\/canvas>/,'the turning part is named, the name escaped');
  assert.match(html,/Fixes the &lt;b&gt;belt&lt;\/b&gt; clamps\./,'catalogue text is text, never markup');
  assert.doesNotMatch(html,/<b>/);
  assert.match(html,/<h4 class="t-section--sm">Buy this part<\/h4>/);
  assert.match(html,/<h4 class="t-section--sm">GitHub source<\/h4>/,'the GitHub source has a section of its own');
  assert.equal((html.match(/<li><a /g)||[]).length, 10, 'nine offers and the named GitHub source');
  assert.doesNotMatch(html, /<details|more suppliers|Resources|iso7380\.pdf/, 'no supplier cutoff or miscellaneous resources');
  assert.match(html,/target="_blank" rel="noopener"/);
  assert.match(bomDrawerHtml({id:'d',labelId:'t',name:'M3x8',detail,preview:false,inKit:true}),/Sold separately/,'inside a kit, a part\'s own offers say what they are');
  const bare=bomDrawerHtml({id:'d',labelId:'t',name:'M3x8',detail:null,preview:true,inKit:false});
  assert.match(bare,/bomdrawer-canvas/,'a row with geometry and no catalogue still opens to the part');
  assert.doesNotMatch(bomDrawerHtml({id:'d',labelId:'t',name:'M3x8',detail,preview:false,inKit:false}),/canvas/,'no geometry, no canvas');
  // AN OPEN ROW'S FILES ARE ALWAYS IN ITS DRAWER: the row hides its own links while open, so the drawer carries them
  // beside the catalogue's offers, and with no catalogue says where the part comes from instead
  const files=[{label:'STL on GitHub',url:'https://github.com/x/part.stl',meta:''}];
  const both=bomDrawerHtml({id:'d',labelId:'t',name:'M3x8',detail,preview:true,inKit:false,links:files});
  assert.match(both,/Buy this part[\s\S]*<h4 class="t-section--sm">Files<\/h4>[\s\S]*STL on GitHub/,'catalogue offers do not push the row\'s own files out');
  const lone=bomDrawerHtml({id:'d',labelId:'t',name:'Bearing',detail:null,preview:true,inKit:true,kitName:'Supplier Hardware Kit',links:files});
  assert.match(lone,/Source<\/h4><p class="bomdrawer-origin delivnote">Part of the Supplier Hardware Kit<\/p>/,'with no catalogue, the kit it comes in');
  assert.match(lone,/STL on GitHub/);
  assert.doesNotMatch(bomDrawerHtml({id:'d',labelId:'t',name:'Bearing',detail:null,preview:true,inKit:false}),/Source<\/h4>|Files/,'nothing known, nothing claimed');
  const kit=bomKitProductHtml(must(bomDetail(catalogueRecordFor(snapshot,'alpha',{kit:{id:'example-kit',items:[]}}),'Supplier Hardware Kit'),'the kit detail'));
  assert.match(kit,/^<div class="bomkit-product">/);
  assert.match(kit,/<h4 class="t-section--sm">Buy this kit<\/h4>/,'a kit\'s offers are the kit\'s own');
  assert.doesNotMatch(kit,/canvas/,'a kit is a product, not a body');
});

test('row keys follow identity and the kit a row is listed in', () => {
  assert.equal(bomRowKey('Hardware',{componentId:'CMP_A'}), bomRowKey('Hardware',{componentId:'cmp_a'}), 'the BOM identity, not its spelling');
  assert.notEqual(bomRowKey('kit',{componentId:'cmp_a'},'example-kit'), bomRowKey('kit',{componentId:'cmp_a'}), 'inside a kit and beside it are two rows');
  assert.notEqual(bomRowKey('kit',{name:'Kit',kit:{id:'a',items:[]}}), bomRowKey('kit',{name:'Kit',kit:{id:'b',items:[]}}), 'a kit line is keyed by its kit');
});

test('all 23 kit suppliers share one visible list, including the last supplier', () => {
  const record:CatalogueRecord={id:'kit',kind:'product',name:'Kit',
    offers:Array.from({length:23},(_,i)=>({label:'Supplier '+i,url:'https://example.org/shop/'+i})),
    githubSources:[{label:'Kit source',url:'https://github.com/example/kit'}],
    resources:[{label:'Legacy assembly manuals',url:'https://example.org/legacy'}]};
  const html=bomKitProductHtml(must(bomDetail(record,'Kit'),'kit details'));
  assert.equal((html.match(/<li><a href="https:\/\/example.org\/shop\//g)||[]).length,23);
  assert.match(html,/Supplier 22/);
  assert.doesNotMatch(html,/<details|<li[^>]*\bhidden|bomdrawer-more|Legacy assembly manuals|example.org\/legacy/);
  assert.match(html,/Kit source/);
});

// THE ASSEMBLE SIDEBAR'S PART DIALOG (builder/part-dialog.ts) finds the row Download lists for a part and prints what
// that row's drawer prints. A part the kits cover in part is listed in the kit and as the remainder beside it.
test('a part seen while building finds its Download row, the asked supply first, and the whole build total', () => {
  const kitScrew:BomItem={name:'M3x8 BHCS',category:'kit',quantity:24,perKit:26,componentId:'cmp_screw'};
  const looseScrew:BomItem={name:'M3x8 BHCS',category:'self-sourced',quantity:4,componentId:'cmp_screw'};
  const pin:BomItem={name:'D5x40 pin',category:'self-sourced',quantity:2,componentId:'cmp_pin'};
  const cats:[string,BomItem[]][]=[
    ['kit',[{name:'Hardware kit',category:'kit',quantity:1,kit:{id:'example',items:[kitScrew]}}]],
    ['self-sourced',[looseScrew,pin]],
  ];
  const inKit=must(bomRowForItem(cats,'cmp_screw','kit'),'the kit share');
  assert.equal(inKit.row,kitScrew);
  assert.equal(inKit.kitName,'Hardware kit');
  assert.equal(inKit.total,28,'what the whole build uses, kit share and remainder together');
  const loose=must(bomRowForItem(cats,'cmp_screw','self-sourced'),'the remainder');
  assert.equal(loose.row,looseScrew);
  assert.equal(loose.kitName,'');
  assert.equal(must(bomRowForItem(cats,'cmp_pin'),'any supply').row,pin,'no asked supply: the first listing');
  assert.equal(bomRowForItem(cats,'cmp_missing'),null,'a part the BOM does not list opens nothing');
});

test('the dialog prints the drawer\'s own detail, with the row note the table would have shown', () => {
  const html=bomDetailHtml({name:'M3x8 <b>',detail:null,preview:true,inKit:true,kitName:'Hardware kit',
    links:[{label:'STL on GitHub',url:'https://github.com/x/y.stl',meta:''}],rowNote:'Use the <short> ones'});
  assert.match(html,/aria-label="3D view of M3x8 &lt;b&gt;"/,'the turning part, named');
  assert.match(html,/<div class="bomdrawer-text"><p class="bomdrawer-desc delivnote">Use the &lt;short&gt; ones<\/p><\/div>/,'the row note, escaped');
  assert.match(html,/Part of the Hardware kit/,'where it comes from');
  assert.match(html,/href="https:\/\/github.com\/x\/y.stl"/,'and its files');
  assert.ok(!bomDrawerHtml({id:'d',labelId:'t',name:'x',detail:null,preview:false,inKit:false}).includes('bomdrawer-desc'),'a drawer prints no row note: the table already shows it');
});
