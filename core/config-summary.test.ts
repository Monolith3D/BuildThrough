import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configChoiceRows, meaningfulConfigValue } from './config-summary.js';

const matrix={
  axes:[
    {id:'shell',label:'Shell',values:[{code:'printed',label:'Printed'}]},
    {id:'mode',label:'Mode',values:[{code:'single',label:'Single'}]},
    {id:'spares',label:'Spares',values:[{code:'0',label:'0'}]},
    {id:'shell_copy',label:'Shell',values:[{code:'printed',label:'Printed'}]}
  ],
  rows:[]
};

test('config summary keeps only meaningful choices',()=>{
  assert.equal(meaningfulConfigValue('0'),false);
  assert.equal(meaningfulConfigValue('0.0'),false);
  assert.equal(meaningfulConfigValue('Single'),true);
  assert.deepEqual(configChoiceRows(matrix,{shell:'printed',mode:'single',spares:'0',shell_copy:'printed'}),[
    {id:'shell',label:'Shell',value:'Printed'},
    {id:'mode',label:'Mode',value:'Single'}
  ]);
});

test('a part left out of the build has no choices in its summary, and its switch is not one', () => {
  const tree = {
    axes: [
      { id: 'with_base', label: 'Base', tab: 'base', values: [{ code: 'Y' }, { code: 'N' }] },
      { id: 'vertical', label: 'Vertical profile', tab: 'base', values: [{ code: '20', label: '2020' }, { code: '44', label: '4040' }] },
      { id: 'mode', label: 'Mode', tab: 'core', values: [{ code: 'S', label: 'Single' }, { code: 'D', label: 'Dual' }] },
      { id: 'with_addon', label: 'Addon', tab: 'addon', values: [{ code: 'Y', label: 'Included' }, { code: 'N', label: 'Not included' }] },
      { id: 'addon_style', label: 'Style', tab: 'addon', values: [{ code: 'S', label: 'Standard' }] },
    ],
    rows: [],
    tabs: [{ id: 'core', label: 'Core' }, { id: 'base', label: 'Base', include: 'with_base' }, { id: 'addon', label: 'Addon' }],
  };
  const ids = (config: Record<string, string>) => configChoiceRows(tree as never, config).map(row => row.id);
  assert.deepEqual(ids({ with_base: 'Y', vertical: '20', mode: 'D', with_addon: 'Y', addon_style: 'S' }), ['vertical', 'mode', 'addon_style']);
  assert.deepEqual(ids({ with_base: 'N', vertical: '20', mode: 'D', with_addon: 'N', addon_style: 'S' }), ['mode']);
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
