// The generated frame as ORDINARY registry parts.
//
// core/frame-model / -geometry / -placement are held to the Fusion numbers by
// their own tests. This file holds the last step to three promises:
//   - the pure part: a configuration reads as the model's own words, an
//     instance has one stable key, and a placement matrix arrives in a
//     configured cell unchanged (the cell IS Fusion's frame, mm, Z up);
//   - the scene part: a sync puts one registry entry per instance on the cell
//     with the seat / baseQuat pair Configure restores from, a resize keeps the
//     meshes and swaps their geometry, a family switch adds and removes exactly
//     the instances the model adds and removes, and freed geometry is disposed;
//   - the wiring: ONE seam calls it (core/boot.ts setBuildState), and a project
//     that is not generated gets nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { LookDocument } from './appearance.js';
import type { BuildConfig } from './build-lanes.js';
import type { SectionProfile } from './frame-geometry.js';
import type { HardwarePart } from './frame-hardware.js';
import type { MatrixDocument } from './matrix-document.js';
import { at, must } from './checked.js';

globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;

const THREE=await import('three');
const {oneMaterial,materialList,standardMaterial,instanced}=await import('./three-narrowing.support.ts');
const {datasetRow}=await import('./state-doubles.support.ts');
const { ST }=await import('./state.js');
const { syncTransparentEdges }=await import('./transparent-material.js');
const { CONFIGURATION_STATE, setConfiguration }=await import('./state-configuration.js');
const { setMatrix }=await import('./state-matrix.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { setProject }=await import('./state-project.js');
const { SETTINGS_STATE, setSettings }=await import('./state-settings.js');
const { buildFrameModel }=await import('./frame-model.js');
const { framePlacements }=await import('./frame-placement.js');
const { FRAME_KEY_PREFIX }=await import('./frame-build.js');
const {
  FRAME_CLEAR_ANODIZED_APPEARANCE, FRAME_DOOR_BY_CODE, FRAME_GASKET_APPEARANCE,
  FRAME_TIER_BY_PROFILE, disposeFrameScene, frameCellMatrix, frameDoorFromCodes, frameGeometryKey, frameInputFromConfig,
  frameInstanceKey, frameProfileFiles, frameRailProfileFiles, frameSceneBox, frameSceneBoxKey, frameTierFromProfiles, setFrameHardwareParts, setFrameSections,
  syncFrameScene
}=await import('./frame-scene.js');
const { HARDWARE_APPEARANCE, HARDWARE_PARTS, frameHardware, hardwareCounts }=await import('./frame-hardware.js');
const { buildConfigState, configCode, matrixBuildConfigs, parseConfigCode, resolveBuildConfig }=await import('./build-lanes.js');
const { setBuildState }=await import('./boot.js');
const { frameTree }=await import('./frame-tree.support.ts');

const read=(path:string):unknown=>JSON.parse(readFileSync(path,'utf8'));
// A frame tree built from the code tables (core/frame-tree.support.ts): the frame questions and their rule-outs.
const tree:MatrixDocument=frameTree();

const axisOf=(id:string)=>must(tree.axes.find(axis=>axis.id===id),`the ${id} field`);
const codesOf=(id:string)=>axisOf(id).values.map(value=>value.code);
/** The registry entry under a key the scene has drawn. */
const entryOf=(key:string)=>must(MODEL_STATE.registry.get(key),`the registry entry ${key}`);
/** The first mesh of a drawn registry entry. */
const meshOf=(key:string)=>at(entryOf(key).meshes,0);
/** The registry key a mesh on the cell carries, which every generated mesh does. */
const partKeyOf=(object:import('three').Object3D)=>{
  const key:unknown=object.userData.partKey;
  if(typeof key!=='string') throw new TypeError('a mesh on the cell carries no partKey');
  return key;
};
/** How many instances of one hardware part the scene draws, 0 when it has no entry. */
const hardwareCountOf=(part:HardwarePart)=>{ const entry=MODEL_STATE.registry.get('frame|hardware|'+part); return (entry&&at(entry.meshes,0).count)||0; };
// ── THE THREE PAGES ─────────────────────────────────────────────────────────
// Tabs at the top of the configurator island separate the frame settings, the
// panel settings and the gantry settings, which were confusing as one merged
// list.
//
// The pages are a READING aid over the same fields: nothing was relabelled,
// nothing was reordered, and the address below spells exactly what it spelled
// before they existed.
test('the three pages', () => {
  assert.deepEqual(tree.tabs, [{id:'gantry', label:'Gantry'}, {id:'frame', label:'Frame'}, {id:'panels', label:'Panels'}, {id:'doors', label:'Doors'}],
    'four pages, from gantry to the complete printer');
  const onTab=(id:string)=>[...tree.axes, ...must(tree.dimensions,'the tree\'s dimensions')].filter(field=>field.tab===id).map(field=>field.id);
  assert.deepEqual(onTab('gantry'), ['family','build_x','build_y'], 'Gantry holds the gantry family and XY size');
  assert.deepEqual(onTab('frame'), ['vertical','horizontal','brackets','build_z','top_hat_extra'],
    'Frame holds the structure and Z size');
  assert.deepEqual(onTab('doors'), ['door','doorprofile'], 'the door page has its own controls');
  assert.deepEqual(onTab('panels'), ['panel','gasket','spacing','coverage'], 'the panel page holds the panel stack');
  assert.deepEqual([...tree.axes, ...must(tree.dimensions,'the tree\'s dimensions')].filter(field=>!field.tab).map(field=>field.id), [],
    'and nothing is left off a page');
  // The tabs are not in the build code and never were: the same handful of
  // configurations spell the same addresses they spelled before this change.
  assert.deepEqual([
    {family:'FI', vertical:'20', horizontal:'20', door:'N', doorprofile:'15', brackets:'N', panel:'3', gasket:'N', spacing:'S', coverage:'S'},
    {family:'FL', vertical:'44', horizontal:'M', door:'E', doorprofile:'15', brackets:'M', panel:'5', gasket:'2', spacing:'T', coverage:'F'},
    {family:'FI', vertical:'44R', horizontal:'24', door:'F', doorprofile:'20', brackets:'N', panel:'3', gasket:'2', spacing:'S', coverage:'F'}
  ].map(config=>configCode(tree, config)),
    ['FI-20-20-N-15-N-3-N-S-S', 'FL-44-M-E-15-M-5-2-T-F', 'FI-44R-24-F-20-N-3-2-S-F'],
    'the address is untouched by the pages');
});

// ── the two profile fields, through the real resolver ────────────────────────
// The profile became two questions (the vertical profile is 2020, 4040 or 4040
// round, and the 4040 and 4040 round verticals take either 2040 only or mixed
// 4040 to 2040 horizontals), and the pairs that do not
// exist are closed by the tree's OWN option rows rather than by a rule in the
// model. So the table above and the tree have to name the same five pairs, and
// every pick has to land on one of them.
test('the two profile fields, through the real resolver', () => {
  const legalPairs=Object.entries(FRAME_TIER_BY_PROFILE).flatMap(([vertical,row])=>Object.keys(row).map(horizontal=>vertical+'+'+horizontal));
  const pairsOf=(configs:readonly BuildConfig[])=>[...new Set(configs.map(config=>String(config.vertical)+'+'+String(config.horizontal)))].sort();
  assert.deepEqual(pairsOf(matrixBuildConfigs(tree)), legalPairs.slice().sort(), 'the tree offers exactly the pairs the model has a tier for');
  // A 2020 VERTICAL TAKES NO FLUSH DOOR (a flush door is not a valid
  // configuration for the 2020 frames), so the 2020 pair
  // carries two door states and the four 40 mm pairs carry four.
  {
    const started=performance.now();
    const builds=matrixBuildConfigs(tree);
    const took=performance.now()-started;
    assert.equal(builds.length, 1088);
    console.log(`frame builds: ${builds.length} legal, enumerated in ${took.toFixed(1)} ms`);
  }
  assert.deepEqual(
    [...new Set(matrixBuildConfigs(tree).filter(config=>config.vertical==='20').map(config=>config.door))].sort(),
    ['E','N'], 'a 2020 frame is offered no flush door at all');
  assert.ok(matrixBuildConfigs(tree).some(config=>config.vertical==='44'&&config.door==='F'&&config.doorprofile==='20'),
    'and a 40 mm one is offered both flush profiles');
  assert.deepEqual(
    ['20','44','44R'].map(vertical=>[...new Set(matrixBuildConfigs(tree).filter(config=>config.vertical===vertical).map(config=>config.coverage))].sort()),
    [['S'],['F','S'],['F','S']], 'a 2020 frame has no 40 mm face to cover; the round verticals keep one slot but their 40 mm bands take full cover');
  assert.deepEqual(
    [...new Set(matrixBuildConfigs(tree).filter(config=>config.coverage==='F').map(config=>String(config.vertical)+'+'+String(config.horizontal)))].sort(),
    ['44+24','44+M','44R+24','44R+M'], 'full cover stays available with both horizontal profiles on every 40 mm vertical');
  {
    const pick=(config:BuildConfig,axis:string,code:string)=>resolveBuildConfig(tree,{...config,[axis]:code},axis);
    const defaults={family:'FI',vertical:'20',horizontal:'20',door:'E',doorprofile:'15',brackets:'M',panel:'3',gasket:'N',spacing:'S',coverage:'S'};
    assert.deepEqual(resolveBuildConfig(tree,defaults), defaults, 'the opening build is one the tree allows, untouched');
    const to4040=pick(defaults,'vertical','44');
    assert.equal(to4040.horizontal, '24', 'picking the 4040 vertical moves Horizontal to the first value that survives it');
    assert.equal(pick(to4040,'vertical','20').horizontal, '20', 'and picking 2020 back moves it back');
    assert.equal(pick(to4040,'vertical','44R').horizontal, '24', 'a horizontal both verticals take is kept across a rounded pick');
    const mixed=pick(defaults,'horizontal','M');
    assert.deepEqual([mixed.vertical,mixed.horizontal], ['44','M'], 'the pick wins: mixed horizontals are only offered on a 40 mm vertical, so Vertical follows');
    assert.equal(pick({...defaults,vertical:'44R',horizontal:'M'},'horizontal','20').vertical, '20', 'and a 2020 horizontal takes Vertical back down with it');

    // THE DOOR IS THREE, AND THE FLUSH PROFILE IS A FOURTH FIELD THAT ONLY
    // SOMETIMES IS A QUESTION (the door has three options, None, External and
    // Flush, and only Flush brings in the 1515 and 2020 profile options). It uses the mechanism the
    // tree already has for a field that stops being one: None and External rule
    // out BOTH profile values, which makes the whole axis inactive - pinned to its
    // first value, and drawered shut by the panel - rather than a rule of its own.
    const inactive=(config:BuildConfig)=>[...buildConfigState(tree,config).inactiveAxes];
    assert.deepEqual(inactive(defaults), ['doorprofile'], 'under External the flush profile is not a question');
    assert.deepEqual(inactive({...defaults,door:'N'}), ['doorprofile'], 'nor under None');

    // A FLUSH DOOR IS NOT A 2020 BUILD (a flush door is not a valid configuration
    // for the 2020 frames). The 2020 vertical's
    // own option row closes it, in the one direction the rest of this tree is
    // written in, so on a 2020 frame the Door field reads None / External and
    // Flush is drawered shut - and a reader who is on Flush and picks the 2020
    // vertical is moved to the first door that survives.
    const on2020=buildConfigState(tree,defaults).exclusions;
    assert.equal(on2020.has('door|F'), true, 'Flush is ruled out while the vertical is 2020');
    assert.deepEqual(['N','E'].filter(code=>on2020.has('door|'+code)), [], 'None and External are not');
    const flush40=pick({...defaults,vertical:'44',horizontal:'24'},'door','F');
    assert.deepEqual([flush40.vertical,flush40.door,flush40.doorprofile], ['44','F','15'], 'a 40 mm frame takes it');
    // THE COVERAGE LOCK-OUT IS WRITTEN IN THE SAME ONE DIRECTION as the profile's
    // and the flush door's: on the 2020 vertical's own option row. Mirror rows on
    // the coverage field would close the 2020 vertical while coverage is Standard,
    // which is the opening build, and the vertical could then never be changed.
    assert.equal(on2020.has('coverage|F'), true, 'Full cover is ruled out while the vertical is 2020');
    assert.equal(on2020.has('coverage|S'), false, 'Standard never is');
    assert.deepEqual(tree.rows.filter(row=>row.kind==='option'&&row.optAxis==='coverage').map(row=>Object.keys(row.cells||{})), [[],[]],
      'and no coverage value rules a vertical out');
    const covered=pick({...defaults,vertical:'44',horizontal:'24'},'coverage','F');
    assert.deepEqual([covered.vertical,covered.horizontal,covered.coverage], ['44','24','F'], 'a 40 mm frame takes it');
    assert.deepEqual({...covered,coverage:'S',vertical:'20',horizontal:'20'}, defaults, 'and picking it moves nothing else');
    assert.equal(pick(covered,'vertical','20').coverage, 'S', 'picking the 2020 vertical under Full cover moves Panel coverage back to Standard');
    assert.equal(pick(pick(covered,'vertical','20'),'vertical','44').coverage, 'S',
      'and it does not come back on its own - an inactive field is pinned to its first value, the semantics every other field here has');

    const down=pick(flush40,'vertical','20');
    assert.deepEqual([down.vertical,down.horizontal,down.door], ['20','20','N'],
      'and picking the 2020 vertical under it moves Door to the first value that survives - None, the tree\'s own order');
    assert.deepEqual(inactive(down), ['doorprofile'], 'which closes the flush profile row with it');

    const flush=pick({...defaults,vertical:'44',horizontal:'24'},'door','F');
    assert.deepEqual([flush.door,flush.doorprofile], ['F','15'], 'picking Flush opens it on 1515');
    assert.deepEqual(inactive(flush), [], 'and it is a question again');
    // A profile picked and then left is NOT remembered: the tree pins an inactive
    // axis to its first value (core/build-lanes.ts canonicalBuildConfig), so
    // walking out of Flush and back in opens on 1515 again. That is the semantics
    // every inactive field in every project already has, and it is left alone.
    const twenty=pick(flush,'doorprofile','20');
    assert.equal(twenty.doorprofile, '20', '2020 is picked');
    assert.equal(pick(twenty,'door','N').doorprofile, '15', 'leaving Flush pins the profile back to its first value');
    assert.equal(pick(pick(twenty,'door','N'),'door','F').doorprofile, '15', 'so coming back opens on 1515, not on the 2020 last seen');
    // The corner brackets are a plain toggle: nothing rules anything out, so it
    // never moves another field and no other field ever moves it.
    assert.equal(pick(defaults,'brackets','N').brackets, 'N');
    assert.deepEqual({...pick(defaults,'brackets','N'),brackets:'M'}, defaults, 'and it changes nothing else');
    // So are the three stack fields: every pairing of panel and gasket is a stack
    // the rule has a screw for, and the spacing never moves either of them.
    ([['panel','5'],['gasket','2'],['spacing','T']] satisfies [string,string][]).forEach(([axis,code])=>{
      assert.deepEqual(pick(defaults,axis,code), {...defaults,[axis]:code}, axis+' '+code+' changes nothing else');
    });
    assert.deepEqual(pick({...defaults,panel:'5'},'gasket','2'), {...defaults,panel:'5',gasket:'2'}, 'the 7 mm stack is a build');
    assert.deepEqual(inactive({...defaults,panel:'5',gasket:'2',spacing:'T'}), ['doorprofile'], 'and none of the three ever closes a row');
  }
});

// THE RULE-OUTS ARE WRITTEN IN ONE DIRECTION, and this is why. An exclusion is
// not only what the resolver reads: it is what Configure DRAWERS A VALUE SHUT
// by (core/config-resolve.ts optExclusions -> the .bcollapsed option, width 0
// and out of the tab order). Mirror rows on the horizontal would close 4040 and
// 4040 round for as long as the horizontal is 2020 - which is the opening
// build - so the field that drives the pair would open with two of its three
// values unreachable and the profile could never be changed at all (measured on
// the page: both buttons 0 px wide, pointer-events none). One direction leaves
// the vertical open and resolves the same from either side, which the picks
// above are the proof of.
test('the rule-outs are written in one direction', () => {
  assert.deepEqual(tree.rows.filter(row=>row.kind==='option'&&row.optAxis==='horizontal').map(row=>Object.keys(row.cells||{})), [[],[],[]],
    'no horizontal value rules a vertical out; the vertical is the field the reader always has all of');
  matrixBuildConfigs(tree).forEach(config=>{
    const open=codesOf('vertical').filter(code=>!buildConfigState(tree,config).exclusions.has('vertical|'+code));
    assert.equal(open.length, 3, 'every build the tree offers keeps all three verticals pickable: '+JSON.stringify(config));
  });
});

// ── a configuration, read as the model's input ───────────────────────────────
test("a configuration, read as the model's input", () => {
  assert.deepEqual(Object.entries(FRAME_TIER_BY_PROFILE).flatMap(([vertical,row])=>Object.entries(row).map(([horizontal,tier])=>[vertical,horizontal,tier])),
    [['20','20','2020'],['44','24','2040-4040'],['44','M','4040'],['44R','24','2040-4040 rounded'],['44R','M','4040 rounded']],
    'the five pairs, as specified');
  Object.entries(FRAME_TIER_BY_PROFILE).forEach(([vertical,row])=>Object.entries(row).forEach(([horizontal,tier])=>{
    assert.equal(frameTierFromProfiles(vertical,horizontal), tier, vertical+' + '+horizontal+' is the '+tier+' tier');
  }));
  // An illegal pair never reaches this (the resolver closes it), and when
  // something else does it may not throw inside a render: it draws the nearest
  // frame the vertical has instead.
  assert.equal(frameTierFromProfiles('44','20'), '2040-4040', 'an impossible pair falls back to the vertical\'s first legal horizontal');
  assert.equal(frameTierFromProfiles('44R',''), '2040-4040 rounded');
  assert.equal(frameTierFromProfiles('','24'), '2020', 'and an unknown vertical is the model\'s own default');

  // The door the UI calls External is the door the model calls overlap:
  // the label changed, the model's word and its Fusion rows did not.
  assert.deepEqual(Object.entries(FRAME_DOOR_BY_CODE).map(([door,row])=>[door,row['15'],row['20']]),
    [['N','none','none'],['E','overlap','overlap'],['F','flush-1515','flush-2020']], 'the three doors, and the two the flush one splits into');
  assert.equal(frameDoorFromCodes('E','20'), 'overlap', 'a door that does not read the profile reads the same under both');
  assert.equal(frameDoorFromCodes('F','20'), 'flush-2020');
  assert.equal(frameDoorFromCodes('F',''), 'flush-1515', 'a profile the table does not know is the flush door\'s own first');
  assert.equal(frameDoorFromCodes('X','15'), 'overlap', 'and a door it does not know at all is the model\'s default');

  const referenceInput={family:'FI',tier:'2020',door:'overlap',brackets:'corner',panelThickness:3,gasket:0,spacing:'standard',coverage:'standard',finish:'black',build_x:250,build_y:250,build_z:250,top_hat_extra:0};
  assert.deepEqual(frameInputFromConfig(tree,{family:'FI',vertical:'20',horizontal:'20',door:'E',doorprofile:'15',brackets:'M',panel:'3',gasket:'N',spacing:'S',coverage:'S'},null),
    referenceInput, 'the defaults are the reference frame');
  assert.deepEqual(frameInputFromConfig(tree,{family:'FL',vertical:'44R',horizontal:'M',door:'F',doorprofile:'15',brackets:'M'},{build_x:337,build_y:300,build_z:400,top_hat_extra:100}),
    {family:'FL',tier:'4040 rounded',door:'flush-1515',brackets:'corner',panelThickness:3,gasket:0,spacing:'standard',coverage:'standard',finish:'black',build_x:337,build_y:300,build_z:400,top_hat_extra:0}, 'a flying gantry is built with no top hat, whatever the box holds');
  {
    const stack=frameInputFromConfig(tree,{family:'FI',vertical:'20',horizontal:'20',door:'E',doorprofile:'15',brackets:'M',panel:'5',gasket:'2',spacing:'T',coverage:'F'},null);
    assert.deepEqual([stack.panelThickness,stack.gasket,stack.spacing,stack.coverage], [5,2,'tight','full'], 'the four fields read as the model\'s own numbers and words');
    assert.deepEqual([frameInputFromConfig(tree,{coverage:'F'},null).coverage,frameInputFromConfig(tree,{coverage:'X'},null).coverage], ['full','standard'],
      'full cover reads as the model\'s own word, and an unknown code is the default');
    assert.deepEqual([frameInputFromConfig(tree,{gasket:'N'},null).gasket,frameInputFromConfig(tree,{gasket:'X'},null).gasket], [0,0], 'no gasket is 0, and an unknown code is the default');
    assert.deepEqual(['N','B','X'].map(finish=>frameInputFromConfig(tree,{finish},null).finish), ['natural','black','black'], 'the finish reads as the model\'s word, black by default');
    assert.deepEqual(frameInputFromConfig(tree,{top_panel:'Y'},null), referenceInput, 'explicit top_panel Y keeps FrameInput identical');
    assert.deepEqual(frameInputFromConfig(tree,{top_panel:'X'},null), referenceInput, 'an unknown top_panel code keeps the default');
    assert.equal(frameInputFromConfig(tree,{top_panel:'N'},null).topPanel, false, 'top_panel N sets topPanel false');
    assert.equal(frameInputFromConfig(tree,{top_panel:'n'},null).topPanel, false, 'lower-case top_panel reads too');
  }
  assert.equal(frameInputFromConfig(tree,{family:'FI',vertical:'44',horizontal:'24',door:'N',brackets:'N'},null).brackets, 'none', 'and a frame told to carry no corner brackets carries none');
  assert.equal(frameInputFromConfig(tree,{family:'FI',vertical:'44',horizontal:'24',door:'N'},{top_hat_extra:100}).top_hat_extra, 100, 'and a fixed one takes it');
  assert.equal(frameInputFromConfig(tree,{family:'FI',vertical:'44',horizontal:'24',door:'N'},{build_x:99999}).build_x, 600, 'a number arrives clamped to the range the tree declares');
  assert.equal(frameInputFromConfig(tree,{family:'fl',vertical:'44r',horizontal:'m',door:'f',doorprofile:'20'},null).door, 'flush-2020', 'an address spells its letters upper-case; either case reads');
  assert.deepEqual(frameInputFromConfig(null,{},null), referenceInput, 'a half-restored address still draws a frame');
});

// ── the address ──────────────────────────────────────────────────────────────
// The project is unreleased, so the code's shape was free to grow a position.
// It spells ten letters now, and reads back as the build it names.
test('the address', () => {
  {
    const config={family:'FL',vertical:'44R',horizontal:'M',door:'F',doorprofile:'20',brackets:'N',panel:'5',gasket:'2',spacing:'T',coverage:'F'};
    assert.equal(configCode(tree,config), 'FL-44R-M-F-20-N-5-2-T-F');
    assert.deepEqual(parseConfigCode(tree,'FL-44R-M-F-20-N-5-2-T-F'), config, 'and comes back the same build');
    assert.deepEqual(parseConfigCode(tree,'FI-20-20-E-15-M-3-N-S-S-250-250-250-0'), {family:'FI',vertical:'20',horizontal:'20',door:'E',doorprofile:'15',brackets:'M',panel:'3',gasket:'N',spacing:'S',coverage:'S'}, 'the numbers ride after the letters, untouched by them');
    // An INACTIVE field still spells its placeholder, in place: the tail is
    // positional and so are the letters, so two addresses of one build agree.
    assert.equal(configCode(tree,{family:'FI',vertical:'20',horizontal:'20',door:'N',doorprofile:'15',brackets:'M',panel:'3',gasket:'N',spacing:'S',coverage:'S'}), 'FI-20-20-N-15-M-3-N-S-S');
  }
});

// ── keys and the cell matrix ─────────────────────────────────────────────────
test('keys and the cell matrix', () => {
  const reference=framePlacements(buildFrameModel({family:'FI',tier:'2020',door:'overlap',build_x:250,build_y:250,build_z:250,top_hat_extra:0}));
  const keys=reference.map(frameInstanceKey);
  assert.equal(new Set(keys).size, keys.length, 'one key per physical instance');
  keys.forEach(key=>assert.ok(key.startsWith(FRAME_KEY_PREFIX)&&key.split('|').length===4, 'frame|<kind>|<role>|<pos>: '+key));
  assert.ok(keys.includes('frame|member|vertical|front-left')&&keys.includes('frame|panel|top|top')&&keys.includes('frame|door-panel|door-panel|centre'));
  const verticals=reference.filter(item=>item.role==='vertical');
  assert.equal(new Set(verticals.map(frameGeometryKey)).size, 1, 'four verticals are one bar');
  assert.equal(frameGeometryKey(at(verticals,0)), 'section|2020|500');
  assert.equal(frameGeometryKey(must(reference.find(item=>item.role==='side-left'),'the left side panel')), frameGeometryKey(must(reference.find(item=>item.role==='side-right'),'the right side panel')), 'the two side panels are one plate');

  // A configured cell is Fusion's frame in mm, Z up (core/placement.ts scales the
  // manifest's cm translation and nothing else; ST.pivot owns the one Z-up ->
  // Y-up turn). So a known placement lands in the cell exactly where the
  // placement says: the front-left vertical of the reference frame starts on its
  // bottom cut end at (-195, -195, -360) and sweeps +Z.
  {
    const vertical=must(reference.find(item=>frameInstanceKey(item)==='frame|member|vertical|front-left'),'the front-left vertical');
    const cell=frameCellMatrix(vertical.matrix);
    assert.deepEqual(cell, vertical.matrix, 'the cell frame is the frame the placement was written in');
    assert.notEqual(cell, vertical.matrix, 'and the caller gets its own copy');
    const matrix=new THREE.Matrix4().fromArray(cell);
    const start=new THREE.Vector3(0,0,0).applyMatrix4(matrix), end=new THREE.Vector3(0,0,vertical.lengthMm).applyMatrix4(matrix);
    assert.deepEqual(start.toArray(), [-195,-195,-360]);
    assert.deepEqual(end.toArray(), [-195,-195,140], 'the sweep runs up');
    // ...and through the pivot that is world +Y, with the front (-y) toward +Z.
    const pivot=new THREE.Matrix4().makeRotationX(-Math.PI/2);
    const world=end.clone().applyMatrix4(pivot).toArray().map(value=>Math.round(value*1e6)/1e6);
    assert.deepEqual(world, [-195,140,195]);
    assert.throws(()=>frameCellMatrix([1,2,3]), /16 numbers/);
  }
});

const cell=new THREE.Group();

// ── the scene ────────────────────────────────────────────────────────────────
// The rail sections are loaded with the extrusions', out of the same folder and
// through the same setter: an id is an id, and railMesh wants its section the
// same way extrusionMesh wants one.
test('the scene', async () => {
  setFrameSections(Object.fromEntries([...Object.entries(frameProfileFiles()),...Object.entries(frameRailProfileFiles())]
    .map(([id,file])=>[id,read('tests/fixtures/frame/'+file+'.profile.json') as SectionProfile])));
  ST.pivot=new THREE.Group(); ST.pivot.add(cell);
  setModel('cells', [{group:cell,root:cell}]);
  setModel('registry', new Map());
  setModel('matBuckets', []);
  ST.scene={} as import('three').Scene; ST.envIntensity=1;   // applyMaterials ends on the environment intensity; nothing here renders
  setMatrix('MAT', tree);
  setConfiguration('treeCfg', {family:'FI',vertical:'20',horizontal:'20',door:'E',doorprofile:'15',brackets:'M'});
  setConfiguration('cfgSize', null);

  // Not generated: nothing, and the seam stays the plain narrowing it always was.
  setProject('DS', datasetRow({id:'example'}));
  assert.equal(syncFrameScene(), null);
  setBuildState(null);
  assert.equal(MODEL_STATE.registry.size, 0, 'a baked-CAD project gets no generated part');

  setProject('DS', datasetRow({id:'generated',generated:'frame'}));
  const membersBox=()=>{
    const box=new THREE.Box3(), part=new THREE.Box3();
    cell.updateMatrixWorld(true);
    MODEL_STATE.registry.forEach((entry,key)=>{ if(key.startsWith('frame|member|')) entry.meshes.forEach(mesh=>box.union(part.copy(must(mesh.geometry.boundingBox,`the ${key} bounding box`)).applyMatrix4(mesh.matrix))); });
    return box.getSize(new THREE.Vector3()).toArray().map(value=>Math.round(value*1e3)/1e3);
  };

  // THE ONE SEAM: applying a build is what draws the frame.
  setBuildState({config:{},variants:new Set([0]),vars:new Set([0]),vkeys:[],rows:[]});
  assert.equal(MODEL_STATE.registry.size, 27, 'FI + overlap door: 16 members, 2 Y rails, 4 panels, 4 door members, 1 door panel');
  assert.deepEqual(membersBox(), [410,410,500], 'the 2020 reference frame');
  assert.deepEqual(frameSceneBox(), {min:[-208,-227,-360],max:[208,208,143]}, 'panels 3 mm outside, the overlap door 22 mm in front');
  const vertical=entryOf('frame|member|vertical|front-left');
  {
    const mesh=at(vertical.meshes,0);
    assert.equal(mesh.parent, cell);
    assert.equal(mesh.userData.partKey, 'frame|member|vertical|front-left');
    assert.equal(mesh.userData.cellVi, 0);
    assert.deepEqual(must(mesh.userData.seat,'the vertical\'s seat').toArray(), mesh.position.toArray(), 'seat is the rest position');
    assert.ok(must(mesh.userData.baseQuat,'the vertical\'s baseQuat').equals(mesh.quaternion), 'baseQuat is the rest orientation');
    assert.deepEqual(mesh.scale.toArray(), [1,1,1], 'a placement is rigid');
    assert.deepEqual([...must(vertical.members,'the vertical\'s members')], [0]);
    assert.equal(vertical.name, 'EXT-B-2020-500', 'a part is called what the BOM buys it as');
    assert.deepEqual(materialList(mesh.material).map(material=>material.name), ['Aluminum - Bead Blasted','Aluminum - Satin'], 'body and cut end, under the appearance names the look buckets by');
    assert.equal(oneMaterial(meshOf('frame|door-panel|door-panel|centre').material).name, 'Acrylic (Clear)');
    assert.equal(oneMaterial(meshOf('frame|panel|top|top').material).name, 'Aluminum - Satin');
    // Configure restores every part from the pair; a moved mesh comes back.
    mesh.position.set(9,9,9); mesh.quaternion.set(0,1,0,0);
    mesh.position.copy(must(mesh.userData.seat,'the vertical\'s seat')); mesh.quaternion.copy(must(mesh.userData.baseQuat,'the vertical\'s baseQuat'));
    assert.deepEqual(mesh.position.toArray(), [-195,-195,-360]);
  }
  assert.deepEqual(MODEL_STATE.matBuckets.map(bucket=>bucket.sig).sort(), ['n:acrylic-clear','n:aluminum-bead-blasted','n:aluminum-satin','n:steel-satin'],
    'the generated materials joined the look - and a rail brings steel, which is not an extrusion finish');
  assert.deepEqual(materialList(meshOf('frame|rail|y-rail|left').material).map(material=>material.name), ['Steel - Satin','Steel - Satin'],
    'a rail wears steel on its body and its cut ends alike, in two groups so they can yet differ');
  assert.equal(entryOf('frame|rail|y-rail|left').name, 'rail-9 rail - 300mm', 'and is called what the BOM buys it as');

  // Idempotent: the same configuration is the same frame.
  const before=at(vertical.meshes,0), beforeGeometry=before.geometry;
  const again=must(syncFrameScene(),'the same frame again');
  assert.deepEqual([again.created,again.removed,again.regenerated,again.boxChanged], [0,0,0,false]);
  assert.equal(meshOf('frame|member|vertical|front-left'), before);

  // A pick that moves the box: 4040 grows outward to 450 x 450 x 540.
  CONFIGURATION_STATE.treeCfg.vertical='44'; CONFIGURATION_STATE.treeCfg.horizontal='M';
  const boxKey=frameSceneBoxKey();
  const tier=must(syncFrameScene(),'the 4040 frame');
  assert.deepEqual(membersBox(), [450,450,540]);
  assert.equal(tier.boxChanged, true); assert.notEqual(frameSceneBoxKey(), boxKey);
  assert.equal(tier.created, 0, 'every instance kept its mesh'); assert.equal(tier.removed, 0);
  assert.equal(meshOf('frame|member|vertical|front-left'), before, 'the mesh is reused');
  assert.notEqual(before.geometry, beforeGeometry, 'and took the new bar');
  let disposed=0; before.geometry.addEventListener('dispose',()=>{ disposed++; });

  // One press of + on Build X: 50 wider, nothing else.
  const doorPanel=meshOf('frame|door-panel|door-panel|centre');
  const outline=()=>doorPanel.children.find(child=>child.name==='transparent-feature-edges') as import('three').LineSegments|undefined;
  oneMaterial(doorPanel.material).userData.baseOpacity=0.3;   // the look's clear acrylic
  syncTransparentEdges(doorPanel);   // as the deployed Builder outlines every clear part (core/appearance.ts)
  assert.ok(outline(), 'a clear plate wears an outline');
  setConfiguration('cfgSize', {build_x:300});
  syncFrameScene();
  assert.deepEqual(membersBox(), [500,450,540]);
  const width=(geometry:import('three').BufferGeometry)=>{ geometry.computeBoundingBox(); return Math.round(must(geometry.boundingBox,'a bounding box').getSize(new THREE.Vector3()).x); };
  assert.equal(width(must(outline(),'the door panel outline').geometry), width(doorPanel.geometry), 'the clear door panel\'s outline follows its new width');
  assert.equal(disposed, 0, 'a vertical does not depend on build_x, so its bar is kept');

  // A flying gantry: no gantry pair, no rear pair, two bed supports, no top hat.
  setConfiguration('treeCfg', {family:'FL',vertical:'44R',horizontal:'M',door:'E',doorprofile:'15',brackets:'M'}); setConfiguration('cfgSize', {build_x:250,top_hat_extra:100});
  const flying=must(syncFrameScene(),'the flying frame');
  assert.equal(MODEL_STATE.registry.size, 31, 'the flying frame drops the gantry and rear pairs and gains its own Y pair, two bed supports and four Z rails');
  assert.equal(flying.removed, 4); assert.equal(flying.created, 8);
  assert.ok(!MODEL_STATE.registry.has('frame|member|gantry-y|left')&&MODEL_STATE.registry.has('frame|member|bed-support|left'));
  assert.ok(MODEL_STATE.registry.has('frame|member|flying-gantry-y|left')&&MODEL_STATE.registry.has('frame|rail|z-rail|front-left'),
    'the flying gantry brings its own Y member and the four Z rails that ride the verticals');
  assert.equal(entryOf('frame|member|flying-gantry-y|left').name, 'EXT-B-2020-350', 'build_y + 100, whatever the tier');
  assert.deepEqual(membersBox(), [450,450,470], 'build_z + 180 on 20 mm bands, + 40 on the 4040 ones');
  assert.equal(disposed, 1, 'the bar nothing uses any more was disposed');
  cell.children.forEach(child=>assert.ok((entryOf(partKeyOf(child)).meshes as import('three').Object3D[]).includes(child), 'nothing on the cell is an orphan'));
  assert.equal(cell.children.length, 31);

  // The extrusion finish: every extrusion body wears the clear finish and is bought clear, and nothing moves.
  const blackBox=membersBox();
  CONFIGURATION_STATE.treeCfg.finish='N';
  const clear=must(syncFrameScene(),'the clear anodized frame');
  assert.equal(clear.boxChanged, false);
  assert.deepEqual(membersBox(), blackBox, 'the finish changes no geometry');
  assert.equal(entryOf('frame|member|flying-gantry-y|left').name, 'EXT-N-2020-350', 'a clear build buys the clear part');
  assert.deepEqual(materialList(meshOf('frame|member|vertical|front-left').material).map(material=>material.name), [FRAME_CLEAR_ANODIZED_APPEARANCE,'Aluminum - Satin']);
  assert.deepEqual(materialList(meshOf('frame|rail|z-rail|front-left').material).map(material=>material.name), ['Steel - Satin','Steel - Satin'], 'a rail is steel in either finish');
  CONFIGURATION_STATE.treeCfg.finish='B';
  syncFrameScene();
  assert.equal(materialList(meshOf('frame|member|vertical|front-left').material)[0]?.name, 'Aluminum - Bead Blasted', 'and black again');
  // No door is no door parts.
  CONFIGURATION_STATE.treeCfg.door='N';
  assert.equal(must(syncFrameScene(),'the doorless frame').removed, 5);
  assert.equal([...MODEL_STATE.registry.keys()].filter(key=>key.includes('door')).length, 0);

  // A printer build carries its own gantry, whose X beam follows the frame's finish and whose other members do not.
  {
    const { configureSizingActive, setSizingDocument }=await import('./configure-sizing.js');
    const { EXTRUSION_BODY_FINISH }=await import('./generated-members.js');
    setProject('DS', datasetRow({id:'generated',generated:'frame',printer:{source:'host'}}));
    setSizingDocument({parts:{beam:{member:{role:'x-beam'}},pair:{member:{role:'gantry-y'}}}} as unknown as import('./configure-sizing.js').SizingDocument);
    assert.equal(configureSizingActive(), false);
    const occurrence=(occId:string)=>{
      const meshes=[EXTRUSION_BODY_FINISH,'Aluminum - Satin'].map(name=>new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({name})));
      MODEL_STATE.registry.set('occ|'+occId,{meshes,members:new Set([0]),vi:0,name:occId,comp:occId,occId});
      return meshes;
    };
    const beam=occurrence('beam'), pair=occurrence('pair'), black=oneMaterial(at(beam,0).material);
    const names=(meshes:import('three').Mesh[])=>meshes.map(mesh=>oneMaterial(mesh.material).name);
    CONFIGURATION_STATE.treeCfg.finish='N'; syncFrameScene();
    assert.deepEqual([names(beam),names(pair)], [[FRAME_CLEAR_ANODIZED_APPEARANCE,'Aluminum - Satin'],[EXTRUSION_BODY_FINISH,'Aluminum - Satin']], 'a clear build draws the X beam clear, cut ends and the Y pair as they are');
    CONFIGURATION_STATE.treeCfg.finish='B'; syncFrameScene();
    assert.equal(oneMaterial(at(beam,0).material), black, 'and black again puts the CAD\'s own material back');
    MODEL_STATE.registry.delete('occ|beam'); MODEL_STATE.registry.delete('occ|pair');
    setSizingDocument(null); setProject('DS', datasetRow({id:'generated',generated:'frame'})); disposeFrameScene(); syncFrameScene();
  }
});

