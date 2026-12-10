import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at } from './checked.js';
import {
  applyCodeFieldLetters,
  axisValueLabel,
  buildConfigAllowed,
  buildConfigKey,
  buildConfigLabel,
  buildConfigState,
  buildOverrideToken,
  buildOverrideTokenMatches,
  canonicalBuildConfig,
  clearStepBuildGate,
  codeFieldsOf,
  codeHeadLength,
  codePositions,
  configCode,
  configurableMatrix,
  fieldInBuild,
  fieldOnTab,
  fieldTab,
  isIncludeField,
  matrixBuildConfigs,
  occurrenceRelevantAxes,
  optionExclusions,
  parseConfigCode,
  projectOccurrenceBuildLanes,
  resolveAxisValue,
  resolveBuildConfig,
  selectBuildOverrideToken,
  SINGLE_BUILD_CODE,
  setStepOptionEnabled,
  stepBuildSummary,
  stepMatchesConfig,
  stepOptionValues,
  tabIncludeField,
} from './build-lanes.js';

const eq=(actual:unknown, expected:unknown, msg:string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

const matrix: import('./build-lanes.js').BuildMatrix={
  axes:[
    {id:'size',label:'Size',values:[{code:'100',label:'100W'},{code:'500',label:'500W'}]},
    {id:'mount',label:'Mount',values:[{code:'panel',label:'Panel'},{code:'extrusion',label:'Extrusion'}]},
  ],
  rows:[
    {kind:'option',optAxis:'size',optCode:'500',cells:{mount:{extrusion:'out'}}},
  ],
};

test('logical build configs, keys and labels',()=>{
  eq(buildConfigAllowed(matrix,{size:'500',mount:'extrusion'}),false,'excluded configuration is invalid');
  eq(matrixBuildConfigs(matrix).length,3,'enumerates only valid logical builds');
  eq(buildConfigKey(matrix,{size:'100',mount:'panel'}),'100|panel','stable config key follows matrix axes');
  eq(buildConfigLabel(matrix,{size:'100',mount:'panel'}),'100W · Panel','human label follows matrix axes');
  eq(buildOverrideToken(matrix,{size:'100',mount:'panel'}),'build:100|panel','override token is namespaced');
});

test('occurrence build lanes',()=>{
  const occurrenceMatrix={
    axes:[
      {id:'drive',label:'Drive',values:[{code:'2',label:'2WD'},{code:'A',label:'AWD'}]},
      {id:'finish',label:'Finish',values:[{code:'FT',label:'Full travel'},{code:'NP',label:'No protrusion'}]},
      {id:'endstop',label:'Endstop',values:[{code:'switch',label:'Switch'},{code:'sensorless',label:'Sensorless'}]},
    ],
    rows:[
      {id:'two-wheel',kind:'assembly',occurrences:['shared-screw'],cells:{drive:{'2':'need'},finish:{FT:'need'}}},
      {id:'all-wheel',kind:'assembly',occurrences:['shared-screw'],cells:{drive:{A:'need'},finish:{NP:'need'}}},
    ],
  };
  eq(occurrenceRelevantAxes(occurrenceMatrix,'shared-screw'),['drive','finish'],'occurrence dependencies come from the matrix rows that actually contain it');
  const occurrenceConfigs=[
    {drive:'2',finish:'FT',endstop:'switch'},
    {drive:'2',finish:'FT',endstop:'sensorless'},
    {drive:'A',finish:'NP',endstop:'switch'},
    {drive:'A',finish:'NP',endstop:'sensorless'},
  ];
  const occurrenceLanes=projectOccurrenceBuildLanes(occurrenceMatrix,occurrenceConfigs,occurrenceRelevantAxes(occurrenceMatrix,'shared-screw'));
  eq(occurrenceLanes.length,2,'irrelevant configuration axes do not multiply occurrence override lanes');
  eq(occurrenceLanes.map(lane=>lane.label),['2WD · Full travel','AWD · No protrusion'],'lane labels contain only occurrence-relevant differences');
  eq(at(occurrenceLanes,0).token,'build:2|FT|','projected lane tokens preserve omitted axes as wildcards');
  eq(selectBuildOverrideToken(occurrenceMatrix,{drive:'2',finish:'FT',endstop:'sensorless'},occurrenceLanes.map(lane=>lane.token)),'build:2|FT|','projected override matches every full build in its occurrence path');
  eq(projectOccurrenceBuildLanes(occurrenceMatrix,occurrenceConfigs,['drive','finish','endstop']).length,4,'a genuinely relevant varying axis remains independently authorable');
});

test('inactive dependent fields',()=>{
  const dependentMatrix={
    axes:[
      {id:'shape',label:'Shape',values:[{code:'round',label:'Round',default:true},{code:'square',label:'Square'}]},
      {id:'layout',label:'Layout',values:[{code:'compact',label:'Compact',default:true},{code:'wide',label:'Wide'}]},
      {id:'joint',label:'Joint',values:[{code:'fixed',label:'Fixed',default:true},{code:'hinged',label:'Hinged'}]},
      {id:'cover',label:'Cover',values:[{code:'open',label:'Open',default:true},{code:'closed',label:'Closed'}]},
    ],
    rows:[
      {kind:'option',optAxis:'shape',optCode:'square',cells:{joint:{fixed:'out',hinged:'out'}}},
      {kind:'option',optAxis:'layout',optCode:'compact',cells:{cover:{open:'out',closed:'out'}}},
    ],
  };
  eq(buildConfigAllowed(dependentMatrix,{shape:'square',layout:'compact',joint:'hinged',cover:'closed'}),true,'fully ruled-out dependent fields are inactive, not invalid');
  eq(matrixBuildConfigs(dependentMatrix).length,9,'inactive fields collapse to one canonical logical lane');
  eq(canonicalBuildConfig(dependentMatrix,{shape:'square',layout:'compact',joint:'hinged',cover:'closed'}),{shape:'square',layout:'compact',joint:'fixed',cover:'open'},'inactive fields retain deterministic defaults for internal row selection');
  eq(buildConfigKey(dependentMatrix,{shape:'square',layout:'wide',joint:'hinged',cover:'closed'}),'square|wide|fixed|closed','inactive field keys use their canonical default');
  eq(buildConfigKey(dependentMatrix,{shape:'square',layout:'wide',joint:'fixed',cover:'closed'}),'square|wide|fixed|closed','stale hidden values collapse to the same logical build identity');
  eq(buildConfigLabel(dependentMatrix,{shape:'square',layout:'wide',joint:'hinged',cover:'closed'}),'Square · Wide · Closed','inactive fields are omitted from logical build labels');
  eq(buildConfigLabel(dependentMatrix,{shape:'round',layout:'compact',joint:'hinged',cover:'closed'}),'Round · Compact · Hinged','all-out dependencies are omitted without project-specific logic');
});

test('step option gate',()=>{
  const step: Parameters<typeof setStepOptionEnabled>[0]={};
  eq(stepOptionValues(step,matrix,'size'),['100','500'],'ungated axis exposes every option');
  eq(setStepOptionEnabled(step,matrix,'size','500',false),true,'can narrow a step');
  eq(step.when,{options:{size:'100'}},'single remaining option uses compact schema');
  eq(stepMatchesConfig(step,{size:'100',mount:'panel'}),true,'narrowed step matches selected build');
  eq(stepMatchesConfig(step,{size:'500',mount:'panel'}),false,'narrowed step rejects other build');
  eq(stepBuildSummary(step,matrix),'100W','summary uses human option labels');
  eq(setStepOptionEnabled(step,matrix,'size','100',false),false,'cannot disable the last option on an axis');
  eq(setStepOptionEnabled(step,matrix,'size','500',true),true,'re-enabling every option clears the axis gate');
  eq(step.when,undefined,'all options restores native shared behavior');
  step.when={options:{size:'100',mount:['panel','extrusion']}};
  eq(stepBuildSummary(step,matrix),'100W · Panel / Extrusion','multi-option summary is explicit');
  eq(clearStepBuildGate(step),true,'gate can be removed');
  eq(step.when,undefined,'clearing restores all builds');
});

test('resolveBuildConfig',()=>{
  // resolveBuildConfig: the one resolver every configuration entry goes through.
  const treeMatrix={
    axes:[
      {id:'size',label:'Size',values:[{code:'100',label:'100W'},{code:'500',label:'500W'}]},
      {id:'mount',label:'Mount',values:[{code:'panel'},{code:'extrusion'},{code:'fixed'},{code:'flying'}]},
    ],
    rows:[
      {kind:'option',optAxis:'size',optCode:'100',cells:{mount:{fixed:'out',flying:'out'}}},
      {kind:'option',optAxis:'size',optCode:'500',cells:{mount:{extrusion:'out'}}},
    ],
  };
  const offered={size:'100',mount:'panel'};
  eq(resolveBuildConfig(treeMatrix,offered),offered,'an offered configuration comes back unchanged');
  eq(resolveBuildConfig(treeMatrix,{size:'100',mount:'fixed'}),{size:'100',mount:'panel'},'a ruled-out value moves to the nearest surviving one');
  eq(resolveBuildConfig(treeMatrix,{size:'100',mount:'fixed'},'mount'),{size:'500',mount:'fixed'},'a sticky pick stays and the choice that ruled it out moves');
  eq(resolveBuildConfig(treeMatrix,{size:'500',mount:'extrusion'},'mount'),{size:'100',mount:'extrusion'},'sticky: Extrusion is only offered under 100W');
  eq(resolveBuildConfig(treeMatrix,{size:'500',mount:'extrusion'},'size'),{size:'500',mount:'panel'},'sticky Size: the ruled-out mount moves instead');
  const input={size:'100',mount:'fixed'};
  resolveBuildConfig(treeMatrix,input,'mount');
  eq(input,{size:'100',mount:'fixed'},'resolving does not mutate its input');
  const noRoom={
    axes:[
      {id:'a',values:[{code:'a1'},{code:'a2'}]},
      {id:'b',values:[{code:'b1'},{code:'b2'}]},
    ],
    rows:[
      {kind:'option',optAxis:'a',optCode:'a1',cells:{b:{b2:'out'}}},
      {kind:'option',optAxis:'a',optCode:'a2',cells:{b:{b2:'out'}}},
    ],
  };
  eq(resolveBuildConfig(noRoom,{a:'a1',b:'b2'},'b'),{a:'a1',b:'b1'},'a sticky pick no other choice can make room for resolves like any ruled-out value');
  eq(buildConfigAllowed(noRoom,resolveBuildConfig(noRoom,{a:'a1',b:'b2'},'b')),true,'and lands on an offered build');
});

test('inclusion fields are recognized without tab.include and never flipped by a Configure pick',()=>{
  const combined: import('./build-lanes.js').BuildMatrix={
    tabs:[
      {id:'gantry',label:'Gantry',include:'with_gantry'},
      {id:'mod',label:'Mod'},
      {id:'extra',label:'Extra'},
    ],
    axes:[
      {id:'with_gantry',tab:'gantry',values:[{code:'Y',default:true},{code:'N'}]},
      {id:'drive',tab:'gantry',values:[{code:'2',label:'2WD'},{code:'A',label:'AWD'}]},
      {id:'with_mod',tab:'mod',values:[{code:'Y',default:true},{code:'N'}]},
      {id:'mod_style',tab:'mod',values:[{code:'S',label:'Standard'},{code:'H',label:'Handled'}]},
      {id:'with_extra_mod',tab:'extra',values:[{code:'Y',default:true},{code:'N'}]},
      {id:'extra_finish',tab:'extra',values:[{code:'B',label:'Black'},{code:'S',label:'Silver'}]},
    ],
    rows:[
      {kind:'option',optAxis:'with_mod',optCode:'Y',cells:{drive:{'2':'out'}}},
    ],
  };
  assert.equal(isIncludeField(combined,'with_gantry'),true);
  assert.equal(isIncludeField(combined,'with_mod'),true);
  assert.equal(isIncludeField(combined,'with_extra_mod'),true);
  assert.equal(isIncludeField(combined,'drive'),false);
  assert.equal(tabIncludeField(combined,combined.tabs?.[0]),'with_gantry');
  assert.equal(tabIncludeField(combined,combined.tabs?.[1]),'with_mod');
  assert.equal(tabIncludeField(combined,combined.tabs?.[2]),'with_extra_mod');
  const allOn={with_gantry:'Y',drive:'A',with_mod:'Y',mod_style:'H',with_extra_mod:'Y',extra_finish:'B'};
  assert.equal(fieldInBuild(combined,{id:'with_mod',tab:'mod'},allOn),false,'an inclusion field is never a build choice');
  assert.equal(fieldInBuild(combined,{id:'mod_style',tab:'mod'},allOn),true);
  assert.equal(fieldInBuild(combined,{id:'mod_style',tab:'mod'},{...allOn,with_mod:'N'}),false,'a mod page without tab.include still hides its fields when with_mod is N');
  assert.equal(fieldInBuild(combined,{id:'extra_finish',tab:'extra'},{...allOn,with_extra_mod:'N'}),false,'a mod page whose inclusion field sits on the tab still hides when N');
  assert.equal(buildConfigLabel(combined,allOn),'AWD · Handled · Black','build labels omit inclusion fields');
  assert.equal(buildConfigLabel(combined,{...allOn,with_mod:'N',with_extra_mod:'N'}),'AWD','build labels omit choices on excluded pages');
  const stickyPick=resolveBuildConfig(combined,{...allOn,drive:'2'},'drive');
  assert.equal(stickyPick.with_mod,'Y','a Configure pick never removes an included project from the build');
  assert.equal(stickyPick.drive,'A','the ruled-out Configure choice yields instead of changing project inclusion');
});

test('configCode, parseConfigCode, composite codeFields and codeOrder round-trip case-insensitively',()=>{
  const composite: import('./build-lanes.js').BuildMatrix={
    axes:[
      {id:'material',values:[{code:'M',label:'Milled'},{code:'P',label:'Printed'}]},
      {id:'protrusion',codeFields:['front','rear'],values:[
        {code:'FT_FT',label:'Both FT',codeParts:['FT','FT']},
        {code:'FT_NP',label:'Front FT Rear NP',codeParts:['FT','NP']},
        {code:'NP_NP',label:'Both NP',codeParts:['NP','NP']}
      ]},
      {id:'endstop',values:[{code:'Y'},{code:'N'}]}
    ],
    codeOrder:['rear','material','ghost','front','rear']
  };
  assert.deepEqual(codeFieldsOf(composite.axes?.[1]), ['front','rear']);
  assert.deepEqual(codeFieldsOf({id:'x',values:[],codeFields:['','a']}), ['a']);
  assert.deepEqual(codePositions(composite), ['rear','material','front','endstop'],'codeOrder pins known positions once and appends unlisted axes');

  const cfg={material:'M',protrusion:'FT_NP',endstop:'Y'};
  assert.equal(configCode(composite,cfg), 'NP-M-FT-Y');
  assert.deepEqual(parseConfigCode(composite,'NP-M-FT-Y'), cfg);
  assert.deepEqual(parseConfigCode(composite,'np-m-ft-y'), cfg,'lowercase codes resolve composite axes case-insensitively');
  assert.equal(parseConfigCode(composite,'NP-M'), null,'short codes are refused');
  assert.equal(parseConfigCode({axes:[]},'M'), null);
  assert.equal(configCode({axes:[]},{}), SINGLE_BUILD_CODE,'a matrix with no axes names its one build');
  assert.equal(configCode({},{}), SINGLE_BUILD_CODE,'a matrix that lists no axes is the same one build');
  assert.equal(configCode(null,{}), '','no matrix names no build');
  assert.deepEqual(parseConfigCode({axes:[]},SINGLE_BUILD_CODE), {},'the one build reads back as no options');
  assert.deepEqual(parseConfigCode({axes:[]},'all-250'), {},'the one build is read case-insensitively and ahead of its sizes');
  assert.equal(parseConfigCode({axes:[]},''), null,'an empty code names nothing');
  assert.equal(parseConfigCode(null,SINGLE_BUILD_CODE), null,'no matrix reads no build');
  assert.equal(parseConfigCode(composite,SINGLE_BUILD_CODE), null,'a matrix with options does not read the one-build code');
  assert.equal(codeHeadLength({axes:[]}), 1);
  assert.equal(codeHeadLength(composite), 4);
  assert.equal(codeHeadLength(null), 0);
  assert.equal(configCode(composite,{material:'M',protrusion:'UNKNOWN',endstop:'Y'}), '','unknown composite value yields empty code');
  assert.equal(configCode(composite,{material:'M',protrusion:'FT_NP'}), '','missing required axis yields empty code');
  assert.equal(configCode({axes:[{id:'x',values:[{code:'a'}]}]},{x:'raw'}), 'RAW','unknown single-position value falls back to uppercase raw string');

  const patched={material:'M',protrusion:'FT_FT',endstop:'Y'};
  applyCodeFieldLetters(composite,patched,{rear:'NP'});
  assert.equal(patched.protrusion, 'FT_NP','applyCodeFieldLetters preserves untouched positions from current value');
  assert.equal(canonicalBuildConfig(composite,{material:'M',front:'NP',rear:'NP',endstop:'Y'}).protrusion, 'NP_NP','canonicalBuildConfig resolves composite axis from letter fields');

  const constrained: import('./build-lanes.js').BuildMatrix={
    ...composite,
    rows:[{kind:'option',optAxis:'material',optCode:'P',cells:{protrusion:{NP_NP:'out'}}}]
  };
  assert.equal(resolveAxisValue(constrained,{material:'P',protrusion:'FT_NP'},constrained.axes?.[1],{front:'NP',rear:'NP'}), 'FT_NP','non-varying front position is ignored when matching live rear letter');
  assert.equal(resolveAxisValue(constrained,{material:'M',protrusion:'FT_NP'},constrained.axes?.[1],{front:'FT'}), 'FT_NP','current value is kept when multiple choices match');
  assert.equal(resolveAxisValue(constrained,{material:'M'},constrained.axes?.[1],{front:'ZZ',rear:'ZZ'}), 'FT_FT','unmatched letters fall back to first allowed value');
  assert.equal(resolveAxisValue(constrained,{},null,{}), null);
});

test('custom tab includes, multi-tab field resolution, fieldOnTab and labelsWhen',()=>{
  const tabbed: import('./build-lanes.js').BuildMatrix={
    tabs:[
      {id:'base',label:'Base',include:'enable_base'},
      {id:'derived',label:'Derived'},
      {id:'named',label:'Named'}
    ],
    axes:[
      {id:'enable_base',values:[{code:'Y'},{code:'N'}]},
      {id:'with_derived',values:[{code:'Y'},{code:'N'}]},
      {id:'with_custom_named',tab:'named',values:[{code:'Y'},{code:'N'}]},
      {id:'style',values:[{code:'a',label:'Alpha'},{code:'b'}],labelsWhen:{enable_base:{Y:{a:'Alpha Base'}}}}
    ]
  };
  assert.equal(isIncludeField(tabbed,'enable_base'), true,'custom tab.include counts as an inclusion field');
  assert.equal(tabIncludeField(tabbed,tabbed.tabs?.[0]), 'enable_base');
  assert.equal(tabIncludeField(tabbed,tabbed.tabs?.[1]), 'with_derived','derived with_<tabId> works without axis.tab');
  assert.equal(tabIncludeField(tabbed,tabbed.tabs?.[2]), 'with_custom_named','tab-scoped with_* axis works as fallback');
  assert.equal(tabIncludeField(tabbed,null), undefined);

  assert.equal(fieldTab(tabbed,{tabs:['base','derived']},{enable_base:'N',with_derived:'Y'}), 'derived','multi-tab field moves to active tab when first is excluded');
  assert.equal(fieldTab(tabbed,{tabs:['base','derived']},{enable_base:'N',with_derived:'N'}), 'base','all excluded tabs fall back to first declared tab');
  assert.equal(fieldOnTab({tab:'base'},'base'), true);
  assert.equal(fieldOnTab({tab:'base'},'derived'), false);
  assert.equal(fieldOnTab({},'derived'), true,'un-tabbed field appears on any tab');

  const styleAxis=tabbed.axes?.[3];
  assert.equal(axisValueLabel(styleAxis,styleAxis?.values[0],{enable_base:'Y'}), 'Alpha Base','labelsWhen overrides label when condition matches');
  assert.equal(axisValueLabel(styleAxis,styleAxis?.values[0],{enable_base:'N'}), 'Alpha');
  assert.equal(axisValueLabel(styleAxis,styleAxis?.values[1],{enable_base:'Y'}), 'b','missing label falls back to value code');
  assert.equal(axisValueLabel(styleAxis,null,{}), '');
});

test('optionExclusions, conditional rules, sticky open-preference and composite preservation',()=>{
  const rules: import('./build-lanes.js').BuildMatrix={
    axes:[
      {id:'a',values:[{code:'a1'},{code:'a2'},{code:'a3'}]},
      {id:'b',values:[{code:'b1'},{code:'b2'}]},
      {id:'c',codeFields:['x','y'],values:[
        {code:'X1_Y1',codeParts:['X1','Y1']},
        {code:'X1_Y2',codeParts:['X1','Y2']},
        {code:'X2_Y2',codeParts:['X2','Y2']}
      ]}
    ],
    rows:[
      {kind:'option',optAxis:'a',optCode:'a1',cells:{b:{b1:'need',b2:'out'}}},
      {kind:'option',optAxis:'a',optCode:'a2',cells:{b:{b2:'out'}}},
      {kind:'option',optAxis:'b',optCode:'b2',cells:{a:{a2:'out'}}},
      {kind:'option',optAxis:'a',optCode:'a3',when:{b:['b1']},cells:{c:{X1_Y1:'out'}}},
      {kind:'option',optAxis:'b',optCode:'b1',cells:{c:{X1_Y1:'out'}}}
    ]
  };
  const explained: string[]=[];
  const ex1=optionExclusions(rules,{a:'a1',b:'b1',c:'X1_Y1'},(key,axis)=>explained.push(axis.id+':'+key));
  assert.equal(ex1.has('b|b1'), false,'non-out marks are not exclusions');
  assert.equal(ex1.has('b|b2'), true);
  assert.equal(ex1.has('c|X1_Y1'), true);
  assert.deepEqual(explained, ['a:b|b2','b:c|X1_Y1'],'explain reports each exclusion once');

  const exWhenOff=optionExclusions(rules,{a:'a3',b:'b2',c:'X1_Y1'});
  assert.equal(exWhenOff.has('c|X1_Y1'), false,'conditional option rule does not fire when its when clause is false');

  assert.equal(buildConfigState(rules,{a:'unknown',b:'b1',c:'X1_Y2'}).valid, false,'unknown option code makes build invalid');
  const stickyOpen=resolveBuildConfig(rules,{a:'a1',b:'b2',c:'X1_Y2'},'b');
  assert.equal(stickyOpen.a, 'a3','sticky resolution picks an open value over one excluded by the sticky choice');
  assert.equal(stickyOpen.b, 'b2');

  const keepLetter=resolveBuildConfig(rules,{a:'a3',b:'b1',c:'X1_Y1'});
  assert.equal(keepLetter.c, 'X1_Y2','composite fallback preserves non-conflicting codeFields letters');
  assert.deepEqual(resolveBuildConfig({axes:[]},{a:'x'}), {a:'x'});
});

test('override token specificity, tie-breaking, and step gate edge cases',()=>{
  const laneMatrix: import('./build-lanes.js').BuildMatrix={
    axes:[
      {id:'a',label:'A',values:[{code:'1',label:'One'},{code:'2',label:'Two'}]},
      {id:'b',label:'B',values:[{code:'x',label:'Ex'},{code:'y',label:'Why'}]}
    ],
    rows:[{id:'r',kind:'subassembly',occurrences:['p1'],cells:{a:{'2':'out'}}}]
  };
  assert.deepEqual(occurrenceRelevantAxes(laneMatrix,'p1'), ['a'],'out marks make an axis occurrence-relevant');
  assert.deepEqual(occurrenceRelevantAxes(laneMatrix,'  '), []);
  assert.deepEqual(projectOccurrenceBuildLanes(laneMatrix,[],['a']), []);
  const singleLane=projectOccurrenceBuildLanes(laneMatrix,[{a:'1',b:'x'},{a:'1',b:'y'}],['a']);
  assert.deepEqual(singleLane.map(l=>[l.label,l.token]), [['All builds',null]]);

  assert.equal(buildOverrideTokenMatches(laneMatrix,'not-a-token',{a:'1',b:'x'}), false);
  assert.equal(buildOverrideToken(laneMatrix,'1|x'), 'build:1|x');
  assert.equal(selectBuildOverrideToken(laneMatrix,{a:'1',b:'x'},['not-a-token','build:1|','build:1|x']), 'build:1|x','higher specificity wins');
  assert.equal(selectBuildOverrideToken(laneMatrix,{a:'1',b:'x'},['build:|x','build:1|']), 'build:1|','equal specificity breaks ties lexicographically');

  assert.equal(stepMatchesConfig({}, {a:'1'}), true);
  assert.equal(stepMatchesConfig({when:{options:{a:['1','2']}}}, {a:'2'}), true);
  assert.equal(stepMatchesConfig({when:{options:{a:'1'}}}, {b:'x'}), false,'missing axis fails step gate');
  assert.deepEqual(stepOptionValues({},laneMatrix,'missing'), []);
  assert.equal(setStepOptionEnabled({},laneMatrix,'missing','1',false), false);
  assert.equal(setStepOptionEnabled({},laneMatrix,'a','bad',false), false);
  assert.equal(setStepOptionEnabled(null,laneMatrix,'a','1',false), false);
  assert.equal(clearStepBuildGate({}), false);
  assert.equal(stepBuildSummary({},laneMatrix), 'All builds');
  assert.equal(stepBuildSummary({when:{options:{extra:['p','q']}}},laneMatrix), 'p / q','unlisted gate axes still appear in summary');
  assert.equal(configurableMatrix(null), false);
  assert.equal(configurableMatrix({axes:[]}), false);
  assert.equal(configurableMatrix({axes:[],dimensions:[{id:'x',min:200,max:400,step:10,default:300}]}), true);
  assert.equal(configurableMatrix(laneMatrix), true);
});
