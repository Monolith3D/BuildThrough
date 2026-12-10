import { test } from 'node:test';
import assert from 'node:assert/strict';

// core/util.ts reaches three through core/constants.ts; the numbers themselves
// never touch it, so the checkout's own copy stands in for the package.

globalThis.location=({search:'', pathname:'/builder.html'}) as unknown as Location;

const { CONFIGURATION_STATE, setConfiguration }=await import('./state-configuration.js');
const { setMatrix }=await import('./state-matrix.js');
const { configCode, configurableMatrix, parseConfigCode, resolveBuildConfig, singleBuildMatrix, sizeKeyed, unstoredSizeKey }=await import('./build-lanes.js');
const { applySizeKeys, clampDimension, dimensionApplies, dimensionCode, dimensionTail, dimensionValues, effectiveDimension, effectiveDimensionValues, matrixDimensions, parseDimensionCode, stepDimension, unstoredSizeText }=await import('./dimensions.js');
const { cfgCode }=await import('./util.js');
const { applyCfgCode, cfgCodeHonoured }=await import('./config-resolve.js');
const { at, must }=await import('./checked.js');

// Two fields and four numbers: the shape the frame build volume + top hat
// arrives in. The letters are the part people have saved and shared, so every
// assertion below is about them NOT moving.
const axes=[
  {id:'drive', values:[{code:'A'},{code:'2'}]},
  {id:'belt', values:[{code:'Y'},{code:'N'}]}
];
const dimensions=[
  {id:'frame_x', label:'Frame X', unit:'mm', min:150, max:1000, step:50, default:350},
  {id:'frame_y', label:'Frame Y', unit:'mm', min:150, max:1000, step:50, default:350},
  {id:'frame_z', label:'Frame Z', unit:'mm', min:150, max:1000, step:50, default:250},
  {id:'top_hat', label:'Top hat', unit:'mm', min:0, max:300, step:50, default:0}
];
const plain={axes, rows:[], sections:[], version:1};
const sized={...plain, dimensions};
const config={drive:'A', belt:'Y'};

// ── the declaration ─────────────────────────────────────────────────────────
test('the declaration', () => {
  assert.deepEqual(matrixDimensions(plain), [], 'a tree that declares no numbers has none');
  assert.deepEqual(matrixDimensions(null), [], 'no tree at all has none either');
  assert.equal(matrixDimensions(sized).length, 4);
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
  assert.deepEqual(dimensionValues(sized, {frame_x:400}), {frame_x:400, frame_y:350, frame_z:250, top_hat:0},
    'what is set is kept and what is not is the default');
  assert.deepEqual(dimensionValues(sized, null), {frame_x:350, frame_y:350, frame_z:250, top_hat:0});
  assert.deepEqual(dimensionValues(plain, {frame_x:400}), {}, 'a number the tree never declared is not a value');
});

// ── THE ADDRESS: the letters do not move for the numbers ────────────────────
test('the address: the letters do not move for the numbers', () => {
  assert.equal(configCode(plain, config), 'A-Y');
  assert.equal(configCode(sized, config), 'A-Y', 'declaring numbers does not respell a single letter');
  assert.equal(dimensionCode(plain, {frame_x:400}), '', 'a tree without numbers has no tail');
  assert.equal(dimensionCode(sized, {frame_x:400, frame_z:300}), '400-350-300-0', 'the tail is the values in declaration order');
});

// ── round trip, and a code that predates the numbers ────────────────────────
const full='A-Y-400-350-300-0';