// ── what the build buys, in its finish ───────────────────────────────────────
// The bill of materials and the whole-build STEP name every extrusion by the part number of the chosen finish, and a
// 1515 door, sold clear only, by the clear part with the reason.
test('the bill of materials and the STEP name each extrusion in the chosen finish', async () => {
  const { frameBuild, frameBuildLines }=await import('./frame-build.js');
  const { frameStepParts }=await import('./step-assembly/adapters/frame.js');
  const { FINISH }=await import('./step-assembly/assembler.js');
  const { instanceName }=await import('./frame-build.js');
  const instanceNameOf=(item:import('./frame-placement.js').FramePlacement)=>instanceName(item,new Map());
  const sections=Object.fromEntries(Object.entries(frameProfileFiles()).map(([id,file])=>[id,read('tests/fixtures/frame/'+file+'.profile.json') as SectionProfile]));
  const names=(finish:string)=>{
    const build=frameBuild(null,{family:'FI',vertical:'44',horizontal:'M',door:'F',doorprofile:'15',finish},null,{ownGantry:false});
    const lines=frameBuildLines(build).map(line=>line.name).filter(name=>/^EXT-/.test(name));
    const members=frameStepParts(build,sections).extrusions.filter(part=>!build.placements.some(item=>item.panel&&part.name.startsWith(instanceNameOf(item))));
    const step=new Set(members.map(part=>part.name.replace(/ \([^()]*\)$/,'')));
    assert.ok(members.every(part=>part.color===(finish==='N'?FINISH.clearBeam:undefined)),finish+': a clear member is clear in the STEP too');
    lines.forEach(name=>assert.ok(step.has(name),finish+': the STEP names '+name+' as the BOM buys it'));
    return lines.sort();
  };
  const black=['EXT-B-2020-330','EXT-B-2040-370','EXT-B-4040-370','EXT-B-4040-540'];
  assert.deepEqual(names('N'),['EXT-3-1515-335','EXT-3-1515-455',...black.map(name=>name.replace('EXT-B-','EXT-N-'))].sort());
  assert.deepEqual(names('B'),['EXT-3-1515-335','EXT-3-1515-455',...black].sort());
});

