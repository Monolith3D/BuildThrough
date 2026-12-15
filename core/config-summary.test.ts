import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configChoiceRows, meaningfulConfigValue } from './config-summary.js';

const matrix={
  axes:[
    {id:'frame',label:'Frame',values:[{code:'printed',label:'Printed'}]},
    {id:'drive',label:'Drive',values:[{code:'2wd',label:'2WD'}]},
    {id:'spares',label:'Spares',values:[{code:'0',label:'0'}]},
    {id:'frame_copy',label:'Frame',values:[{code:'printed',label:'Printed'}]}
  ],
  rows:[]
};

test('config summary keeps only meaningful choices',()=>{
  assert.equal(meaningfulConfigValue('0'),false);
  assert.equal(meaningfulConfigValue('0.0'),false);
  assert.equal(meaningfulConfigValue('2WD'),true);
  assert.deepEqual(configChoiceRows(matrix,{frame:'printed',drive:'2wd',spares:'0',frame_copy:'printed'}),[
    {id:'frame',label:'Frame',value:'Printed'},
    {id:'drive',label:'Drive',value:'2WD'}
  ]);
});

test('a part left out of the build has no choices in its summary, and its switch is not one', () => {
  const tree = {
    axes: [
      { id: 'with_frame', label: 'Frame', tab: 'frame', values: [{ code: 'Y' }, { code: 'N' }] },
      { id: 'vertical', label: 'Vertical profile', tab: 'frame', values: [{ code: '20', label: '2020' }, { code: '44', label: '4040' }] },
      { id: 'drive', label: 'Drive', tab: 'gantry', values: [{ code: '2', label: '2WD' }, { code: 'A', label: 'AWD' }] },
      { id: 'with_mod', label: 'Mod', tab: 'mod', values: [{ code: 'Y', label: 'Included' }, { code: 'N', label: 'Not included' }] },
      { id: 'mod_style', label: 'Style', tab: 'mod', values: [{ code: 'S', label: 'Standard' }] },
    ],
    rows: [],
    tabs: [{ id: 'gantry', label: 'Gantry' }, { id: 'frame', label: 'Frame', include: 'with_frame' }, { id: 'mod', label: 'Mod' }],
  };
  const ids = (config: Record<string, string>) => configChoiceRows(tree as never, config).map(row => row.id);
  assert.deepEqual(ids({ with_frame: 'Y', vertical: '20', drive: 'A', with_mod: 'Y', mod_style: 'S' }), ['vertical', 'drive', 'mod_style']);
  assert.deepEqual(ids({ with_frame: 'N', vertical: '20', drive: 'A', with_mod: 'N', mod_style: 'S' }), ['drive']);
});

test('size-keyed fields stay out of configChoiceRows because the dimensions carry them', () => {
  const tree = {
    axes: [
      { id: 'family', label: 'Platform', values: [{ code: 'P1', label: 'Platform A' }] },
      { id: 'size', label: 'Size', fromDimensions: ['bx', 'by'], values: [{ code: '300X300', label: '300 x 300' }] },
    ],
    rows: [],
  };
  assert.deepEqual(configChoiceRows(tree, { family: 'P1', size: '300X300' }), [{ id: 'family', label: 'Platform', value: 'Platform A' }]);
});
