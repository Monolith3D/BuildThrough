import { test } from 'node:test';
import assert from 'node:assert/strict';

// core/util.ts reaches three through core/constants.ts; the numbers themselves
// never touch it, so the checkout's own copy stands in for the package.

globalThis.location=({search:'', pathname:'/builder.html'}) as unknown as Location;

const { CONFIGURATION_STATE, setConfiguration }=await import('./state-configuration.ts');
const { setMatrix }=await import('./state-matrix.ts');
const { configCode, parseConfigCode, resolveBuildConfig, singleBuildMatrix, sizeKeyed, unstoredSizeKey }=await import('./build-lanes.ts');
const { applySizeKeys, clampDimension, configurableMatrix, dimensionApplies, dimensionCode, dimensionTail, dimensionValues, effectiveDimension, effectiveDimensionValues, matrixDimensions, offeredDimensions, parseDimensionCode, setDimensionSurfaceGate, stepDimension, unstoredSizeText }=await import('./dimensions.ts');
const { cfgCode }=await import('./util.ts');
const { applyCfgCode, cfgCodeHonoured }=await import('./config-resolve.ts');
const { combineMatrices }=await import('./pairs.ts');
const { at, must }=await import('./checked.ts');

// Two fields and four numeric dimensions. The letters are the part people have
// saved and shared, so every assertion below checks that they do not move.
const axes=[
  {id:'mode', values:[{code:'A'},{code:'B'}]},
  {id:'latch', values:[{code:'Y'},{code:'N'}]}
];
const dimensions=[
  {id:'span_x', label:'Span X', unit:'mm', min:150, max:1000, step:50, default:350},
  {id:'span_y', label:'Span Y', unit:'mm', min:150, max:1000, step:50, default:350},
  {id:'span_z', label:'Span Z', unit:'mm', min:150, max:1000, step:50, default:250},
  {id:'riser_z', label:'Riser', unit:'mm', min:0, max:300, step:50, default:0}
];
const plain={axes, rows:[], sections:[], version:1};
const sized={...plain, dimensions};
const config={mode:'A', latch:'Y'};

// ── the declaration ─────────────────────────────────────────────────────────
test('the declaration', () => {
  assert.deepEqual(matrixDimensions(plain), [], 'a tree that declares no numbers has none');
  assert.deepEqual(matrixDimensions(null), [], 'no tree at all has none either');
  assert.equal(matrixDimensions(sized).length, 4);
});

test('a gated size belongs to the project that declares it, whichever guide a combined build opens', () => {
  const gated={...sized, dimensions:[{...at(dimensions,0), surface:'builder.size'}]};
  setDimensionSurfaceGate({available:(_, project)=>project==='carrier', offered:(_, project)=>project==='carrier'});
  try {
    for (const guide of ['carrier','module']) {
      const combined=combineMatrices([{id:'carrier',label:'Carrier',matrix:gated},{id:'module',label:'Module',matrix:{...plain,axes:[{id:'opt',values:[{code:'O'}]}]}}],[{projects:['carrier','module'],rows:[]}],guide);
      assert.deepEqual(matrixDimensions(combined).map(d=>d.id),['span_x'],guide);
      assert.deepEqual(offeredDimensions(combined).map(d=>d.id),['span_x'],guide);
    }
    assert.deepEqual(matrixDimensions(gated),[],'a single project still answers to its own gate');
    assert.deepEqual(matrixDimensions(gated,'carrier').map(d=>d.id),['span_x']);
  } finally { setDimensionSurfaceGate(null); }
});

// ── clamping: rounded to whole millimetres, held inside the range, never snapped ──
const x=at(dimensions,0);

test('clamping: rounded to whole millimetres, held inside the range, never snapped', () => {
  assert.equal(clampDimension(x, 337), 337, 'a custom value between two steps is a legal build');
  assert.equal(clampDimension(x, 337.4), 337, 'a fraction of a millimetre rounds away');
  assert.equal(clampDimension(x, '  420 '), 420, 'a typed value arrives as text');
  assert.equal(clampDimension(x, 5), 150, 'below the range clamps to min');
  assert.equal(clampDimension(x, 99999), 1000, 'above the range clamps to max');
  assert.equal(clampDimension(x, 'wide'), 350, 'text that is not a number is the default');
  assert.equal(clampDimension(x, ''), 350, 'an emptied box is the default');
  assert.equal(clampDimension(x, null), 350, 'nothing at all is the default');
});