test('round trip, and a code that predates the numbers', () => {
  assert.equal(configCode(sized, config)+'-'+dimensionCode(sized, {frame_x:400, frame_z:300}), full);
  assert.deepEqual(dimensionTail(sized, full), ['400','350','300','0']);
  assert.deepEqual(parseDimensionCode(sized, dimensionTail(sized, full)), {frame_x:400, frame_y:350, frame_z:300, top_hat:0},
    'the tail reads back exactly as it was written');
  assert.deepEqual(parseConfigCode(sized, full), config, 'the letters parse out of a code that carries a tail');
  assert.deepEqual(dimensionTail(sized, 'A-Y'), [], 'a code saved before the tree grew numbers has no tail');
  assert.deepEqual(parseDimensionCode(sized, dimensionTail(sized, 'A-Y')), {frame_x:350, frame_y:350, frame_z:250, top_hat:0},
    'a missing tail is the defaults, so an old address still names a build');
  assert.deepEqual(parseDimensionCode(sized, ['420','wide']), {frame_x:420, frame_y:350, frame_z:250, top_hat:0},
    'a tail part that is not a number is that one default, not a refusal');
  assert.deepEqual(parseDimensionCode(sized, ['5','99999']), {frame_x:150, frame_y:1000, frame_z:250, top_hat:0},
    'a tail out of range is clamped rather than trusted');
  assert.deepEqual(dimensionTail(plain, 'A-Y-400'), [], 'a tree without numbers reads no tail out of a longer code');
});

// The address grammar already accepted digit segments, so the tail needs no
// loosening of it - and a code that carries one still reads back as one code
// with the stage and step after it.
test('the address grammar keeps the tail with the code', async () => {
  const { formatBuilderHash, isConfigCode, parseBuilderHash }=await import('./builder-route.js');
  assert.equal(isConfigCode('M-FI-2-9-0-P-S-FT-FT-Y-Y'), true);
  assert.equal(isConfigCode('M-FI-2-9-0-P-S-FT-FT-Y-Y-350-350-250-0'), true, 'a code that carries numbers is still a code');
  const route=must(parseBuilderHash('#example/M-FI-2-9-0-P-S-FT-FT-Y-Y-350-350-250-0/front-idlers/3'),'the parsed route');
  assert.equal(route.code, 'M-FI-2-9-0-P-S-FT-FT-Y-Y-350-350-250-0', 'the tail stays with the code, not with the stage');
  assert.equal(route.stage, 'front-idlers');
  assert.equal(route.step, 3);
  assert.equal(formatBuilderHash(route), '#example/M-FI-2-9-0-P-S-FT-FT-Y-Y-350-350-250-0/front-idlers/3');
});

// ── the live address the app writes and reads ───────────────────────────────
test('the live address the app writes and reads', () => {
  setMatrix('MAT', plain);
  setConfiguration('treeCfg', {...config});
  setConfiguration('cfgSize', null);
  assert.equal(cfgCode(), 'A-Y', 'a project with no declared numbers spells the code it always spelled');

  setMatrix('MAT', sized);
  setConfiguration('cfgSize', {frame_x:400, frame_z:300});
  assert.equal(cfgCode(), full, 'a project with declared numbers gains the tail');

  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', null);
  assert.equal(applyCfgCode(full), true);
  assert.deepEqual({...CONFIGURATION_STATE.treeCfg}, config, 'the letters land');
  assert.deepEqual({...must<Record<string,number>>(CONFIGURATION_STATE.cfgSize,'the applied size')}, {frame_x:400, frame_y:350, frame_z:300, top_hat:0}, 'the numbers land');
  assert.equal(cfgCode(), full, 'and the code it spells back is the one it read');

  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', null);
  assert.equal(applyCfgCode('A-Y'), true, 'a code without a tail still parses');
  assert.deepEqual({...must<Record<string,number>>(CONFIGURATION_STATE.cfgSize,'the applied size')}, {frame_x:350, frame_y:350, frame_z:250, top_hat:0}, 'and opens on the defaults');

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
  setConfiguration('cfgSize', {frame_x:400, frame_z:300});
  assert.equal(cfgCode(), 'ALL-400-350-300-0', 'the one build spells its code and its numbers');
  setConfiguration('cfgSize', null);
  assert.equal(applyCfgCode('ALL-400-350-300-0'), true);
  assert.deepEqual({...must<Record<string,number>>(CONFIGURATION_STATE.cfgSize,'the applied size')}, {frame_x:400, frame_y:350, frame_z:300, top_hat:0}, 'the numbers land');
  assert.equal(applyCfgCode('A-Y-400-350-300-0'), false, 'a code naming options this project lacks is refused');
  setMatrix('MAT', plain); setConfiguration('cfgSize', null); setConfiguration('treeCfg', {});
});