test('the pages and the STEP groups take the tree\'s own names, else the neutral ones', async () => {
  const { PRINTER_PAGE_LABELS, printerPageLabel }=await import('./frame-config.js');
  const { frameBuild }=await import('./frame-build.js');
  const { frameStepParts }=await import('./step-assembly/adapters/frame.js');
  const own=[{id:'panels',label:'Walls'},{id:'doors',label:'Hatch'}];
  assert.deepEqual(['frame','panels','doors'].map(page=>printerPageLabel(own,page)),['Frame','Walls','Hatch']);
  assert.deepEqual(['frame','panels','doors'].map(page=>printerPageLabel(null,page)),['Frame','Panels','Doors']);
  assert.equal(printerPageLabel(null,'other','Other'),'Other','a page the frame does not own is named by its caller');
  assert.equal(printerPageLabel([{id:'panels',label:' '}],'panels'),PRINTER_PAGE_LABELS.panels,'a blank name is no name');
  const sections=Object.fromEntries(Object.entries(frameProfileFiles()).map(([id,file])=>[id,read('tests/fixtures/frame/'+file+'.profile.json') as SectionProfile]));
  const build=frameBuild(null,{family:'FI'},null,{ownGantry:false});
  const groups=(tabs:typeof own|null)=>[...new Set(frameStepParts(build,sections,null,()=>null,tabs).extrusions.map(part=>String(part.group?.[0])))].sort();
  assert.deepEqual(groups(null),['Doors','Frame','Panels']);
  assert.deepEqual(groups(own),['Frame','Hatch','Walls']);
});