// ── stepping: onto the grid, then by whole steps, then stopped by the range ──
test('stepping: onto the grid, then by whole steps, then stopped by the range', () => {
  assert.equal(stepDimension(x, 337, 1), 350, 'up from off the grid lands on it');
  assert.equal(stepDimension(x, 337, -1), 300, 'down from off the grid lands on it');
  assert.equal(stepDimension(x, 350, 1), 400, 'up from on the grid is a whole step');
  assert.equal(stepDimension(x, 350, -1), 300, 'down from on the grid is a whole step');
  assert.equal(stepDimension(x, 1000, 1), 1000, 'the top of the range is the top');
  assert.equal(stepDimension(x, 150, -1), 150, 'the bottom of the range is the bottom');
  assert.equal(stepDimension(x, 170, -1), 150, 'a step that would leave the range stops at its end');
  assert.equal(stepDimension(x, 350, 0), 350, 'no direction is no move');
});

// ── every declared number resolved ──────────────────────────────────────────
test('every declared number resolved', () => {
  assert.deepEqual(dimensionValues(sized, {span_x:400}), {span_x:400, span_y:350, span_z:250, riser_z:0},
    'what is set is kept and what is not is the default');
  assert.deepEqual(dimensionValues(sized, null), {span_x:350, span_y:350, span_z:250, riser_z:0});
  assert.deepEqual(dimensionValues(plain, {span_x:400}), {}, 'a number the tree never declared is not a value');
});

// ── THE ADDRESS: the letters do not move for the numbers ────────────────────
test('the address: the letters do not move for the numbers', () => {
  assert.equal(configCode(plain, config), 'A-Y');
  assert.equal(configCode(sized, config), 'A-Y', 'declaring numbers does not respell a single letter');
  assert.equal(dimensionCode(plain, {span_x:400}), '', 'a tree without numbers has no tail');
  assert.equal(dimensionCode(sized, {span_x:400, span_z:300}), '400-350-300-0', 'the tail is the values in declaration order');
});

// ── round trip, and a code that predates the numbers ────────────────────────
const full='A-Y-400-350-300-0';

test('round trip, and a code that predates the numbers', () => {
  assert.equal(configCode(sized, config)+'-'+dimensionCode(sized, {span_x:400, span_z:300}), full);
  assert.deepEqual(dimensionTail(sized, full), ['400','350','300','0']);
  assert.deepEqual(parseDimensionCode(sized, dimensionTail(sized, full)), {span_x:400, span_y:350, span_z:300, riser_z:0},
    'the tail reads back exactly as it was written');
  assert.deepEqual(parseConfigCode(sized, full), config, 'the letters parse out of a code that carries a tail');
  assert.deepEqual(dimensionTail(sized, 'A-Y'), [], 'a code saved before the tree grew numbers has no tail');
  assert.deepEqual(parseDimensionCode(sized, dimensionTail(sized, 'A-Y')), {span_x:350, span_y:350, span_z:250, riser_z:0},
    'a missing tail is the defaults, so an old address still names a build');
  assert.deepEqual(parseDimensionCode(sized, ['420','wide']), {span_x:420, span_y:350, span_z:250, riser_z:0},
    'a tail part that is not a number is that one default, not a refusal');
  assert.deepEqual(parseDimensionCode(sized, ['5','99999']), {span_x:150, span_y:1000, span_z:250, riser_z:0},
    'a tail out of range is clamped rather than trusted');
  assert.deepEqual(dimensionTail(plain, 'A-Y-400'), [], 'a tree without numbers reads no tail out of a longer code');
});

