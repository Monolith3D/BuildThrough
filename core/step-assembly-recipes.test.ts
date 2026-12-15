import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { MatrixDocument } from './build-resolve.js';
import type { SizingDocument } from './configure-sizing.js';
import type { SectionProfile } from './frame-geometry.js';
import type { MemberSpec } from './generated-members.js';
import type { CadRecipe, CadRecipeInstance, ConfigureSequence, ManifestPart, RecipeVersionOverlay } from './step-assembly/adapter.js';
import { at, must } from './checked.js';

globalThis.location = ({ search: '?builder=1', pathname: '/builder.html', hostname: 'localhost', href: 'http://localhost:8785/builder.html' }) as unknown as Location;

const { setMatrix } = await import('./state-matrix.js');
const { setProject } = await import('./state-project.js');
const { setModel } = await import('./state-model.js');
const { datasetRow } = await import('./state-doubles.support.ts');
const { effectiveMatrixMm } = await import('./placement.js');
const { railHoles } = await import('./frame-model.js');
const { tangentFromWraps } = await import('./belt-driver/path_solver.js');
const {
  RECIPE_LINK,
  applyRecipeOverlay,
  configureHidden,
  fetchRowRecipes,
  isCadRecipe,
  isRecipeVersionOverlay,
  recipePartLink,
  recipeVersionLink,
  rowStepLink,
  subassemblyFileLabel,
  subassemblyFolderLabel,
} = await import('./step-assembly/adapter.js');
const { checkDatasetRow, RECIPE_VERSION_RE } = await import('./dataset-schema.js');
const { IDENTITY, multiply } = await import('./step-assembly/assembler.js');
const { invertRigid } = await import('./step-assembly/step-structure.js');
const { captureStepAssemblyContext, linksStepFiles, LOCAL_RECIPE_VERSION_PARAM, SOURCE_MIRROR, stepSourceUrl } = await import('./step-assembly/client.js');
const {
  SIZED_SUBASSEMBLY_GROUPS,
  sizedSubassembliesAdapter,
  sizedSubassembliesStepManifest,
} = await import('./step-assembly/adapters/sized-subassemblies.js');
const { stationFilesAdapter, stationFilesStepManifest } = await import('./step-assembly/adapters/station-files.js');
const { matrixBuildConfigs } = await import('./build-lanes.js');

const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const near = (a: readonly number[], b: readonly number[], tol = 1e-6): boolean =>
  a.length === b.length && a.every((v, i) => Math.abs(v - at(b, i)) <= tol);
const translationOf = (m: readonly number[]): [number, number, number] => [at(m, 3), at(m, 7), at(m, 11)];
const translationMatrix = (x: number, y: number, z: number): number[] => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const sourceUrl = (url: string): string | null => stepSourceUrl(url, false, null);

function syntheticBeltReference() {
  const n0 = { id: 'front_left_pulley', center_mm: [-120, -120] as [number, number], radius_mm: 8 };
  const n1 = { id: 'rear_left_pulley', center_mm: [-120, 120] as [number, number], radius_mm: 8 };
  const n2 = { id: 'carriage_clamp', center_mm: [0, 120] as [number, number], radius_mm: 5 };
  return {
    nodes: [n0, n1, n2],
    topology: {
      tangents: [
        tangentFromWraps(n0, n1, 'cw', 'cw'),
        tangentFromWraps(n1, n2, 'cw', 'cw'),
      ],
      arcsByNode: {
        rear_left_pulley: { direction: 'cw' as const, fitErrorMm: 0 },
      },
    },
  };
}

test('recipePartLink resolves part STEPs for top-level repos, nested project folders, relative links, and local ?stepSource URLs', () => {
  const motionLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/Front_left/Printed_2WD_FL_6mm.json';
  const kitLink = 'https://github.com/ExampleOrg/Hardware_Kits/blob/main/CAD/Recipes/Z_joint/Kit_Hybrid_FL_9mm_A.json';
  const nestedLink = 'https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/CAD/Recipes/compact_panel_mount.json';
  const rawNestedLink = 'https://raw.githubusercontent.com/ExampleOrg/Addons/main/Duct_Pack/CAD/Recipes/wide_fixed_mount.json';
  const localTopLink = 'http://127.0.0.1:8801/Motion_CAD/CAD/Recipes/Front_left/Printed_2WD_FL_6mm.json';
  const localNestedLink = 'http://127.0.0.1:8801/Addons/Duct_Pack/CAD/Recipes/compact_panel_mount.json';

  assert.equal(
    recipePartLink(motionLink, 'CAD/Parts/FDM printed/[a]_Front_left_idler.step'),
    'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Parts/FDM%20printed/%5Ba%5D_Front_left_idler.step',
  );
  assert.equal(
    stepSourceUrl(recipePartLink(motionLink, 'CAD/Parts/FDM printed/Motor mount.step'), true, 'http://127.0.0.1:8801/'),
    'http://127.0.0.1:8801/Motion_CAD/CAD/Parts/FDM%20printed/Motor%20mount.step',
  );
  assert.equal(
    recipePartLink(kitLink, 'CAD/Parts/CNC milled/KIT9-ZJA.step'),
    'https://github.com/ExampleOrg/Hardware_Kits/blob/main/CAD/Parts/CNC%20milled/KIT9-ZJA.step',
  );
  assert.equal(
    recipePartLink(nestedLink, 'CAD/Parts/Metal printed/compact_duct.step'),
    'https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/CAD/Parts/Metal%20printed/compact_duct.step',
  );
  assert.equal(
    stepSourceUrl(recipePartLink(nestedLink, 'CAD/Parts/Metal printed/compact_duct.step'), false, null),
    SOURCE_MIRROR + 'ExampleOrg/Addons/main/Duct_Pack/CAD/Parts/Metal%20printed/compact_duct.step',
  );
  assert.equal(
    stepSourceUrl(recipePartLink(nestedLink, 'CAD/Parts/Metal printed/compact_duct.step'), true, 'http://127.0.0.1:8801'),
    'http://127.0.0.1:8801/Addons/Duct_Pack/CAD/Parts/Metal%20printed/compact_duct.step',
  );
  assert.equal(
    recipePartLink(rawNestedLink, 'CAD/Parts/Sheet metal/wide_plate_3mm.step'),
    'https://raw.githubusercontent.com/ExampleOrg/Addons/main/Duct_Pack/CAD/Parts/Sheet%20metal/wide_plate_3mm.step',
  );
  assert.equal(
    recipePartLink(localTopLink, 'CAD/Parts/Standard/M3x8 SHCS.step'),
    'http://127.0.0.1:8801/Motion_CAD/CAD/Parts/Standard/M3x8%20SHCS.step',
  );
  assert.equal(
    recipePartLink(localNestedLink, 'CAD/Parts/Metal printed/compact_duct.step'),
    'http://127.0.0.1:8801/Addons/Duct_Pack/CAD/Parts/Metal%20printed/compact_duct.step',
  );
  assert.equal(
    recipePartLink('CAD/Recipes/Front_left/Printed_2WD_FL_6mm.json', 'CAD/Parts/Standard/M3x8 SHCS.step'),
    'CAD/Parts/Standard/M3x8%20SHCS.step',
  );

  assert.equal(RECIPE_LINK.test(motionLink), true);
  assert.equal(RECIPE_LINK.test(nestedLink), true);
  assert.equal(RECIPE_LINK.test('https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Front_left/Printed_2WD_FL_6mm.step'), false);
  assert.equal(rowStepLink({ files: [{ url: 'https://github.com/ExampleOrg/Motion_CAD/blob/main/STLs/a.stl' }, { url: motionLink }] }), motionLink);
  assert.equal(subassemblyFileLabel(motionLink), 'Printed 2WD FL 6mm');
  assert.equal(subassemblyFolderLabel(motionLink), 'Front left');
  assert.equal(subassemblyFileLabel(nestedLink), 'compact panel mount');
  assert.equal(subassemblyFolderLabel(nestedLink), 'CAD');
});