// ── `when`: a number the choices made leave without meaning ─────────────────
// A top hat sits over a fixed gantry. On a flying one the row stays and the
// control is off (disabled hides the data, not the UI), the BUILD is made with the
// default, the held value is kept for the way back, and the address keeps the
// segment - the tail is positional, so dropping it would re-address the rest.
test('when: a number the choices made leave without meaning', () => {
  const gatedDimensions=dimensions.map(dimension=>dimension.id==='top_hat'?{...dimension, when:{drive:['A']}}:dimension);
  const gated={...plain, dimensions:gatedDimensions};
  const topHat=at(gatedDimensions,3), held={frame_x:400, top_hat:100};
  assert.equal(dimensionApplies(at(dimensions,3), {drive:'2'}), true, 'a number with no when always applies');
  assert.equal(dimensionApplies(topHat, {drive:'A'}), true);
  assert.equal(dimensionApplies(topHat, {drive:'2'}), false);
  assert.equal(dimensionApplies(topHat, {}), true, 'a field not answered yet does not rule the number out');
  assert.equal(dimensionApplies(topHat, null), true);
  assert.deepEqual(effectiveDimensionValues(gated, held, {drive:'A'}), {frame_x:400, frame_y:350, frame_z:250, top_hat:100});
  assert.deepEqual(effectiveDimensionValues(gated, held, {drive:'2'}), {frame_x:400, frame_y:350, frame_z:250, top_hat:0}, 'the build takes the default');
  assert.deepEqual(dimensionValues(gated, held).top_hat, 100, 'and the held value is kept for the way back');
  assert.equal(dimensionCode(gated, held, {drive:'A'}), '400-350-250-100');
  assert.equal(dimensionCode(gated, held, {drive:'2'}), '400-350-250-0', 'the segment stays and spells the default');
  assert.equal(dimensionCode(gated, held), '400-350-250-100', 'a caller that names no configuration gets the held values, as before');
  setMatrix('MAT', gated); setConfiguration('treeCfg', {drive:'2', belt:'Y'}); setConfiguration('cfgSize', {...held});
  assert.equal(cfgCode(), '2-Y-400-350-250-0', 'the address of a build spells what the build is made with');
  setConfiguration('treeCfg', {drive:'A', belt:'Y'});
  assert.equal(cfgCode(), 'A-Y-400-350-250-100');
  setMatrix('MAT', plain); setConfiguration('cfgSize', null); setConfiguration('treeCfg', {});
});

test('conditional bounds tighten min, max, step, snap and fixed values without mutating stored size', () => {
  const boundedDims=[
    {id:'frame_x', label:'Frame X', unit:'mm', min:150, max:500, step:10, default:300, bounds:[{when:{belt:['Y']}, min:250, max:350, step:50, snap:true}]},
    {id:'top_hat', label:'Top hat', unit:'mm', min:0, max:200, step:10, default:0, bounds:[{when:{belt:['Y']}, min:0, max:0}]},
  ];
  const bounded={...plain, dimensions:boundedDims};
  const fx=at(boundedDims,0), th=at(boundedDims,1);
  assert.deepEqual(effectiveDimension(fx, {belt:'N'}), fx);
  assert.deepEqual(
    {min:effectiveDimension(fx, {belt:'Y'}).min, max:effectiveDimension(fx, {belt:'Y'}).max, step:effectiveDimension(fx, {belt:'Y'}).step, snap:effectiveDimension(fx, {belt:'Y'}).snap},
    {min:250, max:350, step:50, snap:true}
  );
  assert.equal(clampDimension(fx, 280, {belt:'N'}), 280);
  assert.equal(clampDimension(fx, 280, {belt:'Y'}), 300, 'snap rounds to the nearest bounded step');
  assert.equal(clampDimension(fx, 400, {belt:'Y'}), 350, 'clamps to the tightened max');
  assert.equal(clampDimension(fx, 200, {belt:'Y'}), 250, 'clamps to the tightened min');
  assert.equal(clampDimension(th, 100, {belt:'Y'}), 0, 'min===max locks a dimension to its fixed value');
  assert.equal(stepDimension(fx, 250, 1, {belt:'Y'}), 300);
  assert.equal(stepDimension(fx, 350, 1, {belt:'Y'}), 350);
  assert.equal(stepDimension(fx, 300, -1, {belt:'Y'}), 250);
  assert.equal(stepDimension(th, 0, 1, {belt:'Y'}), 0);
  const offGrid={id:'w', min:225, max:330, step:50, default:225, snap:true};
  assert.equal(effectiveDimension(offGrid).max, 325, 'snap trims max down to the highest reachable grid point');
  assert.equal(stepDimension(offGrid, 225, 1), 275);
  assert.equal(stepDimension(offGrid, 275, 1), 325);
  assert.equal(stepDimension(offGrid, 275, -1), 225, 'stepping back down from an off-zero min never stalls');
  const held={frame_x:320, top_hat:100};
  assert.deepEqual(effectiveDimensionValues(bounded, held, {drive:'A', belt:'Y'}), {frame_x:300, top_hat:0});
  assert.deepEqual(effectiveDimensionValues(bounded, held, {drive:'A', belt:'N'}), {frame_x:320, top_hat:100});
  assert.equal(dimensionCode(bounded, held, {drive:'A', belt:'Y'}), '300-0');
  setMatrix('MAT', bounded);
  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', null);
  assert.equal(applyCfgCode('A-Y-320-100'), true);
  assert.deepEqual({...must<Record<string,number>>(CONFIGURATION_STATE.cfgSize,'bounded applied size')}, {frame_x:300, top_hat:0});
  assert.equal(cfgCodeHonoured('A-Y-320-100'), false, 'off-step or out-of-bounds link sizes report as not honoured');
  assert.equal(cfgCodeHonoured('A-Y-300-0'), true, 'in-bounds snapped link sizes report as honoured');
  setMatrix('MAT', plain); setConfiguration('cfgSize', null); setConfiguration('treeCfg', {});
});