// The address grammar already accepted digit segments, so the tail needs no
// loosening of it, and a code that carries one still reads back as one code
// with the stage and step after it.
test('the address grammar keeps the tail with the code', async () => {
  const { formatBuilderHash, isConfigCode, parseBuilderHash }=await import('./builder-route.ts');
  assert.equal(isConfigCode('A-B1-2-9-0-C-D-E1-E1-Y-Y'), true);
  assert.equal(isConfigCode('A-B1-2-9-0-C-D-E1-E1-Y-Y-350-350-250-0'), true, 'a code that carries numbers is still a code');
  const route=must(parseBuilderHash('#example/A-B1-2-9-0-C-D-E1-E1-Y-Y-350-350-250-0/stage-alpha/3'),'the parsed route');
  assert.equal(route.code, 'A-B1-2-9-0-C-D-E1-E1-Y-Y-350-350-250-0', 'the tail stays with the code, not with the stage');
  assert.equal(route.stage, 'stage-alpha');
  assert.equal(route.step, 3);
  assert.equal(formatBuilderHash(route), '#example/A-B1-2-9-0-C-D-E1-E1-Y-Y-350-350-250-0/stage-alpha/3');
});

// ── the live address the app writes and reads ───────────────────────────────
test('the live address the app writes and reads', () => {
  setMatrix('MAT', plain);
  setConfiguration('treeCfg', {...config});
  setConfiguration('cfgSize', null);
  assert.equal(cfgCode(), 'A-Y', 'a project with no declared numbers spells the code it always spelled');

  setMatrix('MAT', sized);
  setConfiguration('cfgSize', {span_x:400, span_z:300});
  assert.equal(cfgCode(), full, 'a project with declared numbers gains the tail');

  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', null);
  assert.equal(applyCfgCode(full), true);
  assert.deepEqual({...CONFIGURATION_STATE.treeCfg}, config, 'the letters land');
  assert.deepEqual({...must<Record<string,number>>(CONFIGURATION_STATE.cfgSize,'the applied size')}, {span_x:400, span_y:350, span_z:300, riser_z:0}, 'the numbers land');
  assert.equal(cfgCode(), full, 'and the code it spells back is the one it read');

  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', null);
  assert.equal(applyCfgCode('A-Y'), true, 'a code without a tail still parses');
  assert.deepEqual({...must<Record<string,number>>(CONFIGURATION_STATE.cfgSize,'the applied size')}, {span_x:350, span_y:350, span_z:250, riser_z:0}, 'and opens on the defaults');

  // A project that declares nothing keeps ST.cfgSize exactly as it found it: the
  // Builder starts it null and nothing here may invent rails for it.
  setMatrix('MAT', plain);
  setConfiguration('cfgSize', null);
  assert.equal(applyCfgCode('A-Y'), true);
  assert.equal(CONFIGURATION_STATE.cfgSize, null, 'a project with no declared numbers is handed none');
});

test('a project with no options and declared numbers keeps its sizes after ALL', () => {
  const single={axes:[], rows:[], sections:[], version:1, dimensions};
  assert.deepEqual(dimensionTail(single, 'ALL-400-350-300-0'), ['400','350','300','0'], 'ALL is the code, never the first size');
  assert.deepEqual(dimensionTail(single, 'ALL'), [], 'the bare code has no tail');
  setMatrix('MAT', single);
  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', {span_x:400, span_z:300});
  assert.equal(cfgCode(), 'ALL-400-350-300-0', 'the one build spells its code and its numbers');
  setConfiguration('cfgSize', null);
  assert.equal(applyCfgCode('ALL-400-350-300-0'), true);
  assert.deepEqual({...must<Record<string,number>>(CONFIGURATION_STATE.cfgSize,'the applied size')}, {span_x:400, span_y:350, span_z:300, riser_z:0}, 'the numbers land');
  assert.equal(applyCfgCode('A-Y-400-350-300-0'), false, 'a code naming options this project lacks is refused');
  setMatrix('MAT', plain); setConfiguration('cfgSize', null); setConfiguration('treeCfg', {});
});