test('linksStepFiles recognizes CAD/Recipes/*.json matrices without legacy STEP links', () => {
  const recipeOnly = {
    rows: [
      { files: [{ url: 'https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/STLs/compact_duct.stl' }] },
      { files: [{ url: 'https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/CAD/Recipes/compact_panel_mount.json' }] },
    ],
  };
  assert.equal(linksStepFiles(recipeOnly), true);
  assert.equal(linksStepFiles({ rows: [{ files: [{ url: 'files/CAD/Recipes/compact_panel_mount.json' }] }] }, 'https://builder.example.test/builder'), true);
  assert.equal(linksStepFiles({ rows: [{ files: [{ url: 'https://other.example.test/CAD/Recipes/compact_panel_mount.json' }] }] }, 'https://builder.example.test/builder'), false);
  assert.equal(linksStepFiles({ rows: [{ files: [{ url: 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/other.json' }] }] }), false);
});

test('applyRecipeOverlay composes version chains with wildcard partSwaps and recipeOverrides', () => {
  const baseXY: CadRecipe = {
    format: 'cad-recipe-v1',
    recipe: 'XY_left/Printed_AWD_9mm',
    station: 'XY_left',
    variant: 'Printed_AWD_9mm',
    channel: 'public',
    status: 'released',
    parts: { 'XY_joint_lower_r15': 1, 'M3x8 SHCS': 2, 'Old_spacer': 1 },
    files: {
      'XY_joint_lower_r15': 'CAD/Parts/FDM printed/XY_joint_lower_r15.step',
      'M3x8 SHCS': 'CAD/Parts/Standard/M3x8 SHCS.step',
      'Old_spacer': 'CAD/Parts/FDM printed/Old_spacer.step',
    },
    instances: [
      { part: 'XY_joint_lower_r15', name: 'XY_joint_lower_r15:1', group: 'Body', m: translationMatrix(10, 20, 30) },
      { part: 'M3x8 SHCS', name: 'M3x8 SHCS:1', group: 'Hardware/Screws', m: translationMatrix(1, 2, 3) },
      { part: 'M3x8 SHCS', name: 'M3x8 SHCS:2', group: 'Hardware/Screws', m: translationMatrix(4, 5, 6) },
      { part: 'Old_spacer', name: 'Old_spacer:1', m: translationMatrix(0, 0, 5) },
    ],
  };
  const untouchedFront: CadRecipe = {
    format: 'cad-recipe-v1',
    recipe: 'Front_left/Printed_AWD_FL_9mm',
    station: 'Front_left',
    variant: 'Printed_AWD_FL_9mm',
    channel: 'public',
    status: 'released',
    parts: { 'Front_mount_r15': 1, 'M3x8 SHCS': 1 },
    files: {
      'Front_mount_r15': 'CAD/Parts/FDM printed/Front_mount_r15.step',
      'M3x8 SHCS': 'CAD/Parts/Standard/M3x8 SHCS.step',
    },
    instances: [
      { part: 'Front_mount_r15', name: 'Front_mount_r15:1', m: [...IDENTITY] },
      { part: 'M3x8 SHCS', name: 'M3x8 SHCS:1', m: translationMatrix(0, 0, 10) },
    ],
  };

  assert.equal(isCadRecipe(baseXY), true);
  assert.equal(isCadRecipe({ recipe: 'bad', files: [], instances: [] }), false);

  const v15Public: RecipeVersionOverlay = {
    format: 'recipe-version-v1',
    version: '1.5-public',
    channel: 'public',
    extends: null,
    partSwaps: [],
    recipeOverrides: {},
  };
  const v16Dev: RecipeVersionOverlay = {
    format: 'recipe-version-v1',
    version: '1.6-dev',
    channel: 'dev',
    extends: '1.5-public',
    partSwaps: [
      {
        matchRecipes: ['XY_*/Printed_*', 'XY_?/Sheet_*', '[!F]*/Special_*'],
        replacePart: 'XY_joint_lower_r15',
        withPart: 'XY_joint_lower_r16',
        file: 'CAD/Parts/FDM printed/XY_joint_lower_r16.step',
        transform: translationMatrix(0, 0, 1.5),
        renameInstance: true,
        status: 'in-dev',
      },
    ],
    recipeOverrides: {
      'XY_left/Printed_AWD_9mm': {
        removeParts: ['Old_spacer'],
        addInstances: [
          { part: 'M3_washer', name: 'M3_washer:1', group: 'Hardware', m: translationMatrix(1, 2, 2.5) },
        ],
        files: {
          'M3_washer': 'CAD/Parts/Standard/M3_washer.step',
        },
        notes: 'Double washer stack replaces legacy spacer.',
      },
    },
  };

  const snapshotBefore = JSON.stringify(baseXY);
  const xyPublic = applyRecipeOverlay(baseXY, [v15Public]);
  assert.equal(xyPublic.version, '1.5-public');
  assert.equal(xyPublic.channel, 'public');
  assert.equal(xyPublic.status, 'released');
  assert.deepEqual(xyPublic.resolvedFromVersions, ['1.5-public']);
  assert.deepEqual(xyPublic.parts, { 'M3x8 SHCS': 2, 'Old_spacer': 1, 'XY_joint_lower_r15': 1 });

  const xyDev = applyRecipeOverlay(baseXY, [v15Public, v16Dev]);
  assert.equal(JSON.stringify(baseXY), snapshotBefore, 'applyRecipeOverlay does not mutate input');
  assert.equal(xyDev.version, '1.6-dev');
  assert.equal(xyDev.channel, 'dev');
  assert.equal(xyDev.status, 'in-dev');
  assert.equal(xyDev.notes, 'Double washer stack replaces legacy spacer.');
  assert.deepEqual(xyDev.resolvedFromVersions, ['1.5-public', '1.6-dev']);
  assert.deepEqual(xyDev.parts, { 'M3_washer': 1, 'M3x8 SHCS': 2, 'XY_joint_lower_r16': 1 });
  assert.deepEqual(Object.keys(xyDev.files), ['M3_washer', 'M3x8 SHCS', 'XY_joint_lower_r16']);
  assert.equal(xyDev.files['XY_joint_lower_r16'], 'CAD/Parts/FDM printed/XY_joint_lower_r16.step');
  assert.equal(xyDev.files['XY_joint_lower_r15'], undefined);
  assert.equal(xyDev.files['Old_spacer'], undefined);
  const swapped = must(xyDev.instances.find(i => i.part === 'XY_joint_lower_r16'), 'swapped XY joint');
  assert.equal(swapped.name, 'XY_joint_lower_r16:1');
  assert.deepEqual(swapped.m, translationMatrix(10, 20, 31.5));

  const frontDev = applyRecipeOverlay(untouchedFront, [v15Public, v16Dev]);
  assert.equal(frontDev.version, '1.6-dev');
  assert.equal(frontDev.channel, 'dev');
  assert.equal(frontDev.status, 'released', 'untouched station keeps released status');
  assert.deepEqual(frontDev.parts, { 'Front_mount_r15': 1, 'M3x8 SHCS': 1 });
  assert.deepEqual(frontDev.files, untouchedFront.files);
  assert.deepEqual(frontDev.instances, untouchedFront.instances);

  const replaced = applyRecipeOverlay(untouchedFront, [{
    version: '1.7-test',
    recipeOverrides: {
      'Front_left/Printed_AWD_FL_9mm': {
        replaceInstances: [{ part: 'New_only', name: 'New_only:1', m: [...IDENTITY] }],
        files: { 'New_only': 'CAD/Parts/FDM printed/New_only.step', 'Unused_part': 'CAD/Parts/Standard/Unused.step' },
        status: 'experimental',
      },
    },
  }]);
  assert.equal(replaced.status, 'experimental');
  assert.deepEqual(replaced.parts, { 'New_only': 1 });
  assert.deepEqual(replaced.files, { 'New_only': 'CAD/Parts/FDM printed/New_only.step' });
});

test('fetchRowRecipes loads winning recipe links in parallel and applies version overlays', async () => {
  const xyLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/XY_left/Printed_AWD_9mm.json';
  const unusedLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/Rear_left/Unused.json';
  const baseXY: CadRecipe = {
    recipe: 'XY_left/Printed_AWD_9mm',
    status: 'released',
    files: { 'Old': 'CAD/Parts/FDM printed/Old.step' },
    instances: [{ part: 'Old', name: 'Old:1', m: [...IDENTITY] }],
  };
  const overlay: RecipeVersionOverlay = {
    version: '1.6-dev',
    channel: 'dev',
    partSwaps: [{
      matchRecipes: 'XY_*/Printed_*',
      replacePart: 'Old',
      withPart: 'New',
      file: 'CAD/Parts/FDM printed/New.step',
      renameInstance: true,
      status: 'in-dev',
    }],
  };
  const matrix = {
    rows: [
      { id: 'win-xy', kind: 'subassembly', files: [{ url: xyLink }] },
      { id: 'lose-rear', kind: 'subassembly', files: [{ url: unusedLink }] },
    ],
  } as unknown as NonNullable<Parameters<typeof fetchRowRecipes>[0]['matrix']>;
  const requested: string[] = [];
  const fetched = await fetchRowRecipes(
    {
      matrix,
      sourceUrl,
      fetchJson: async (url: string) => {
        requested.push(url);
        return baseXY;
      },
    },
    { config: {}, rows: ['win-xy'] },
    [overlay],
  );
  assert.deepEqual(requested, [must(sourceUrl(xyLink), 'xy raw url')]);
  const resolved = must(fetched.get(xyLink), 'resolved XY recipe');
  assert.equal(resolved.status, 'in-dev');
  assert.deepEqual(resolved.parts, { 'New': 1 });
  assert.equal(resolved.files['New'], 'CAD/Parts/FDM printed/New.step');
  assert.equal(fetched.has(unusedLink), false);
});

function buildSizedSubassemblyFixture() {
  const sections: Record<string, SectionProfile> = {
    '2020': read('tests/fixtures/frame/2020.profile.json') as SectionProfile,
    'rail-12': read('tests/fixtures/frame/rail-12.profile.json') as SectionProfile,
  };
  const members: MemberSpec[] = [
    {
      comp: 'X_beam',
      kind: 'extrusion',
      profile: '2020',
      lengthMm: 330,
      rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      translationMm: [0, 0, 0],
      cadBoundsMm: { min: [-10, -10, 0], max: [10, 10, 330] },
      finish: { body: 'Black', cutEnd: 'Satin' },
    },
    {
      comp: 'X_rail',
      kind: 'rail',
      profile: 'rail-12',
      lengthMm: 300,
      holes: { pitchMm: 25, throughDiaMm: 3.5, counterboreDiaMm: 6, counterboreDepthMm: 3.5, leadInChamferMm: 0.4 },
      rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      translationMm: [0, 0, 0],
      cadBoundsMm: { min: [-6, -4, 0], max: [6, 4, 300] },
      finish: { body: 'Steel', cutEnd: 'Steel' },
    },
  ];
  const baseHoles = railHoles(300, 25).map(h => h - 150);
  const parts: ManifestPart[] = [
    { occId: 'occ-fl', comp: 'Front_left_mount', path: 'Front left:1+Front_left_mount:1', m: translationMatrix(-100, -100, 0), c: [-100, -100, 0] },
    { occId: 'occ-zj-fl', comp: 'Z_joint_block', path: 'Front left Z joint:1+Z_joint_block:1', m: translationMatrix(-100, -100, 50), c: [-100, -100, 50] },
    { occId: 'occ-zj-rr', comp: 'Z_joint_block', path: 'Rear right Z joint:1+Z_joint_block:1', m: translationMatrix(100, 100, 50), c: [100, 100, 50] },
    { occId: 'occ-xend', comp: 'X_endstop_body', path: 'X endstop:1+X_endstop_body:1', m: translationMatrix(-120, 0, 20), c: [-120, 0, 20] },
    { occId: 'occ-x-beam', comp: 'X_beam', path: 'Extrusions:1+_X-extrusion_assembly:1+X_beam:1', m: translationMatrix(0, 23.5, 0), c: [0, 23.5, 0] },
    { occId: 'occ-x-rail', comp: 'X_rail', path: 'Extrusions:1+_X-extrusion_assembly:1+X_rail:1', m: translationMatrix(0, 9.5, 0), c: [0, 9.5, 0] },
    { occId: 'occ-x-carriage', comp: 'Carriage_block', path: 'Extrusions:1+_X-extrusion_assembly:1+Carriage_block:1', m: translationMatrix(0, 9.5, 5), c: [0, 9.5, 5] },
    ...baseHoles.map((hx, idx): ManifestPart => ({
      occId: `occ-x-screw-${idx}`,
      comp: '_M3x8 SHCS',
      path: `Extrusions:1+_X-extrusion_assembly:1+_M3x8 SHCS:${idx + 1}`,
      m: translationMatrix(hx, 9.5, 2),
      c: [hx, 9.5, 2],
    })),
  ];
  const partRules: SizingDocument['parts'] = {
    'occ-x-beam': { member: { family: '*', role: 'x-beam', lengthMm: 330 } },
    'occ-x-rail': { member: { family: '*', role: 'x-rail', lengthMm: 300 } },
    'occ-x-carriage': { station: 'x_carriage' },
  };
  baseHoles.forEach((_, idx) => { partRules[`occ-x-screw-${idx}`] = { hole: idx }; });
  const beltRef = syntheticBeltReference();
  const sizing: SizingDocument = {
    schema: 1,
    baselineMm: 250,
    containers: {
      'Front left': { station: 'front_left' },
      'Front left Z joint': { station: 'z_joint', corner: 'front_left' },
      'Rear right Z joint': { station: 'z_joint', corner: 'rear_right' },
      'X endstop': { station: 'x_endstop' },
    },
    parts: partRules,
    belts: { awd: beltRef, '2wd': beltRef },
  };

  const frontStep = 'https://github.com/ExampleOrg/Hardware_Kits/blob/main/CAD/Front_left/Kit_AWD_FL_9mm.step';
  const zJointStep = 'https://github.com/ExampleOrg/Hardware_Kits/blob/main/CAD/Z_joint/Kit_Hybrid_FL_9mm_A.step';
  const xEndstopStep = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/X_endstop/X_endstop.step';
  const xExtrusionStep = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Extrusions/X_extrusion.step';

  const makeMatrix = (toRecipe: boolean): MatrixDocument => {
    const convert = (url: string): string => toRecipe ? url.replace(/\/CAD\/(.+)\.step$/i, '/CAD/Recipes/$1.json') : url;
    return {
      schema: 2,
      axes: [
        { id: 'type', label: 'Type', values: [{ code: 'FL', label: 'Flying', default: true }] },
        { id: 'drive', label: 'Drive', values: [{ code: 'A', label: 'AWD', default: true }] },
        { id: 'belt', label: 'Belt', values: [{ code: '9', label: '9 mm', default: true }] },
      ],
      sections: [
        { id: 'sec-fl', label: 'Front left' },
        { id: 'sec-zj-fl', label: 'Front left Z joint' },
        { id: 'sec-zj-rr', label: 'Rear right Z joint' },
        { id: 'sec-xend', label: 'X endstop' },
        { id: 'sec-ext', label: 'Extrusions' },
      ],
      rows: [
        { id: 'row-fl', name: 'Front left kit', section: 'sec-fl', cells: { type: { FL: 'need' } }, occurrences: ['occ-fl'], files: [{ url: convert(frontStep) }] },
        { id: 'row-zj-fl', name: 'Z joint FL', section: 'sec-zj-fl', cells: { type: { FL: 'need' } }, occurrences: ['occ-zj-fl'], files: [{ url: convert(zJointStep) }] },
        { id: 'row-zj-rr', name: 'Z joint RR', section: 'sec-zj-rr', cells: { type: { FL: 'need' } }, occurrences: ['occ-zj-rr'], files: [{ url: convert(zJointStep) }] },
        { id: 'row-xend', name: 'X endstop', section: 'sec-xend', cells: { type: { FL: 'need' } }, occurrences: ['occ-xend'], files: [{ url: convert(xEndstopStep) }] },
        {
          id: 'row-xext',
          name: 'X extrusion',
          section: 'sec-ext',
          sourcePath: 'Extrusions+_X-extrusion_assembly',
          cells: { type: { FL: 'need' } },
          occurrences: ['occ-x-beam', 'occ-x-rail', 'occ-x-carriage', ...baseHoles.map((_, i) => `occ-x-screw-${i}`)],
          files: [{ url: convert(xExtrusionStep) }],
        },
      ],
    } as unknown as MatrixDocument;
  };

  const seats: Record<string, { matrix: number[] }> = {
    'row-fl': { matrix: translationMatrix(-100, -100, 0) },
    'row-zj-fl': { matrix: translationMatrix(-100, -100, 50) },
    'row-zj-rr': { matrix: translationMatrix(100, 100, 50) },
    'row-xend': { matrix: translationMatrix(-120, 0, 20) },
  };
  const frameSeatMatrix = [0, 0, 1, 100, 0, 1, 0, 23.5, -1, 0, 0, 0, 0, 0, 0, 1];
  const frameSeats: Record<string, { matrix: number[] }> = {
    'row-xext': { matrix: frameSeatMatrix },
  };
  return { sections, members, parts, sizing, legacyMatrix: makeMatrix(false), recipeMatrix: makeMatrix(true), seats, frameSeats, frameSeatMatrix };
}

test('sizedSubassembliesStepManifest places station recipes (including multi-corner rows) and frame recipes at exact legacy seats', async () => {
  const fx = buildSizedSubassemblyFixture();
  const config: Record<string, string> = { type: 'FL', drive: 'A', belt: '9' };
  const sequence: ConfigureSequence = { groups: [] };

  setMatrix('MAT', fx.legacyMatrix);
  setProject('DS', datasetRow({ project: 'motion', base: 'variants/projects/motion/' }));
  setProject('projKey', 'motion');
  setModel('registry', new Map());

  const legacy250 = sizedSubassembliesStepManifest({
    config, size: { x: 250, y: 250 }, sizing: fx.sizing, members: fx.members, parts: fx.parts, sequence,
    sourceUrl, sections: fx.sections, groups: SIZED_SUBASSEMBLY_GROUPS, nameOf: comp => comp, seats: fx.seats,
  });
  const legacy600 = sizedSubassembliesStepManifest({
    config, size: { x: 600, y: 400 }, sizing: fx.sizing, members: fx.members, parts: fx.parts, sequence,
    sourceUrl, sections: fx.sections, groups: SIZED_SUBASSEMBLY_GROUPS, nameOf: comp => comp, seats: fx.seats,
  });

  const frontLink = 'https://github.com/ExampleOrg/Hardware_Kits/blob/main/CAD/Recipes/Front_left/Kit_AWD_FL_9mm.json';
  const zJointLink = 'https://github.com/ExampleOrg/Hardware_Kits/blob/main/CAD/Recipes/Z_joint/Kit_Hybrid_FL_9mm_A.json';
  const xEndstopLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/X_endstop/X_endstop.json';
  const xExtrusionLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/Extrusions/X_extrusion.json';

  const frontM1 = translationMatrix(5, -3, 12);
  const frontM2 = translationMatrix(15, -3, 12);
  const zJointM = [0, -1, 0, 7, 1, 0, 0, -4, 0, 0, 1, 2.5, 0, 0, 0, 1];
  const xEndstopM = translationMatrix(-2, 4, 8);

  const invFrameSeat = invertRigid(fx.frameSeatMatrix);
  const xAssemblyParts = fx.parts.filter(part => part.path.includes('_X-extrusion_assembly:1+'));
  const xFiles: Record<string, string> = {};
  const xInstances: CadRecipeInstance[] = xAssemblyParts.map((part, idx) => {
    const worldM = effectiveMatrixMm(part);
    const localM = multiply(invFrameSeat, worldM);
    const cWorld = must(part.c, 'part center ' + part.occId);
    const cLocalM = multiply(invFrameSeat, translationMatrix(at(cWorld, 0), at(cWorld, 1), at(cWorld, 2)));
    const stem = part.comp.replace(/^_+/, '');
    xFiles[stem] = `CAD/Parts/Standard/${stem}.step`;
    return {
      part: stem,
      name: `${part.comp}:${idx + 1}`,
      m: localM,
      c: translationOf(cLocalM),
    };
  });

  const recipes = new Map<string, CadRecipe>([
    [frontLink, {
      format: 'cad-recipe-v1',
      recipe: 'Front_left/Kit_AWD_FL_9mm',
      files: {
        'KIT9-FLA': 'CAD/Parts/CNC milled/KIT9-FLA.step',
        'M3x8 SHCS': 'CAD/Parts/Standard/M3x8 SHCS.step',
      },
      instances: [
        { part: 'KIT9-FLA', name: 'KIT9-FLA:1', m: frontM1 },
        { part: 'M3x8 SHCS', name: 'M3x8 SHCS:1', group: 'Hardware/Screws', m: frontM1 },
        { part: 'M3x8 SHCS', name: 'M3x8 SHCS:2', group: 'Hardware/Screws', m: frontM2 },
      ],
    }],
    [zJointLink, {
      format: 'cad-recipe-v1',
      recipe: 'Z_joint/Kit_Hybrid_FL_9mm_A',
      files: { 'KIT9-ZJA': 'CAD/Parts/CNC milled/KIT9-ZJA.step' },
      instances: [{ part: 'KIT9-ZJA', name: 'KIT9-ZJA:1', m: zJointM }],
    }],
    [xEndstopLink, {
      format: 'cad-recipe-v1',
      recipe: 'X_endstop/X_endstop',
      files: { 'X_endstop_body': 'CAD/Parts/FDM printed/X_endstop_body.step' },
      instances: [{ part: 'X_endstop_body', name: 'X_endstop_body:1', m: xEndstopM }],
    }],
    [xExtrusionLink, {
      format: 'cad-recipe-v1',
      recipe: 'Extrusions/X_extrusion',
      files: xFiles,
      instances: xInstances,
    }],
  ]);

  for (const [x, y, legacy] of [[250, 250, legacy250], [600, 400, legacy600]] as const) {
    const manifest = sizedSubassembliesStepManifest({
      config, size: { x, y }, sizing: fx.sizing, members: fx.members, matrix: fx.recipeMatrix, parts: fx.parts, sequence,
      sourceUrl, sections: fx.sections, groups: SIZED_SUBASSEMBLY_GROUPS, nameOf: comp => comp,
      seats: fx.seats, recipes, frameSeats: fx.frameSeats,
    });
    assert.deepEqual(manifest.missing, [], `${x}x${y}: zero missing sources with recipes + frameSeats`);

    const legacyFront = must(legacy.input.sources.find(s => s.folder === 'Front left'), 'legacy front left');
    const legacyFrontSeat = at(must(legacyFront.seats, 'legacy front seat'), 0);
    const recFrontBody = must(manifest.input.sources.find(s => s.url.endsWith('/Hardware_Kits/main/CAD/Parts/CNC%20milled/KIT9-FLA.step')), 'recipe front body');
    assert.deepEqual(recFrontBody.group, ['Front left', 'Kit AWD FL 9mm']);
    assert.equal(recFrontBody.partName, 'KIT9-FLA');
    assert.ok(near(at(must(recFrontBody.seats, 'front body seats'), 0), multiply(legacyFrontSeat, frontM1), 1e-9));

    const recFrontScrews = must(manifest.input.sources.find(s => s.url.endsWith('/Hardware_Kits/main/CAD/Parts/Standard/M3x8%20SHCS.step')), 'recipe front screws');
    assert.deepEqual(recFrontScrews.group, ['Front left', 'Kit AWD FL 9mm', 'Hardware', 'Screws']);
    assert.equal(must(recFrontScrews.seats, 'front screw seats').length, 2);
    assert.ok(near(at(must(recFrontScrews.seats, 'front screw seats'), 0), multiply(legacyFrontSeat, frontM1), 1e-9));
    assert.ok(near(at(must(recFrontScrews.seats, 'front screw seats'), 1), multiply(legacyFrontSeat, frontM2), 1e-9));

    const recZJoints = manifest.input.sources.filter(s => s.url.endsWith('/Hardware_Kits/main/CAD/Parts/CNC%20milled/KIT9-ZJA.step'));
    assert.equal(recZJoints.length, 2, `${x}x${y}: shared Z joint recipe expands once per corner`);
    for (const corner of ['Front left Z joint', 'Rear right Z joint']) {
      const legCorner = must(legacy.input.sources.find(s => s.place === corner), 'legacy ' + corner);
      const recCorner = must(recZJoints.find(s => s.group?.includes(corner)), 'recipe ' + corner);
      assert.deepEqual(recCorner.group, ['Z joint', 'Kit Hybrid FL 9mm A', corner]);
      assert.ok(near(at(must(recCorner.seats, corner + ' seats'), 0), multiply(at(must(legCorner.seats, 'leg seat'), 0), zJointM), 1e-9));
    }

    const legEndstop = must(legacy.input.sources.find(s => s.folder === 'X endstop'), 'legacy X endstop');
    const recEndstop = must(manifest.input.sources.find(s => s.url.endsWith('/Motion_CAD/main/CAD/Parts/FDM%20printed/X_endstop_body.step')), 'recipe X endstop');
    assert.deepEqual(recEndstop.group, ['X endstop', 'X endstop']);
    const expectedEndstopSeat = multiply(at(must(legEndstop.seats, 'legacy endstop seat'), 0), xEndstopM);
    assert.ok(near(at(must(recEndstop.seats, 'recipe endstop seat'), 0), expectedEndstopSeat, 1e-9));

    const claimedIds = new Set(xAssemblyParts.map(p => p.occId));
    assert.ok(!manifest.input.parts.some(p => p.id && claimedIds.has(p.id)), `${x}x${y}: all X extrusion parts claimed by frame recipe`);
    assert.ok(!manifest.input.sources.some(s => s.url.includes('X_beam') || s.url.includes('X_rail')), `${x}x${y}: generated members excluded from frame recipe sources`);

    const legacyXParts = legacy.input.parts.filter(p => p.id && claimedIds.has(p.id) && p.shown);
    const recXSources = manifest.input.sources.filter(s => s.group?.[0] === 'Extrusions' && s.group?.[1] === 'X extrusion');
    const legacySeatsTotal = legacyXParts.reduce((n, p) => n + p.placements.length, 0);
    const recSeatsTotal = recXSources.reduce((n, s) => n + (s.seats?.length || 0), 0);
    assert.equal(recSeatsTotal, legacySeatsTotal, `${x}x${y}: frame recipe emits exact legacy placement count (${legacySeatsTotal})`);
    if (x === 600) {
      const screwSource = must(recXSources.find(s => s.partName === 'M3x8 SHCS'), 'X rail screws source at 600x400');
      assert.equal(must(screwSource.seats, 'screw seats').length, railHoles(650, 25).length, 'X rail screws scale to 600 mm rail hole count');
    }
    for (const legPart of legacyXParts) {
      const recMatching = recXSources.filter(s => s.label === legPart.name.replace(/^_+/, ''));
      const recSeats = recMatching.flatMap(s => s.seats || []);
      for (const lp of legPart.placements) {
        assert.ok(recSeats.some(rs => near(rs, lp, 1e-5)), `${x}x${y}: ${legPart.name} lands at exact legacy placement`);
      }
    }
  }

  const fetchedUrls: string[] = [];
  const adapterResult = await sizedSubassembliesAdapter.manifest({
    project: 'motion',
    base: 'variants/projects/motion/',
    label: 'Motion Assembly',
    config,
    build: null,
    matrix: fx.recipeMatrix,
    parts: fx.parts,
    sequence,
    smartObjects: null,
    sizing: fx.sizing,
    sourceUrl,
    nameOf: comp => comp,
    fetchJson: async (path: string) => {
      fetchedUrls.push(path);
      if (path.endsWith('members.json')) return fx.members;
      if (path.endsWith('step_seats.json')) return { seats: fx.seats, frames: fx.frameSeats };
      if (path.endsWith('.profile.json')) {
        const id = must(path.split('/').pop(), 'profile').replace('.profile.json', '');
        return fx.sections[id];
      }
      for (const [link, rec] of recipes) {
        if (sourceUrl(link) === path) return rec;
      }
      throw new Error('unexpected fetch ' + path);
    },
  });
  assert.deepEqual(adapterResult.missing, [], 'sizedSubassembliesAdapter reports zero missing recipes or seats');
  assert.ok(adapterResult.input.sources.some(s => s.url.endsWith('/Hardware_Kits/main/CAD/Parts/CNC%20milled/KIT9-FLA.step')));
  assert.ok(adapterResult.input.sources.some(s => s.url.endsWith('/Hardware_Kits/main/CAD/Parts/CNC%20milled/KIT9-ZJA.step')));
  assert.ok(adapterResult.input.sources.some(s => s.url.endsWith('/Motion_CAD/main/CAD/Parts/FDM%20printed/X_endstop_body.step')));
  assert.ok(adapterResult.input.sources.some(s => s.group?.[0] === 'Extrusions' && s.group?.[1] === 'X extrusion'));
  assert.ok(fetchedUrls.includes(must(sourceUrl(frontLink), 'front url')));
  assert.ok(fetchedUrls.includes(must(sourceUrl(zJointLink), 'z joint url')));
  assert.ok(fetchedUrls.includes(must(sourceUrl(xExtrusionLink), 'x extrusion url')));
  assert.equal(fetchedUrls.filter(u => u === sourceUrl(zJointLink)).length, 1, 'shared Z_joint recipe fetched once across 2 corners');
});

test('sizedSubassembliesStepManifest reports unreadable recipes, missing seats, and missing part files cleanly', () => {
  const fx = buildSizedSubassemblyFixture();
  const config: Record<string, string> = { type: 'FL', drive: 'A', belt: '9' };
  const sequence: ConfigureSequence = { groups: [] };
  const frontLink = 'https://github.com/ExampleOrg/Hardware_Kits/blob/main/CAD/Recipes/Front_left/Kit_AWD_FL_9mm.json';
  const xExtrusionLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/Extrusions/X_extrusion.json';

  const missingRecipe = sizedSubassembliesStepManifest({
    config, size: { x: 250, y: 250 }, sizing: fx.sizing, members: fx.members, matrix: fx.recipeMatrix, parts: fx.parts, sequence,
    sourceUrl, sections: fx.sections, groups: SIZED_SUBASSEMBLY_GROUPS, seats: fx.seats, recipes: new Map(), frameSeats: {},
  });
  assert.ok(missingRecipe.missing.some(m => m.what === 'Kit AWD FL 9mm' && /could not be read/.test(m.reason)));
  assert.ok(missingRecipe.missing.some(m => m.what === 'X extrusion' && /could not be read/.test(m.reason)));

  const brokenFront: CadRecipe = {
    recipe: 'Front_left/Kit_AWD_FL_9mm',
    files: {},
    instances: [{ part: 'Ghost_part', name: 'Ghost_part:1', m: [...IDENTITY] }],
  };
  const emptyFrame: CadRecipe = { recipe: 'Extrusions/X_extrusion', files: {}, instances: [] };
  const missingPart = sizedSubassembliesStepManifest({
    config, size: { x: 250, y: 250 }, sizing: fx.sizing, members: fx.members, matrix: fx.recipeMatrix, parts: fx.parts, sequence,
    sourceUrl, sections: fx.sections, groups: SIZED_SUBASSEMBLY_GROUPS, seats: fx.seats,
    recipes: new Map([[frontLink, brokenFront], [xExtrusionLink, emptyFrame]]), frameSeats: {},
  });
  assert.ok(missingPart.missing.some(m => m.what === 'Ghost_part' && /names no part file/.test(m.reason)));
  assert.ok(missingPart.missing.some(m => m.what === 'X extrusion' && /no seat measured/.test(m.reason)));

  const noStationSeat = sizedSubassembliesStepManifest({
    config, size: { x: 250, y: 250 }, sizing: fx.sizing, members: fx.members, matrix: fx.recipeMatrix, parts: fx.parts, sequence,
    sourceUrl, sections: fx.sections, groups: SIZED_SUBASSEMBLY_GROUPS, seats: {},
    recipes: new Map([[frontLink, brokenFront]]), frameSeats: {},
  });
  assert.ok(noStationSeat.missing.some(m => m.what === 'Kit AWD FL 9mm' && /no seat measured/.test(m.reason)));
});

test('stationFilesStepManifest and stationFilesAdapter support recipes across configs matching legacy behavior', async () => {
  const variantByCode: Record<string, string> = {
    '1-P': 'compact_panel_mount',
    '1-E': 'compact_extrusion_mount',
    '5-P': 'wide_panel_mount',
    '5-FI': 'wide_fixed_mount',
    '5-FL': 'wide_flying_mount',
  };
  const makeAddonMatrix = (toRecipe: boolean): MatrixDocument => {
    const ext = toRecipe ? 'json' : 'step';
    const sub = toRecipe ? 'CAD/Recipes' : 'CAD';
    return {
      schema: 2,
      axes: [
        { id: 'size', label: 'Size', values: [{ code: '1', label: 'Compact', default: true }, { code: '5', label: 'Wide' }] },
        { id: 'mount', label: 'Mount', values: [{ code: 'P', label: 'Panel', default: true }, { code: 'E', label: 'Extrusion' }, { code: 'FI', label: 'Fixed' }, { code: 'FL', label: 'Flying' }] },
      ],
      rows: [
        { id: 'opt-size-1', kind: 'option', optAxis: 'size', optCode: '1', cells: { mount: { FI: 'out', FL: 'out' } } },
        { id: 'opt-size-5', kind: 'option', optAxis: 'size', optCode: '5', cells: { mount: { E: 'out' } } },
        ...Object.entries(variantByCode).map(([code, variant]) => {
          const [sizeCode, mountCode] = code.split('-');
          return {
            id: `row-${variant}`,
            name: variant,
            section: 'Ducts',
            cells: {
              size: { '1': sizeCode === '1' ? 'need' : 'out', '5': sizeCode === '5' ? 'need' : 'out' },
              mount: {
                P: mountCode === 'P' ? 'need' : 'out',
                E: mountCode === 'E' ? 'need' : 'out',
                FI: mountCode === 'FI' ? 'need' : 'out',
                FL: mountCode === 'FL' ? 'need' : 'out',
              },
            },
            occurrences: [`occ-${variant}`],
            files: [{ url: `https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/${sub}/${variant}.${ext}` }],
          };
        }),
      ],
    } as unknown as MatrixDocument;
  };

  const legacyMatrix = makeAddonMatrix(false);
  const recipeMatrix = makeAddonMatrix(true);
  const addonParts: ManifestPart[] = [
    ...Object.values(variantByCode).map(variant => ({
      occId: `occ-${variant}`,
      comp: `${variant}_duct`,
      path: `Ducts:1+${variant}_duct:1`,
      m: [...IDENTITY],
    })),
    { occId: 'occ-context-frame', comp: 'Context_frame', path: 'Context:1+Context_frame:1', m: [...IDENTITY] },
  ];
  const addonSequence: ConfigureSequence = {
    groups: [
      { id: 'grp-context', cfgExclude: true, members: ['occ|occ-context-frame'] },
    ],
  };

  setMatrix('MAT', legacyMatrix);
  setProject('DS', datasetRow({ project: 'duct-pack', base: 'variants/projects/duct-pack/' }));
  setProject('projKey', 'duct-pack');
  setModel('registry', new Map());

  assert.equal(linksStepFiles(recipeMatrix), true, 'recipe-only addon matrix links CAD files');

  const allowed = matrixBuildConfigs(legacyMatrix) as Record<string, string>[];
  assert.equal(allowed.length, 5, 'all 5 addon configs');

  const recipes = new Map<string, CadRecipe>();
  for (const config of allowed) {
    const code = `${config.size}-${config.mount}`;
    const variant = must(variantByCode[code], code);
    const link = `https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/CAD/Recipes/${variant}.json`;
    const ductM = translationMatrix(12.5, -8.25, 44);
    const screwM1 = translationMatrix(0, 10, 5);
    const screwM2 = translationMatrix(0, -10, 5);
    const recipe: CadRecipe = {
      format: 'cad-recipe-v1',
      recipe: variant,
      station: '',
      variant,
      channel: 'public',
      status: 'released',
      files: {
        [`${variant}_duct`]: `CAD/Parts/Metal printed/${variant}_duct.step`,
        'M3x8 BHCS': 'CAD/Parts/Standard/M3x8 BHCS.step',
      },
      instances: [
        { part: `${variant}_duct`, name: `${variant}_duct:1`, m: ductM },
        { part: 'M3x8 BHCS', name: 'M3x8 BHCS:1', group: 'Hardware', m: screwM1 },
        { part: 'M3x8 BHCS', name: 'M3x8 BHCS:2', group: 'Hardware', m: screwM2 },
      ],
    };
    recipes.set(link, recipe);

    const legacy = stationFilesStepManifest({
      config, matrix: legacyMatrix, parts: addonParts, sequence: addonSequence, sourceUrl, name: 'Duct Pack',
    });
    const recManifest = stationFilesStepManifest({
      config, matrix: recipeMatrix, parts: addonParts, sequence: addonSequence, sourceUrl, name: 'Duct Pack', recipes,
    });

    assert.deepEqual(recManifest.missing, legacy.missing, `${code}: missing matches legacy (empty)`);
    assert.deepEqual(recManifest.hidden, legacy.hidden, `${code}: hidden context matches legacy`);
    assert.deepEqual(recManifest.input.parts, []);
    assert.equal(recManifest.size, null);

    const expectedBase = SOURCE_MIRROR + 'ExampleOrg/Addons/main/Duct_Pack/CAD/Parts/';
    const ductSource = must(recManifest.input.sources.find(s => s.label === `${variant}_duct`), `${code}: duct source`);
    assert.equal(ductSource.url, expectedBase + `Metal%20printed/${encodeURIComponent(variant + '_duct.step')}`);
    assert.equal(ductSource.folder, 'CAD');
    assert.deepEqual(ductSource.group, ['CAD', variant.replace(/_/g, ' ')]);
    assert.deepEqual(ductSource.seats, [ductM]);

    const screwSource = must(recManifest.input.sources.find(s => s.label === 'M3x8 BHCS'), `${code}: screw source`);
    assert.equal(screwSource.url, expectedBase + 'Standard/M3x8%20BHCS.step');
    assert.deepEqual(screwSource.group, ['CAD', variant.replace(/_/g, ' '), 'Hardware']);
    assert.deepEqual(screwSource.seats, [screwM1, screwM2]);

    const fetched: string[] = [];
    const adapterOut = await stationFilesAdapter.manifest({
      project: 'duct-pack',
      base: 'variants/projects/duct-pack/',
      label: 'Duct Pack',
      config,
      build: null,
      matrix: recipeMatrix,
      parts: addonParts,
      sequence: addonSequence,
      smartObjects: null,
      sourceUrl,
      nameOf: comp => comp,
      fetchJson: async (url: string) => {
        fetched.push(url);
        for (const [k, v] of recipes) if (sourceUrl(k) === url) return v;
        throw new Error('404 ' + url);
      },
    });
    assert.deepEqual(fetched, [must(sourceUrl(link), 'recipe raw url')]);
    assert.deepEqual(adapterOut.missing, []);
    assert.deepEqual(adapterOut.hidden, legacy.hidden);
    assert.equal(adapterOut.input.sources.length, 2);
  }

  const { hidden } = configureHidden({ size: '1', mount: 'P' }, addonSequence, addonParts.map(p => p.occId), recipeMatrix);
  assert.ok(hidden.size > 0);
  const broken = stationFilesStepManifest({
    config: { size: '1', mount: 'P' }, matrix: recipeMatrix, parts: addonParts, sequence: addonSequence, sourceUrl,
    name: 'Duct Pack', recipes: new Map(),
  });
  assert.deepEqual(broken.input.sources, []);
  assert.deepEqual(broken.missing, [{ what: 'compact panel mount', file: 'compact panel mount', reason: 'its recipe could not be read' }]);
});

test('recipe and overlay validators reject path traversal, version links, bad matrices, and malformed schemas', () => {
  const motionLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/Front_left/Printed_2WD_FL_6mm.json';
  const versionUrl = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/versions/1.6-dev.json';
  assert.equal(RECIPE_LINK.test('CAD/Recipes/Front_left/Printed_2WD_FL_6mm.json'), true);
  assert.equal(RECIPE_LINK.test(versionUrl), false);
  assert.equal(RECIPE_LINK.test('CAD/Recipes/versions/1.5-public.json'), false);
  assert.equal(linksStepFiles({ rows: [{ files: [{ url: versionUrl }] }] }), false);

  assert.equal(recipeVersionLink(motionLink, '1.6-dev'), versionUrl);
  assert.equal(recipeVersionLink('CAD/Recipes/compact.json', '1.5-public'), 'CAD/Recipes/versions/1.5-public.json');
  assert.equal(recipeVersionLink(motionLink, '../escape'), '');
  assert.equal(recipeVersionLink(motionLink, 'bad/slash'), '');
  assert.equal(recipePartLink(motionLink, '../secret.step'), '');
  assert.equal(recipePartLink(motionLink, 'CAD/Parts/../../secret.step'), '');
  assert.equal(recipePartLink(motionLink, '/etc/passwd'), '');
  assert.equal(recipePartLink(motionLink, 'https://evil.example/part.step'), '');
  assert.equal(recipePartLink(motionLink, 'CAD\\Parts\\a.step'), '');

  const validRecipe: CadRecipe = {
    recipe: 'Station/Base',
    files: { PartA: 'CAD/Parts/Printed/PartA.step' },
    instances: [{ part: 'PartA', name: 'PartA:1', m: [...IDENTITY], c: [0, 0, 0] }],
  };
  assert.equal(isCadRecipe(validRecipe), true);
  assert.equal(isCadRecipe({ ...validRecipe, recipe: '   ' }), false);
  assert.equal(isCadRecipe({ ...validRecipe, files: { PartA: '../escape.step' } }), false);
  assert.equal(isCadRecipe({ ...validRecipe, files: { PartA: 'CAD/Parts/not-a-step.json' } }), false);
  assert.equal(isCadRecipe({ ...validRecipe, instances: [{ part: 'PartA', name: 'PartA:1', m: [1, 0, 0] }] }), false);
  assert.equal(isCadRecipe({ ...validRecipe, instances: [{ part: 'PartA', name: 'PartA:1', m: [...IDENTITY.slice(0, 15), 2] }] }), false);
  assert.equal(isCadRecipe({ ...validRecipe, instances: [{ part: 'PartA', name: 'PartA:1', m: [...IDENTITY], c: [1, Number.NaN, 0] }] }), false);

  const validOverlay: RecipeVersionOverlay = {
    version: '1.6-dev',
    channel: 'dev',
    extends: '1.5-public',
    partSwaps: [{
      matchRecipes: ['Station/*'],
      replacePart: 'PartA',
      withPart: 'PartB',
      file: 'CAD/Parts/Printed/PartB.step',
      transform: translationMatrix(0, 0, 1),
      renameInstance: true,
    }],
    recipeOverrides: {
      'Station/Base': {
        removeParts: ['OldPart'],
        addInstances: [{ part: 'Washer', name: 'Washer:1', m: [...IDENTITY] }],
        files: { Washer: 'CAD/Parts/Standard/Washer.step' },
      },
    },
  };
  assert.equal(isRecipeVersionOverlay(validOverlay), true);
  assert.equal(isRecipeVersionOverlay({ ...validOverlay, version: '../bad' }), false);
  assert.equal(isRecipeVersionOverlay({ ...validOverlay, extends: 'a/b' }), false);
  assert.equal(isRecipeVersionOverlay({ ...validOverlay, partSwaps: [{ replacePart: 'A', withPart: 'B', file: '../bad.step' }] }), false);
  assert.equal(isRecipeVersionOverlay({ ...validOverlay, partSwaps: [{ replacePart: 'A', withPart: 'B', transform: [1, 2, 3] }] }), false);
  assert.equal(isRecipeVersionOverlay({ ...validOverlay, recipeOverrides: { X: { files: { A: 'CAD/Parts/bad.json' } } } }), false);

  assert.equal(RECIPE_VERSION_RE.test('1.6-dev'), true);
  assert.equal(RECIPE_VERSION_RE.test('../1.6'), false);
  const baseRow = {
    project: 'sample', projectLabel: 'Sample', label: 'Sample',
    manifest: 'variants/projects/sample/manifest.json',
    base: 'variants/projects/sample/',
    lib: 'variants/projects/sample/shared.glb',
    appearances: 'variants/projects/sample/appearances.json',
    derivedDir: 'variants/projects/sample/derived/',
    seq: 'variants/projects/sample/seq.json',
    instanced: true,
    derived: { bom: true, provenance: true },
  };
  assert.doesNotThrow(() => checkDatasetRow('sample', { ...baseRow, recipeVersion: '1.6-dev' }, 'variants/'));
  assert.throws(() => checkDatasetRow('sample', { ...baseRow, recipeVersion: '../bad' }, 'variants/'), /recipeVersion/);
});

test('sizedSubassembliesAdapter and stationFilesAdapter wire recipeOverlays and recipeVersion extends chains', async () => {
  const fx = buildSizedSubassemblyFixture();
  const config: Record<string, string> = { type: 'FL', drive: 'A', belt: '9' };
  const sequence: ConfigureSequence = { groups: [] };
  const frontLink = 'https://github.com/ExampleOrg/Hardware_Kits/blob/main/CAD/Recipes/Front_left/Kit_AWD_FL_9mm.json';
  const zJointLink = 'https://github.com/ExampleOrg/Hardware_Kits/blob/main/CAD/Recipes/Z_joint/Kit_Hybrid_FL_9mm_A.json';
  const xEndstopLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/X_endstop/X_endstop.json';
  const xExtrusionLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/Extrusions/X_extrusion.json';

  const baseRecipes = new Map<string, CadRecipe>([
    [frontLink, {
      recipe: 'Front_left/Kit_AWD_FL_9mm',
      files: { 'KIT9-FLA': 'CAD/Parts/CNC milled/KIT9-FLA.step' },
      instances: [{ part: 'KIT9-FLA', name: 'KIT9-FLA:1', m: [...IDENTITY] }],
    }],
    [zJointLink, {
      recipe: 'Z_joint/Kit_Hybrid_FL_9mm_A',
      files: { 'KIT9-ZJA': 'CAD/Parts/CNC milled/KIT9-ZJA.step' },
      instances: [{ part: 'KIT9-ZJA', name: 'KIT9-ZJA:1', m: [...IDENTITY] }],
    }],
    [xEndstopLink, {
      recipe: 'X_endstop/X_endstop',
      files: { 'X_endstop_body': 'CAD/Parts/FDM printed/X_endstop_body.step' },
      instances: [{ part: 'X_endstop_body', name: 'X_endstop_body:1', m: [...IDENTITY] }],
    }],
    [xExtrusionLink, {
      recipe: 'Extrusions/X_extrusion',
      files: {},
      instances: [],
    }],
  ]);

  const v15Public: RecipeVersionOverlay = {
    version: '1.5-public',
    channel: 'public',
    extends: null,
    partSwaps: [{
      matchRecipes: 'X_endstop/*',
      replacePart: 'X_endstop_body',
      withPart: 'X_endstop_body_r15',
      file: 'CAD/Parts/FDM printed/X_endstop_body_r15.step',
      renameInstance: true,
    }],
  };
  const v16Dev: RecipeVersionOverlay = {
    version: '1.6-dev',
    channel: 'dev',
    extends: '1.5-public',
    partSwaps: [{
      matchRecipes: 'X_endstop/*',
      replacePart: 'X_endstop_body_r15',
      withPart: 'X_endstop_body_r16',
      file: 'CAD/Parts/FDM printed/X_endstop_body_r16.step',
      transform: translationMatrix(0, 0, 2),
      renameInstance: true,
    }],
  };

  const versionDocs = new Map<string, unknown>([
    [must(sourceUrl(recipeVersionLink(xEndstopLink, '1.5-public')), 'v15 url'), v15Public],
    [must(sourceUrl(recipeVersionLink(xEndstopLink, '1.6-dev')), 'v16 url'), v16Dev],
  ]);

  setMatrix('MAT', fx.recipeMatrix);
  setProject('DS', datasetRow({ project: 'motion', base: 'variants/projects/motion/' }));
  setProject('projKey', 'motion');
  setModel('registry', new Map());

  const fetchWithVersions = async (path: string): Promise<unknown> => {
    if (path.endsWith('members.json')) return fx.members;
    if (path.endsWith('step_seats.json')) return { seats: fx.seats, frames: fx.frameSeats };
    if (path.endsWith('.profile.json')) {
      const id = must(path.split('/').pop(), 'profile').replace('.profile.json', '');
      return fx.sections[id];
    }
    if (versionDocs.has(path)) return versionDocs.get(path);
    for (const [link, rec] of baseRecipes) if (sourceUrl(link) === path) return rec;
    throw new Error('HTTP 404 ' + path);
  };

  const versioned = await sizedSubassembliesAdapter.manifest({
    project: 'motion', base: 'variants/projects/motion/', label: 'Motion Assembly',
    config, build: null, matrix: fx.recipeMatrix, parts: fx.parts, sequence,
    smartObjects: null, sizing: fx.sizing, recipeVersion: '1.6-dev',
    sourceUrl, nameOf: comp => comp, fetchJson: fetchWithVersions,
  });
  assert.deepEqual(versioned.missing, []);
  const endstopR16 = must(versioned.input.sources.find(s => s.url.endsWith('/Motion_CAD/main/CAD/Parts/FDM%20printed/X_endstop_body_r16.step')), 'v16 swapped endstop');
  assert.equal(endstopR16.partName, 'X endstop body r16');
  assert.ok(near(at(must(endstopR16.seats, 'r16 seats'), 0), translationMatrix(-120, 0, 22), 1e-9));
  assert.ok(versioned.input.sources.some(s => s.url.endsWith('/Hardware_Kits/main/CAD/Parts/CNC%20milled/KIT9-FLA.step')), 'secondary repo without 1.6-dev keeps base recipes');

  const directOverlayResult = await stationFilesAdapter.manifest({
    project: 'addon', base: 'variants/projects/addon/', label: 'Addon',
    config: { size: '1' }, build: { config: { size: '1' }, rows: ['row-a'] },
    matrix: {
      axes: [{ id: 'size', values: [{ code: '1', default: true }] }],
      rows: [{ id: 'row-a', section: 'Main', occurrences: ['occ-a'], files: [{ url: xEndstopLink }] }],
    } as unknown as MatrixDocument,
    parts: [{ occId: 'occ-a', comp: 'X_endstop_body', path: 'Main:1+X_endstop_body:1', m: [...IDENTITY] }],
    sequence, smartObjects: null, recipeOverlays: [v15Public, v16Dev],
    sourceUrl, nameOf: comp => comp, fetchJson: fetchWithVersions,
  });
  assert.deepEqual(directOverlayResult.missing, []);
  assert.ok(directOverlayResult.input.sources.some(s => s.url.endsWith('/CAD/Parts/FDM%20printed/X_endstop_body_r16.step')));

  await assert.rejects(
    () => fetchRowRecipes(
      { matrix: fx.recipeMatrix, sourceUrl, fetchJson: fetchWithVersions, recipeVersion: '9.9-missing' },
      { config, rows: ['row-xend'] },
    ),
    /could not be loaded/,
  );

  const cyclicDocs = new Map<string, unknown>([
    [must(sourceUrl(recipeVersionLink(xEndstopLink, 'loop-a')), 'loop-a'), { version: 'loop-a', extends: 'loop-b' }],
    [must(sourceUrl(recipeVersionLink(xEndstopLink, 'loop-b')), 'loop-b'), { version: 'loop-b', extends: 'loop-a' }],
  ]);
  await assert.rejects(
    () => fetchRowRecipes(
      {
        matrix: fx.recipeMatrix, sourceUrl, recipeVersion: 'loop-a',
        fetchJson: async url => { if (cyclicDocs.has(url)) return cyclicDocs.get(url); throw new Error('404'); },
      },
      { config, rows: ['row-xend'] },
    ),
    /cycle/i,
  );

  const brokenParentDocs = new Map<string, unknown>([
    [must(sourceUrl(recipeVersionLink(xEndstopLink, 'child-only')), 'child'), { version: 'child-only', extends: 'missing-parent' }],
  ]);
  await assert.rejects(
    () => fetchRowRecipes(
      {
        matrix: fx.recipeMatrix, sourceUrl, recipeVersion: 'child-only',
        fetchJson: async url => { if (brokenParentDocs.has(url)) return brokenParentDocs.get(url); throw new Error('404'); },
      },
      { config, rows: ['row-xend'] },
    ),
    /missing-parent/,
  );

  const { ensureBrowserPlugins } = await import('./project-plugins.js');
  await ensureBrowserPlugins('step:sized-subassemblies');
  const prevLocation = globalThis.location;
  try {
    setMatrix('MAT', fx.recipeMatrix);
    setProject('DS', datasetRow({ project: 'motion', base: 'variants/projects/motion/', stepAdapter: 'sized-subassemblies', recipeVersion: '1.5-public' }));
    setProject('projKey', 'motion');
    globalThis.location = ({ search: '?builder=1', pathname: '/builder.html', hostname: 'example.test', href: 'https://example.test/builder.html?builder=1' }) as unknown as Location;
    assert.equal(captureStepAssemblyContext()?.recipeVersion, '1.5-public');
    globalThis.location = ({ search: `?builder=1&${LOCAL_RECIPE_VERSION_PARAM}=1.6-dev`, pathname: '/builder.html', hostname: 'localhost', href: `http://localhost:8785/builder.html?builder=1&${LOCAL_RECIPE_VERSION_PARAM}=1.6-dev` }) as unknown as Location;
    assert.equal(captureStepAssemblyContext()?.recipeVersion, '1.6-dev');
    globalThis.location = ({ search: `?builder=1&${LOCAL_RECIPE_VERSION_PARAM}=1.6-dev`, pathname: '/builder.html', hostname: 'example.test', href: `https://example.test/builder.html?builder=1&${LOCAL_RECIPE_VERSION_PARAM}=1.6-dev` }) as unknown as Location;
    assert.equal(captureStepAssemblyContext()?.recipeVersion, '1.5-public', 'query param override is local-only');
  } finally {
    globalThis.location = prevLocation;
  }
});