test('size-keyed axes derive their code from dimensions, stay out of the code head, and surface unstored sizes', () => {
  const tree={
    version:1,
    axes:[
      {id:'family', values:[{code:'V2', default:true},{code:'VT'}]},
      {id:'size', label:'Size', fromDimensions:['frame_x','frame_y','frame_z'], values:[{code:'250X250X250'},{code:'300X300X300', default:true}]}
    ],
    dimensions:dimensions.slice(0,3),
    sections:[],
    rows:[]
  };
  assert.equal(sizeKeyed(at(tree.axes,1)), true);
  assert.equal(sizeKeyed(at(tree.axes,0)), false);
  assert.equal(configCode(tree, {family:'V2', size:'300X300X300'}), 'V2');
  assert.deepEqual(parseConfigCode(tree, 'VT-300-300-300'), {family:'VT'});
  assert.deepEqual(dimensionTail(tree, 'VT-300X300X300'), ['300','300','300'], 'legacy single-token size tail expands onto its dimensions');
  const onlyKeyed={...tree, axes:[at(tree.axes,1)]};
  assert.equal(singleBuildMatrix(onlyKeyed), true);
  assert.equal(configurableMatrix(onlyKeyed), true);
  const cfg:Record<string,string>={family:'V2', size:'300X300X300'};
  assert.equal(applySizeKeys(tree, cfg, {frame_x:250, frame_y:250, frame_z:250}), true);
  assert.equal(cfg.size, '250X250X250');
  assert.equal(unstoredSizeKey(tree, cfg), null);
  assert.equal(applySizeKeys(tree, cfg, {frame_x:320, frame_y:320, frame_z:320}), true);
  assert.equal(cfg.size, '320X320X320');
  assert.equal(unstoredSizeKey(tree, cfg)?.id, 'size');
  assert.equal(resolveBuildConfig(tree, cfg).size, '320X320X320', 'resolveBuildConfig preserves an unstored size key');
  assert.match(unstoredSizeText('Panels', '320X320X320', ['250X250X250','300X300X300']), /320 × 320 × 320 mm.*250 × 250 × 250 mm/);
  setMatrix('MAT', tree);
  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', null);
  assert.equal(applyCfgCode('V2-250X250X250'), true);
  assert.equal(CONFIGURATION_STATE.treeCfg.size, '250X250X250');
  assert.equal(cfgCodeHonoured('V2-250X250X250'), true);
  setMatrix('MAT', plain); setConfiguration('cfgSize', null); setConfiguration('treeCfg', {});
});