// ── `when`: a number the choices made leave without meaning ─────────────────
// A conditional dimension only applies under matching choices. When it does not
// apply, the control is off, the BUILD uses the default, the held value is kept
// for the way back, and the address keeps the positional segment.
test('when: a number the choices made leave without meaning', () => {
  const gatedDimensions=dimensions.map(dimension=>dimension.id==='riser_z'?{...dimension, when:{mode:['A']}}:dimension);
  const gated={...plain, dimensions:gatedDimensions};
  const riser=at(gatedDimensions,3), held={span_x:400, riser_z:100};
  assert.equal(dimensionApplies(at(dimensions,3), {mode:'B'}), true, 'a number with no when always applies');
  assert.equal(dimensionApplies(riser, {mode:'A'}), true);
  assert.equal(dimensionApplies(riser, {mode:'B'}), false);
  assert.equal(dimensionApplies(riser, {}), true, 'a field not answered yet does not rule the number out');
  assert.equal(dimensionApplies(riser, null), true);
  assert.deepEqual(effectiveDimensionValues(gated, held, {mode:'A'}), {span_x:400, span_y:350, span_z:250, riser_z:100});
  assert.deepEqual(effectiveDimensionValues(gated, held, {mode:'B'}), {span_x:400, span_y:350, span_z:250, riser_z:0}, 'the build takes the default');
  assert.deepEqual(dimensionValues(gated, held).riser_z, 100, 'and the held value is kept for the way back');
  assert.equal(dimensionCode(gated, held, {mode:'A'}), '400-350-250-100');
  assert.equal(dimensionCode(gated, held, {mode:'B'}), '400-350-250-0', 'the segment stays and spells the default');
  assert.equal(dimensionCode(gated, held), '400-350-250-100', 'a caller that names no configuration gets the held values, as before');
  setMatrix('MAT', gated); setConfiguration('treeCfg', {mode:'B', latch:'Y'}); setConfiguration('cfgSize', {...held});
  assert.equal(cfgCode(), 'B-Y-400-350-250-0', 'the address of a build spells what the build is made with');
  setConfiguration('treeCfg', {mode:'A', latch:'Y'});
  assert.equal(cfgCode(), 'A-Y-400-350-250-100');
  setMatrix('MAT', plain); setConfiguration('cfgSize', null); setConfiguration('treeCfg', {});
});

test('conditional bounds tighten min, max, step, snap and fixed values without mutating stored size', () => {
  const boundedDims=[
    {id:'span_x', label:'Span X', unit:'mm', min:150, max:500, step:10, default:300, bounds:[{when:{latch:['Y']}, min:250, max:350, step:50, snap:true}]},
    {id:'riser_z', label:'Riser', unit:'mm', min:0, max:200, step:10, default:0, bounds:[{when:{latch:['Y']}, min:0, max:0}]},
  ];
  const bounded={...plain, dimensions:boundedDims};
  const sx=at(boundedDims,0), rz=at(boundedDims,1);
  assert.deepEqual(effectiveDimension(sx, {latch:'N'}), sx);
  assert.deepEqual(
    {min:effectiveDimension(sx, {latch:'Y'}).min, max:effectiveDimension(sx, {latch:'Y'}).max, step:effectiveDimension(sx, {latch:'Y'}).step, snap:effectiveDimension(sx, {latch:'Y'}).snap},
    {min:250, max:350, step:50, snap:true}
  );
  assert.equal(clampDimension(sx, 280, {latch:'N'}), 280);
  assert.equal(clampDimension(sx, 280, {latch:'Y'}), 300, 'snap rounds to the nearest bounded step');
  assert.equal(clampDimension(sx, 400, {latch:'Y'}), 350, 'clamps to the tightened max');
  assert.equal(clampDimension(sx, 200, {latch:'Y'}), 250, 'clamps to the tightened min');
  assert.equal(clampDimension(rz, 100, {latch:'Y'}), 0, 'min===max locks a dimension to its fixed value');
  assert.equal(stepDimension(sx, 250, 1, {latch:'Y'}), 300);
  assert.equal(stepDimension(sx, 350, 1, {latch:'Y'}), 350);
  assert.equal(stepDimension(sx, 300, -1, {latch:'Y'}), 250);
  assert.equal(stepDimension(rz, 0, 1, {latch:'Y'}), 0);
  const offGrid={id:'w', min:225, max:330, step:50, default:225, snap:true};
  assert.equal(effectiveDimension(offGrid).max, 325, 'snap trims max down to the highest reachable grid point');
  assert.equal(stepDimension(offGrid, 225, 1), 275);
  assert.equal(stepDimension(offGrid, 275, 1), 325);
  assert.equal(stepDimension(offGrid, 275, -1), 225, 'stepping back down from an off-zero min never stalls');
  const held={span_x:320, riser_z:100};
  assert.deepEqual(effectiveDimensionValues(bounded, held, {mode:'A', latch:'Y'}), {span_x:300, riser_z:0});
  assert.deepEqual(effectiveDimensionValues(bounded, held, {mode:'A', latch:'N'}), {span_x:320, riser_z:100});
  assert.equal(dimensionCode(bounded, held, {mode:'A', latch:'Y'}), '300-0');
  setMatrix('MAT', bounded);
  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', null);
  assert.equal(applyCfgCode('A-Y-320-100'), true);
  assert.deepEqual({...must<Record<string,number>>(CONFIGURATION_STATE.cfgSize,'bounded applied size')}, {span_x:300, riser_z:0});
  assert.equal(cfgCodeHonoured('A-Y-320-100'), false, 'off-step or out-of-bounds link sizes report as not honoured');
  assert.equal(cfgCodeHonoured('A-Y-300-0'), true, 'in-bounds snapped link sizes report as honoured');
  setMatrix('MAT', plain); setConfiguration('cfgSize', null); setConfiguration('treeCfg', {});
});

