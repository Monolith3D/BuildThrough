import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChoiceCellHTML,
  buildChoiceRows,
  buildChoiceSizeRow,
  choiceStripGroups,
  deliverablesFacts,
  deliverablesMeta,
  partChoiceRows,
  selectOverviewChoiceRows
} from './overview-summary.js';
import { at, must } from '../core/checked.js';

test('build choice rows and the rail size row', () => {
  const rows=buildChoiceRows([
    {id:'finish', label:'Finish', value:'Matte'},
    {id:'scale', label:'Scale', value:'Compact'}
  ], {}, {xRail:300, yRail:280});
  assert.equal(rows.length, 3);
  assert.equal(at(rows, 2).value, '300 x 280 mm');
  assert.match(buildChoiceCellHTML(rows[0]), /data-axis="finish"/);
  assert.deepEqual(must(buildChoiceSizeRow({xRail:250,yRail:250}), 'the rail size row').mobileValue, '250');
  assert.equal(buildChoiceSizeRow({xRail:0,yRail:250}), null);
  assert.deepEqual(buildChoiceRows([
    {id:'power', label:'Size', value:'100W'},
    {id:'mounting', label:'Mounting', value:'Panel'}
  ], {}, null).map(row=>row.value), ['100W','Panel']);
});
// A tree that declares FREE NUMBERS says each of them in its own cell: the one
// "Dimensions" pseudo-row could only ever hold two, and a frame build volume
// plus a top hat is four. A project whose tree declares none keeps it.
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
  assert.deepEqual(buildChoiceRows([{id:'drive', label:'Drive', value:'AWD'}], {}, {xRail:300, yRail:280}, []).map(row=>row.value),
    ['AWD','300 x 280 mm'], 'a project that declares no numbers keeps the rail row exactly as it was');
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

// The Prepare checks left the Download surface with the Prepare phase, so its tile stopped counting them.
// It read "0 checks" on every real build anyway: no project declares a preflight document yet.
// A BOM ROW IS AN ITEM. "Lines" is a spreadsheet word, and beside "parts" nobody could tell which
// number was which - one item can be forty parts.
test('a BOM row is an item', () => {
  assert.equal(deliverablesMeta({files:2,lines:3,preflight:1}), '2 files · 3 distinct items');
  assert.equal(deliverablesMeta({files:1,lines:1}), '1 file · 1 distinct item');
  assert.equal(deliverablesMeta({files:1,lines:6,kits:1}), '1 file · 5 distinct items · 1 kit', 'a kit is counted as a kit, as the BOM total counts it');
  assert.equal(deliverablesMeta({files:1,lines:7,kits:3,kitRows:2}), '1 file · 5 distinct items · 3 kits', 'kits count by how many the build needs: one main kit and two sub-assembly kits are 3 kits on two rows');
  assert.equal(deliverablesFacts('supplemental'), 'Supplemental BOM');
});

test('a combined build splits its choices into the shared ones and one list per part', () => {
  const frame={label:'Frame'}, doors={label:'Doors'}, panels={label:'Panels'};
  const owner: Record<string, typeof frame>={size:frame, hinge:doors};
  const split=partChoiceRows([{id:'parts'},{id:'material'},{id:'size'},{id:'hinge'}], [frame, doors, panels], id=>owner[id]);
  assert.deepEqual(split.shared.map(row=>row.id), ['material'], 'the parts list row is left out, the rest belongs to the whole build');
  assert.deepEqual(split.parts.map(({part, rows})=>[part.label, rows.map(row=>row.id)]), [['Frame',['size']],['Doors',['hinge']],['Panels',[]]],
    'every part keeps its place, with or without choices of its own');
});

test('a combined build keeps every part\'s choices in the top strip until the overview draws a section for each part', () => {
  const frame={label:'Frame'}, doors={label:'Doors'};
  const split={shared:[{id:'material'}], parts:[{part:frame, rows:[{id:'size'}]}, {part:doors, rows:[]}]};
  assert.deepEqual(choiceStripGroups(split, false)?.map(({label, rows})=>[label, rows.map(row=>row.id)]), [['Whole build',['material']],['Frame',['size']]],
    'before the stages can show (not configured, not resolved, withheld or unwritten) the strip names each part over its own choices');
  assert.equal(choiceStripGroups(split, true), null, 'once each part has its section the strip keeps only the shared choices');
  assert.deepEqual(choiceStripGroups({shared:[], parts:[{part:frame, rows:[]}]}, false), [], 'a part with no choices leaves no empty group');
});
