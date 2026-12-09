import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateAuthoredCopy,validateCopy,validateCopyString} from '../../server/joins/copy.ts';
const context={configurationWords:['2','6','12'],dimensionValues:[250,300]};
const issues=(text:string)=>validateCopyString(text,{path:'title'},context);
for(const text of ['Loosen 2 M5s','Slide the bracket 6 mm','Retighten 12 screws'])test('physical quantity remains an instruction: '+text,()=>assert.deepEqual(issues(text),[]));
test('ordinary counts pass through authored batches and compiled instructions',()=>{const titles=['Loosen 2 M5s','Slide the bracket 6 mm'],ops=titles.map((title,i)=>({op:'set-text',id:String(i),title}));assert.deepEqual(validateAuthoredCopy({op:'batch',ops},context),[]);const doc={seq:{steps:titles.map((title,i)=>({key:String(i),title,stageId:'work'})),groups:[],stageTimelines:{},stageOrder:['work']}};assert.equal(validateCopy(doc,context).filter(p=>p.rule==='CONFIGURATION_CODE').length,0);});
for(const text of ['Use build 2','Use configuration 6','Choose the 12 option','2','2-M-6'])test('explicit numeric configuration stays refused: '+text,()=>assert.ok(issues(text).some(p=>p.rule==='CONFIGURATION_CODE')));
test('quantity handling does not waive build dimensions or unambiguous configuration codes',()=>{assert.ok(issues('Fit the 300 frame').some(p=>p.rule==='BUILD_DIMENSION'));assert.ok(validateCopyString('Fit the FAMILY9 side',{path:'title'},{configurationWords:['FAMILY9']}).some(p=>p.rule==='CONFIGURATION_CODE'));});