// ── the fixed hardware: instanced, one registry entry per part ───────────────
// Until the library is in hand a frame is drawn bare, which is every assertion
// above. Handing it in is a change of input, so the very next sync draws it.
test('the fixed hardware: instanced, one registry entry per part', () => {
  {
    const partsBefore=MODEL_STATE.registry.size;
    setFrameHardwareParts(Object.fromEntries(HARDWARE_PARTS.map(part=>[part,[{geometry:new THREE.BoxGeometry(1,1,1),appearance:HARDWARE_APPEARANCE[part]}]])));
    setConfiguration('treeCfg', {family:'FI',vertical:'20',horizontal:'20',door:'N',doorprofile:'15',brackets:'M'}); setConfiguration('cfgSize', null);
    const drawn=must(syncFrameScene(),'the frame with its hardware');
    const expected=hardwareCounts(frameHardware(buildFrameModel({family:'FI',tier:'2020',door:'none',build_x:250,build_y:250,build_z:250,top_hat_extra:0})));
    const counts=()=>Object.fromEntries(HARDWARE_PARTS.map(part=>[part,hardwareCountOf(part)]));
    assert.deepEqual(counts(), expected, 'one instance per piece of hardware the model places');
    assert.deepEqual([expected['M5x8 BHCS'],expected['M5x10 BHCS'],expected['T-nut M5'],expected['corner-single']], [76,36,108,18], 'the reference frame: 76 M5x8, 36 M5x10, 108 T-nuts, 16 corner brackets and 2 braces');
    assert.deepEqual([expected['M3x8 SHCS'],expected['T-nut M3']], [30,30], 'the rails carry one M3x8 and one M3 T-nut on every one of 2 x 15 holes');
    assert.equal(drawn.hardware, 76+36+108+18+30+30);
    assert.ok(!MODEL_STATE.registry.has('frame|hardware|M5x16 BHCS')&&!MODEL_STATE.registry.has('frame|hardware|corner-double'), 'a part the frame has none of gets no entry at all');
    const screws=entryOf('frame|hardware|M5x8 BHCS'), mesh=instanced(screws.meshes[0]);
    assert.ok(mesh.isInstancedMesh&&mesh.parent===cell);
    assert.equal(mesh.userData.partKey, 'frame|hardware|M5x8 BHCS'); assert.equal(mesh.userData.cellVi, 0);
    assert.equal(mesh.userData.noFrame, true, 'scenery to the fit, like a belt ribbon: one geometry box x one matrixWorld is wrong for instances');
    assert.deepEqual(must(mesh.userData.seat,'the screws\' seat').toArray(), [0,0,0]); assert.ok(must(mesh.userData.baseQuat,'the screws\' baseQuat').equals(new THREE.Quaternion()), 'the instances carry the placement; the mesh rests on the cell');
    assert.equal(oneMaterial(mesh.material).name, 'Steel - Satin');
    assert.equal(oneMaterial(meshOf('frame|hardware|corner-single').material).name, 'Aluminum - Bead Blasted');
    assert.ok(MODEL_STATE.matBuckets.some(bucket=>bucket.sig==='n:steel-satin'), 'the hardware materials joined the look');
    // An instance matrix is the placement, untouched: the first screw stands on the first hole of the left side panel.
    const first=new THREE.Matrix4(); mesh.getMatrixAt(0,first);
    const want=must(frameHardware(buildFrameModel({family:'FI',tier:'2020',door:'none',build_x:250,build_y:250,build_z:250,top_hat_extra:0})).find(item=>item.part==='M5x8 BHCS'),'the first M5x8');
    assert.deepEqual(first.toArray(), want.matrix);
    // The ordinary parts are counted as before: hardware adds its own entries and nothing else.
    assert.equal(partsBefore, 26); assert.equal(MODEL_STATE.registry.size, 22+6, 'FI without a door is 16 members, 2 rails and 4 panels, plus one entry per hardware part it uses');

    // A resize inside the room already given rewrites matrices and keeps the mesh...
    setConfiguration('cfgSize', {build_z:260});
    syncFrameScene();
    assert.equal(meshOf('frame|hardware|M5x8 BHCS'), mesh, 'the instanced mesh is reused');
    // ...and one past it rebuilds the mesh with more room, on the same material.
    const material=mesh.material;
    setConfiguration('cfgSize', {build_x:600,build_y:600,build_z:600});
    const grown=must(syncFrameScene(),'the 600 frame');
    const big=instanced(entryOf('frame|hardware|M5x8 BHCS').meshes[0]);
    assert.notEqual(big, mesh); assert.equal(big.material, material); assert.equal(mesh.parent, null, 'the outgrown mesh left the cell');
    assert.ok(big.count>76&&big.count<=big.instanceMatrix.count, 'a bigger build draws more screws, inside the room it was given');
    assert.equal(grown.hardware, [...HARDWARE_PARTS].reduce((sum,part)=>sum+(hardwareCountOf(part)),0));
    cell.children.forEach(child=>assert.ok((entryOf(partKeyOf(child)).meshes as import('three').Object3D[]).includes(child), 'nothing on the cell is an orphan'));

    // A flying gantry swaps the braces for the bed-support hardware.
    setConfiguration('treeCfg', {family:'FL',vertical:'44',horizontal:'24',door:'N',doorprofile:'15',brackets:'M'}); setConfiguration('cfgSize', null);
    syncFrameScene();
    assert.deepEqual(counts(), hardwareCounts(frameHardware(buildFrameModel({family:'FL',tier:'2040-4040',door:'none',build_x:250,build_y:250,build_z:250,top_hat_extra:0}))));
    assert.equal(counts()['corner-cube'], 4); assert.equal(counts()['corner-double'], 12, 'twelve on a flying frame: the four bottom along-y ones are where the Z rails go');
    assert.equal(counts()['corner-single'], 0);
    assert.equal(counts()['M3x8 SHCS'], 90, 'and six rails at fifteen holes each');
    assert.ok(!MODEL_STATE.registry.has('frame|hardware|corner-single'), 'no brace, no entry');

    setConfiguration('treeCfg', {family:'FI',vertical:'20',horizontal:'20',door:'N',doorprofile:'15',brackets:'N'});
    syncFrameScene();
    assert.deepEqual([counts()['M5x8 BHCS'],counts()['M5x10 BHCS'],counts()['T-nut M5'],counts()['corner-single']], [76,4,76,2],
      'FI 2020 with brackets None: 76 panel screws, the two rear braces and their 4 M5x10, 72 + 4 T-nuts');
    assert.deepEqual(counts(), hardwareCounts(frameHardware(buildFrameModel({family:'FI',tier:'2020',door:'none',brackets:'none',build_x:250,build_y:250,build_z:250,top_hat_extra:0}))));
    CONFIGURATION_STATE.treeCfg.brackets='M';
    syncFrameScene();
    assert.equal(counts()['corner-single'], 18, 'and picking corner brackets back brings the sixteen back');
    cell.children.forEach(child=>assert.ok((entryOf(partKeyOf(child)).meshes as import('three').Object3D[]).includes(child), 'nothing on the cell is an orphan'));
  }
});

