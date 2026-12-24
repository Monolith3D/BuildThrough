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
