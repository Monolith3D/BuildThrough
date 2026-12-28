import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChoiceCellHTML,
  buildChoiceRows,
  deliverablesMeta,
  openAtStart,
  selectOverviewChoiceRows,
  showCover
} from './reader-stages.js';
import { at } from '../core/checked.js';

test('the project open at the start has stages, first the guide asked for, then the one that is next', () => {
  const section = (project: string, state: 'unwritten' | 'withheld' | 'open') => ({ part: { label: project.toUpperCase(), project, guide: false }, state });
  const sections = [section('frame', 'unwritten'), section('gantry', 'open'), section('skirts', 'open')];
  const address = (path: string) => new URL(path, 'https://example.org');
  assert.equal(openAtStart(sections, address('/builder?guide=skirts#gantry+skirts/A+B'), 'gantry'), 'SKIRTS');
  assert.equal(openAtStart(sections, address('/builder?guide=frame'), 'skirts'), 'SKIRTS', 'a guide without stages is passed over');
  assert.equal(openAtStart(sections, address('/builder?guide=frame')), 'GANTRY');
  assert.equal(openAtStart([{ part: null, state: 'open' }], address('/gantry'), 'gantry'), undefined, 'one project alone has no part to open');
  const original = globalThis.document;
  try {
    globalThis.document = { querySelector: (selector: string) => selector === 'base[data-project-paths]' ? {} : null } as unknown as Document;
    assert.equal(openAtStart(sections, address('/gantry+skirts/A+B/@skirts'), 'gantry'), 'SKIRTS');
    assert.equal(openAtStart(sections, address('/gantry+skirts/A+B/skirts/mesh/1'), 'gantry'), 'SKIRTS');
    assert.equal(openAtStart(sections, address('/gantry+skirts/A+B'), 'skirts'), 'SKIRTS');
  } finally {
    if (original) globalThis.document = original;
    else Reflect.deleteProperty(globalThis, 'document');
  }
});
test('build choice rows', () => {
  const rows=buildChoiceRows([
    {id:'finish', label:'Finish', value:'Matte'},
    {id:'scale', label:'Scale', value:'Compact'}
  ]);
  assert.equal(rows.length, 2);
  assert.match(buildChoiceCellHTML(rows[0]), /data-axis="finish"/);
  assert.deepEqual(buildChoiceRows([
    {id:'power', label:'Size', value:'100W'},
    {id:'mounting', label:'Mounting', value:'Panel'}
  ], {}, null).map(row=>row.value), ['100W','Panel']);
});
test('a tree that declares free numbers says each of them in its own cell', () => {
  const dimensions=[
    {id:'frame_x', label:'Frame X', unit:'mm', min:150, max:1000, step:50, default:350},
    {id:'top_hat', label:'Top hat', unit:'mm', min:0, max:300, step:50, default:0}
  ];
  const sizedRows=buildChoiceRows([{id:'drive', label:'Drive', value:'AWD'}], {}, {frame_x:400}, dimensions);
  assert.deepEqual(sizedRows.map(row=>[row.id, row.value]), [['drive','AWD'],['frame_x','400 mm'],['top_hat','0 mm']],
    'one row per declared number, in declaration order, after the choices');
  assert.equal(at(sizedRows, 1).mobileValue, '400', 'the narrow strip drops the unit, not the number');
  assert.deepEqual(buildChoiceRows([{id:'drive', label:'Drive', value:'AWD'}], {}, null, dimensions).map(row=>row.value),
    ['AWD','350 mm','0 mm'], 'a number nothing has set shows its default');
  assert.equal(buildChoiceRows([{id:'empty',label:'Spares',value:'0'}]).length,0);
});
test('overview choice rows', () => {
  assert.deepEqual(selectOverviewChoiceRows([
    {id:'zmat',label:'Z-joint material',value:'Printed'},
    {id:'material',label:'Material',value:'Kit'},
    {id:'drive',label:'Drive',value:'AWD'},
    {id:'type',label:'Platform',value:'Fixed'},
    {id:'belt',label:'Belt width',value:'9/10mm'},
    {id:'frontpr',label:'Front protrusion',value:'FT'},
    {id:'rearpr',label:'Rear protrusion',value:'FT'},
    {id:'xend',label:'X-endstop',value:'Switch'},
    {id:'yend',label:'Y-endstop',value:'Switch'}
  ], ['material','type','drive','belt','frontpr','rearpr','xend','yend'], 8).map(row=>row.id), [
    'material','type','drive','belt','frontpr','rearpr','xend','yend'
  ]);
  assert.deepEqual(selectOverviewChoiceRows([{id:'finish'},{id:'scale'}], [], 1).map(row=>row.id), ['finish']);
});

// A BOM ROW IS AN ITEM. "Lines" is a spreadsheet word, and beside "parts" nobody could tell which
// number was which - one item can be forty parts.
test('a BOM row is an item', () => {
  assert.equal(deliverablesMeta({files:2,lines:3}), '2 files · 3 distinct items');
  assert.equal(deliverablesMeta({files:1,lines:1}), '1 file · 1 distinct item');
  assert.equal(deliverablesMeta({files:0,lines:21}), '21 distinct items', 'no files are not counted');
  assert.equal(deliverablesMeta({files:1,lines:6,kits:1}), '1 file · 5 distinct items · 1 kit', 'a kit is counted as a kit, as the BOM total counts it');
  assert.equal(deliverablesMeta({files:2,lines:3,shops:true}), '2 files · 3 distinct items · shop links', 'the links to buy them stand behind the same page');
  assert.equal(deliverablesMeta({files:1,lines:7,kits:3,kitRows:2}), '1 file · 5 distinct items · 3 kits', 'kits count by how many the build needs: one main kit and two sub-assembly kits are 3 kits on two rows');
});

test('a stage picture goes into the tile of its own stage and project, once, and that tile no longer waits, with or without a picture', () => {
  const tiles=[{grp:'Base'},{grp:'Top'},{grp:'Top',guide:'beside'},{grp:'Lost'}].map(dataset=>{
    const shown: string[]=[], state={waits:true}, classList={remove:(name: string)=>{ if (name==='drawing') state.waits=false; }}, place={insertAdjacentHTML:(_where: string, html: string)=>{ shown.push(html); }};
    return {dataset, shown, state, classList, querySelector:(what: string)=>what==='.stagecover' ? place : what==='.stage-thumb' && shown.length ? {} : null};
  });
  const host={querySelectorAll:()=>tiles} as unknown as ParentNode;
  showCover(host,'Top','data:one');
  showCover(host,'Top','data:two');
  showCover(host,'Gone','data:three');
  showCover(host,'Top','data:four','beside');
  showCover(host,'Lost','');
  assert.deepEqual(tiles.map(tile=>tile.shown.map(html=>/data:\w+/.exec(html)?.[0])),[[],['data:one'],['data:four'],[]]);
  assert.deepEqual(tiles.map(({state})=>state.waits),[true,false,false,false]);
});