// ── a pick that ADDS parts shows them, on the pick that made them ────────────
// The bug this pins: after a config change the selected parts did not load.
// Switching from fixed gantry to flying gantry left the difference unloaded,
// and only changing another unrelated toggle loaded the additional extrusions
// and the rest.
//
// The cause was an ORDER one, and it is what this pins. A build spec's `keep`
// is, for a project whose rows carry no occurrence ids, a CENSUS OF THE
// REGISTRY: every entry that is a member of the variants the winning rows
// select (core/build-resolve.ts buildSpecFromMatrix). On a generated project
// the parts of the build being applied do not exist when that census is taken -
// they are minted by syncFrameScene INSIDE setBuildState, after ST.BUILD is
// set - so every instance the pick added was missing from `keep`, and
// `meshInBuild` read it as "not in this build" and left it invisible. The next
// pick censused a registry that already held it, which is exactly the unrelated
// toggle that had to be pressed. The fix retakes the census in the same seam, once the
// parts exist; nothing calls the sync a second time.
test('a pick that adds parts shows them, on the pick that made them', async () => {
  {
    const { buildSpecFromMatrix }=await import('./build-resolve.js');
    const { applyBuildVisibility }=await import('./sequence.js');
    setModel('variants', [{vi:0,vkey:'generated',label:'generated'}]);
    const apply=(cfg:BuildConfig)=>{
      setConfiguration('treeCfg', {...cfg});
      setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
      applyBuildVisibility();
    };
    const shown=()=>[...MODEL_STATE.registry.entries()].filter(([key])=>key.startsWith(FRAME_KEY_PREFIX)&&!key.startsWith('frame|hardware|'))
      .filter(([,entry])=>entry.meshes.every(mesh=>mesh.visible)).map(([key])=>key).sort();
    const wanted=(cfg:BuildConfig)=>framePlacements(buildFrameModel(frameInputFromConfig(tree,cfg,CONFIGURATION_STATE.cfgSize))).map(frameInstanceKey).sort();
    const fixed={family:'FI',vertical:'20',horizontal:'20',door:'E',doorprofile:'15',brackets:'M'};
    setConfiguration('cfgSize', null);
    apply(fixed);
    assert.deepEqual(shown(), wanted(fixed), 'the opening build draws every part it has');
    // ONE pick, and then look: the flying gantry's two bed supports are new.
    const flying={...fixed,family:'FL'};
    apply(flying);
    assert.deepEqual(shown(), wanted(flying), 'one pick to a flying gantry shows the bed supports it just added');
    // ...and back, where the gantry pair and the rear pair are the new ones.
    apply(fixed);
    assert.deepEqual(shown(), wanted(fixed), 'and one pick back shows the gantry and rear members');
    // A door is five parts at once, and the brackets are instanced rather than meshed.
    apply({...fixed,door:'N'});
    apply(fixed);
    assert.deepEqual(shown(), wanted(fixed), 'a door put back on shows its four members and its panel');
    assert.deepEqual(
      Object.fromEntries(HARDWARE_PARTS.map(part=>[part,hardwareCountOf(part)])),
      hardwareCounts(frameHardware(buildFrameModel(frameInputFromConfig(tree,CONFIGURATION_STATE.treeCfg,CONFIGURATION_STATE.cfgSize)))),
      'and every instanced count is the one this configuration asks for');
    setModel('variants', []);
  }
});