test('size-keyed axes derive their code from dimensions, stay out of the code head, and surface unstored sizes', () => {
  const tree={
    version:1,
    axes:[
      {id:'family', values:[{code:'P1', default:true},{code:'P2'}]},
      {id:'size', label:'Size', fromDimensions:['span_x','span_y','span_z'], values:[{code:'250X250X250'},{code:'300X300X300', default:true}]}
    ],
    dimensions:dimensions.slice(0,3),
    sections:[],
    rows:[]
  };
  assert.equal(sizeKeyed(at(tree.axes,1)), true);
  assert.equal(sizeKeyed(at(tree.axes,0)), false);
  assert.equal(configCode(tree, {family:'P1', size:'300X300X300'}), 'P1');
  assert.deepEqual(parseConfigCode(tree, 'P2-300-300-300'), {family:'P2'});
  assert.deepEqual(dimensionTail(tree, 'P2-300X300X300'), ['300','300','300'], 'legacy single-token size tail expands onto its dimensions');
  const onlyKeyed={...tree, axes:[at(tree.axes,1)]};
  assert.equal(singleBuildMatrix(onlyKeyed), true);
  assert.equal(configurableMatrix(onlyKeyed), true);
  const cfg:Record<string,string>={family:'P1', size:'300X300X300'};
  assert.equal(applySizeKeys(tree, cfg, {span_x:250, span_y:250, span_z:250}), true);
  assert.equal(cfg.size, '250X250X250');
  assert.equal(unstoredSizeKey(tree, cfg), null);
  assert.equal(applySizeKeys(tree, cfg, {span_x:320, span_y:320, span_z:320}), true);
  assert.equal(cfg.size, '320X320X320');
  assert.equal(unstoredSizeKey(tree, cfg)?.id, 'size');
  assert.equal(resolveBuildConfig(tree, cfg).size, '320X320X320', 'resolveBuildConfig preserves an unstored size key');
  assert.match(unstoredSizeText('Fixture', '320X320X320', ['250X250X250','300X300X300']), /320 × 320 × 320 mm.*250 × 250 × 250 mm/);
  setMatrix('MAT', tree);
  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', null);
  assert.equal(applyCfgCode('P1-250X250X250'), true);
  assert.equal(CONFIGURATION_STATE.treeCfg.size, '250X250X250');
  assert.equal(cfgCodeHonoured('P1-250X250X250'), true);
  setMatrix('MAT', plain); setConfiguration('cfgSize', null); setConfiguration('treeCfg', {});
});

test('Configure has something to choose only where its panel lists it', () => {
  const size={id:'x',min:200,max:400,step:10,default:300}, one={id:'build',values:[{code:'A'}]};
  for (const [matrix, expected, why] of [
    [null, false, 'no matrix'], [{axes:[]}, false, 'no options'], [{axes:[one],dimensions:[{...size,min:300,max:300}]}, false, 'one value and one size'],
    [{axes:[],dimensions:[size]}, true, 'a size with a range'], [{axes:[one,{id:'rail',values:[{code:'9'},{code:'12'}]}]}, true, 'a second value'],
    [{axes:[one,{id:'with_doors',values:[{code:'Y'},{code:'N'}]}]}, false, 'a part switch the panel does not list'],
    [{axes:[one],dimensions:[{...size,surface:'builder.configure-sizing'}]}, false, 'a size this site does not offer'],
  ] as const) assert.equal(configurableMatrix(matrix as unknown as Parameters<typeof configurableMatrix>[0]), expected, why);
});