// ── the panel stack and the spacing, through the same seam ───────────────────
// Gaskets, a 5 mm panel, stacks of 3 / 5 / 7 mm on
// M5x8 / M5x10 / M5x12, and a tighter spacing. Each is ONE pick, and what it
// adds has to show on that pick - a gasket ring is a generated mesh, and the
// M5x12 a hardware PART that a 7 mm stack brings in without adding a single
// generated mesh, which the census has to count all the same.
test('the panel stack and the spacing, through the same seam', async () => {
  {
    const { buildSpecFromMatrix }=await import('./build-resolve.js');
    const { applyBuildVisibility }=await import('./sequence.js');
    setModel('variants', [{vi:0,vkey:'generated',label:'generated'}]);
    const apply=(cfg:BuildConfig)=>{ setConfiguration('treeCfg', {...cfg}); setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg)); applyBuildVisibility(); };
    const visible=(key:string)=>{ const entry=MODEL_STATE.registry.get(key); return !!entry&&entry.meshes.every(mesh=>mesh.visible); };
    const counts=()=>Object.fromEntries(HARDWARE_PARTS.map(part=>[part,hardwareCountOf(part)]));
    const modelCounts=()=>hardwareCounts(frameHardware(buildFrameModel(frameInputFromConfig(tree,CONFIGURATION_STATE.treeCfg,CONFIGURATION_STATE.cfgSize))));
    const base={family:'FI',vertical:'20',horizontal:'20',door:'E',doorprofile:'15',brackets:'M',panel:'3',gasket:'N',spacing:'S'};
    setConfiguration('cfgSize', null);
    apply(base);
    assert.equal([...MODEL_STATE.registry.keys()].filter(key=>key.startsWith('frame|gasket')).length, 0, 'no gasket and no strip by default');

    // The look the Builder boots with: the Builder material library, and a generated
    // project's binding of "Gasket (2mm)" to its "Cork".
    const library=read('variants/_look/_global.json') as LookDocument;
    const priorBindings=MODEL_STATE.MATERIAL_BINDINGS, priorReferences=SETTINGS_STATE.MATERIAL_REFERENCE_DOC;
    setModel('MATERIAL_BINDINGS', {'n:gasket-2mm':'n:cork'});
    setSettings('MATERIAL_REFERENCE_DOC', library);
    assert.deepEqual([must(library.materialNames,'the library\'s names')['n:cork'],must(library.mats,'the library\'s materials')['n:cork']], ['Cork',{color:[0.4621,0.2542,0.1022],metal:0,rough:0.9,opacity:1}], 'the library carries a Cork: warm tan, fully rough, no metal');

    apply({...base,gasket:'2'});
    const rings=[...MODEL_STATE.registry.keys()].filter(key=>key.startsWith('frame|gasket|')).sort();
    assert.deepEqual(rings, ['frame|gasket|back|rear','frame|gasket|side-left|left','frame|gasket|side-right|right','frame|gasket|top|top'], 'one ring per panel, never the door');
    rings.forEach(key=>assert.ok(visible(key), key+' shows on the ONE pick that made it'));
    // One gasket strip under each FI side
    // panel's gantry row, on the same pick.
    const strips=[...MODEL_STATE.registry.keys()].filter(key=>key.startsWith('frame|gasket-strip|')).sort();
    assert.deepEqual(strips, ['frame|gasket-strip|side-left|left','frame|gasket-strip|side-right|right'], 'one strip per side panel, and nowhere else');
    strips.forEach(key=>assert.ok(visible(key), key+' shows on the ONE pick that made it'));
    assert.equal(entryOf('frame|gasket-strip|side-left|left').name, 'Gasket strip 370x20', 'called what the BOM buys it as');
    [...rings,...strips].forEach(key=>{
      const material=standardMaterial(meshOf(key).material);
      assert.equal(material.name, FRAME_GASKET_APPEARANCE, key+': under the gasket\'s own name');
      assert.deepEqual([material.color.r,material.color.g,material.color.b].map(value=>Math.round(value*1e4)/1e4), [0.4621,0.2542,0.1022], key+': cork, the library\'s colour');
      assert.deepEqual([material.metalness,material.roughness], [0,0.9], key+': no metal, fully rough');
    });
    assert.equal(entryOf('frame|gasket|side-left|left').name, 'Gasket 410x500', 'called what the BOM buys it as');
    const cork=MODEL_STATE.matBuckets.find(bucket=>bucket.sig==='n:cork');
    assert.ok(cork&&cork.label==='Cork', 'the gasket material joined the look as the library\'s Cork');
    assert.ok(!MODEL_STATE.matBuckets.some(bucket=>bucket.sig==='n:gasket-2mm'), 'bound, not a bucket of its own');
    assert.equal(cork.mats.length, rings.length+strips.length, 'ring and strip in the one bucket');
    apply({...base,gasket:'2',family:'FL'});
    assert.deepEqual([...MODEL_STATE.registry.keys()].filter(key=>key.startsWith('frame|gasket-strip|')), [], 'a flying gantry has no gantry row, so no strip');
    apply({...base,gasket:'2'});
    assert.deepEqual(counts(), modelCounts(), '3 + 2: every panel screw is an M5x10');
    assert.equal(counts()['M5x8 BHCS'], 0);

    apply({...base,gasket:'2',panel:'5'});
    assert.ok(visible('frame|hardware|M5x12 BHCS'), 'the 7 mm stack\'s M5x12 shows on the one pick that brought it in');
    assert.deepEqual(counts(), modelCounts(), '5 + 2: every panel screw is an M5x12');
    assert.equal(counts()['M5x12 BHCS'], 76);

    apply({...base,spacing:'T'});
    assert.deepEqual(counts(), modelCounts(), 'the tight spacing draws exactly the screws and T-nuts the model counts');
    assert.ok(must(counts()['M5x8 BHCS'],'the M5x8 count')>76&&!MODEL_STATE.registry.has('frame|hardware|M5x12 BHCS')&&[...rings,...strips].every(key=>!MODEL_STATE.registry.has(key)),
      'more screws, and the M5x12, the gaskets and the strips left with their stack');
    apply(base);
    assert.deepEqual(counts()['M5x8 BHCS'], 76, 'and the default is the reference frame again');

    // PANEL COVERAGE, through the same seam. Full cover
    // is ONE pick on a 40 mm frame: the four plates are replaced by bigger ones
    // with the zigzag on them, the rings come back with mixed bands and their own
    // BOM names, and not one screw is added - the hardware counts have to stay
    // the standard frame's, which is what the zigzag was chosen for.
    {
      const mixed={...base,vertical:'44',horizontal:'24'};
      apply(mixed);
      const plateKey=(role:string)=>entryOf('frame|panel|'+role+(role==='back'?'|rear':role==='top'?'|top':'|left'));
      const standardPlates=['side-left','back','top'].map(role=>at(plateKey(role).meshes,0).geometry.uuid);
      assert.deepEqual(counts(), modelCounts(), 'a standard 2040-4040 frame first');
      apply({...mixed,coverage:'F'});
      assert.deepEqual(counts(), modelCounts(), 'full cover draws exactly the screws and T-nuts the model counts');
      assert.equal(counts()['M5x8 BHCS'], 76, 'which is the standard frame\'s 76 - the zigzag moves screws, it does not add them');
      assert.ok(['side-left','back','top'].every((role,index)=>at(plateKey(role).meshes,0).geometry.uuid!==standardPlates[index]),
        'every plate took new geometry on the pick: they are bigger panels with their holes on two lines');
      const wanted=framePlacements(buildFrameModel(frameInputFromConfig(tree,CONFIGURATION_STATE.treeCfg,CONFIGURATION_STATE.cfgSize))).map(frameInstanceKey).sort();
      assert.deepEqual([...MODEL_STATE.registry.keys()].filter(key=>key.startsWith(FRAME_KEY_PREFIX)&&!key.startsWith(FRAME_KEY_PREFIX+'hardware|')).sort(), wanted,
        'and the instance list is unchanged: full cover changes what a panel IS, never how many there are');
      apply({...mixed,coverage:'F',gasket:'2'});
      assert.equal(entryOf('frame|gasket|side-left|left').name, 'Gasket 450x500 ring 40/20',
        'a full-cover wall ring is 40 down its legs and 20 across its ends, and says so');
      assert.equal(entryOf('frame|gasket|top|top').name, 'Gasket 450x450 ring 40/40', 'while the top ring is 40 all round');
      assert.notEqual(meshOf('frame|gasket|side-left|left').geometry.uuid, meshOf('frame|gasket|top|top').geometry.uuid,
        'and the two are separate geometry, although at this build they share an outline');
      assert.equal(entryOf('frame|gasket-strip|side-left|left').name, 'Gasket strip 370x20',
        'the gantry-row strip is untouched: the gantry member shows the panel its 20 mm face, full cover or not');
      apply(base);
      apply({...base,top_panel:'N'});
      assert.equal(MODEL_STATE.registry.has('frame|panel|top|top'), false, 'top_panel N removes the top panel mesh from the scene');
      assert.equal(MODEL_STATE.registry.has('frame|panel|side-left|left'), true, 'side panels remain in the scene');
      assert.equal(MODEL_STATE.registry.has('frame|panel|back|rear'), true, 'back panel remains in the scene');
      assert.deepEqual(counts(), modelCounts(), 'hardware counts drop the top panel fasteners in the scene');
      apply({...base,top_panel:'Y'});
      assert.equal(MODEL_STATE.registry.has('frame|panel|top|top'), true, 'switching top_panel back to Y restores the top panel mesh');
      assert.deepEqual(counts(), modelCounts());
    }
    cell.children.forEach(child=>assert.ok((entryOf(partKeyOf(child)).meshes as import('three').Object3D[]).includes(child), 'nothing on the cell is an orphan'));
    setModel('MATERIAL_BINDINGS', priorBindings); setSettings('MATERIAL_REFERENCE_DOC', priorReferences);
    setModel('variants', []);
  }
});

// Leaving the project takes every generated part with it.
test('leaving the project takes every generated part with it', () => {
  setProject('DS', datasetRow({id:'example'}));
  setBuildState(null);
  assert.equal(MODEL_STATE.registry.size, 0); assert.equal(cell.children.length, 0); assert.equal(frameSceneBox(), null);
  disposeFrameScene();
});
